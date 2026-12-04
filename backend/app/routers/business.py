"""Project workspace: snapshots, editable records, marks and immutable history."""
from datetime import timedelta
from hashlib import sha256
from uuid import UUID, uuid4

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, update
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import (Project, ProjectStep, Vehicle, VehicleMark, VehicleRecord, WorkItem,
                        Issue, Document, Item, File, Template, TemplateRow, VehicleType, ChangeLog, User)
from app.records import (KIND_MODELS, FIELDS, serialize, client_id, project_or_404, touch_project,
                         add_log, commit, validate_values, check_vehicle, ensure_restorable, apply_patch)
from app.services.gaps import calculate_gaps
from app.services.item_stock import receive_arrival
from app.time_utils import utcnow, today_in
from app.config import TIMEZONE

router = APIRouter(prefix='/api', tags=['项目工作台'])


def _project_write(db, user, pid, include_deleted=False):
    project = project_or_404(db, pid, lock=True, include_deleted=include_deleted)
    recheck_user(db, user)
    return project


def _rows(db, model, project_id):
    if model is VehicleRecord:
        query = db.query(model).join(Vehicle, Vehicle.id == model.vehicle_id).filter(
            Vehicle.project_id == project_id, Vehicle.deleted_at.is_(None))
    else:
        query = db.query(model).filter(model.project_id == project_id)
    if model is Document:
        active_vehicles = db.query(Vehicle.id).filter(Vehicle.project_id == project_id, Vehicle.deleted_at.is_(None))
        query = query.filter(((Document.vehicle_id.is_(None)) & (Document.scope != 'vehicle')) | Document.vehicle_id.in_(active_vehicles))
    query = query.filter(model.deleted_at.is_(None))
    order = [model.sort_order, model.created_at, model.id] if hasattr(model, 'sort_order') else [model.created_at, model.id]
    return query.order_by(*order).all()


def project_snapshot(db, project):
    result = {'project': serialize(project), 'rev': project.rev}
    for kind, model in KIND_MODELS.items():
        result[kind.replace('-', '_')] = [serialize(row) for row in _rows(db, model, project.id)]
    vehicle_ids = {v['id'] for v in result['vehicles']}
    step_ids = {s['id'] for s in result['steps']}
    result['marks'] = [serialize(mark) for mark in db.query(VehicleMark).filter(
        VehicleMark.vehicle_id.in_(vehicle_ids), VehicleMark.step_id.in_(step_ids),
        VehicleMark.deleted_at.is_(None)).all()] if vehicle_ids and step_ids else []
    document_ids = {d['id'] for d in result['documents']}
    issue_ids = {i['id'] for i in result['issues']}
    from app.services.site_visits import visit_snapshot
    result.update(visit_snapshot(db, project.id))
    visit_task_ids = {r['id'] for r in result['visit_tasks']}
    visit_check_ids = {r['id'] for r in result['visit_checks']}
    result['files'] = [serialize(file) for file in _rows(db, File, project.id)
                       if file.owner_kind == 'other'
                       or (file.owner_kind == 'document' and file.owner_id in document_ids)
                       or (file.owner_kind == 'issue' and file.owner_id in issue_ids)
                       or (file.owner_kind == 'visit-task' and file.owner_id in visit_task_ids)
                       or (file.owner_kind == 'visit-check' and file.owner_id in visit_check_ids)]
    from app.routers.inventory import movement_snapshot
    result['item_movements'] = movement_snapshot(db, project.id, {r['id'] for r in result['items']})
    result['users'] = [{'id': u.id, 'display_name': u.display_name} for u in db.query(User).all()]
    names = {person['id']: person['display_name'] for person in result['users']}
    for rows in result.values():
        if isinstance(rows, list):
            for row in rows:
                for field in ('created_by', 'done_by', 'arrived_by', 'closed_by', 'checked_by'):
                    if field in row:
                        row[field + '_name'] = names.get(row[field], '历史成员') if row[field] else ''
    return result


def _not_modified(request, etag, rev=None):
    return request.headers.get('if-none-match') == etag or (rev is not None and request.query_params.get('rev') == str(rev))


@router.get('/overview')
@permission('authenticated')
def overview(request: Request, response: Response, db: Session = Depends(get_db), user=Depends(get_current_user)):
    # Include IDs and tombstones: deleting/restoring a project must never reuse an old ETag.
    projects = db.query(Project).order_by(Project.created_at.desc(), Project.id).all()
    revisions = '|'.join(f'{p.id}:{p.rev}:{p.deleted_at}' for p in projects)
    revision = sha256(f'overview-v9|{revisions}'.encode()).hexdigest()[:24]
    etag = f'"overview-{revision}"'
    if _not_modified(request, etag, revision):
        return Response(status_code=304, headers={'ETag': etag})
    response.headers['ETag'] = etag
    response.headers['Cache-Control'] = 'private, no-cache'
    results = []
    for project in projects:
        if project.deleted_at:
            continue
        snap = project_snapshot(db, project)
        summary = calculate_gaps(snap)
        closed_issues = [{'id': issue['id'], 'label': issue['description'], 'responsible_party': issue['responsible_party']}
                         for issue in snap['issues'] if issue['is_closed']]
        results.append({**serialize(project), **summary, 'closed_issues': closed_issues})
    return {'projects': results, 'rev': revision}


@router.post('/projects', status_code=201)
@permission('authenticated')
def create_project(payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    values = dict(payload)
    pid = client_id(values.pop('id', None))
    existing = db.get(Project, pid)
    if existing:
        if existing.deleted_at:
            raise HTTPException(409, '该项目编号已删除，请从回收站恢复')
        return serialize(existing)
    template_id = values.pop('template_id', None)
    optional_row_ids = values.pop('optional_row_ids', None)
    if optional_row_ids is not None and not template_id:
        raise HTTPException(422, '选择可选事项时必须指定模板')
    count = values.pop('vehicle_count', 0)
    if isinstance(count, bool) or not isinstance(count, int) or not 0 <= count <= 1000:
        raise HTTPException(422, '车辆台数应在 0 到 1000 之间')
    values = validate_values('projects', values, create=True)
    if template_id:
        db.execute(update(Template).where(Template.id == template_id).values(rev=Template.rev))
        template = db.get(Template, template_id, populate_existing=True)
        if not template or template.deleted_at:
            raise HTTPException(422, '模板不存在或已删除')
    recheck_user(db, user)
    project = Project(id=pid, created_by=user.id, **values)
    db.add(project)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, '项目编号已使用，请刷新后重试')
    for index in range(count):
        db.add(Vehicle(id=str(uuid4()), project_id=pid, vehicle_no=f'AGV-{index + 1:03}',
                       sort_order=index, created_by=user.id))
    db.flush()
    if template_id:
        from app.services.template_tree import compile_template
        compile_template(db, template_id, project, user, optional_row_ids=optional_row_ids)
    add_log(db, user, pid, 'projects', project, 'create', new=values)
    commit(db)
    return serialize(project)


@router.get('/projects/{project_id}')
@permission('authenticated')
def get_project(project_id: str, request: Request, response: Response, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = project_or_404(db, project_id)
    etag = f'"project-{project.id}-{project.rev}"'
    if _not_modified(request, etag, project.rev):
        return Response(status_code=304, headers={'ETag': etag})
    response.headers['ETag'] = etag
    response.headers['Cache-Control'] = 'private, no-cache'
    return project_snapshot(db, project)


@router.patch('/projects/{project_id}')
@permission('authenticated')
def patch_project(project_id: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    if apply_patch(db, user, project_id, 'projects', project, payload):
        touch_project(db, project)
    commit(db)
    return serialize(project)


@router.delete('/projects/{project_id}')
@permission('authenticated')
def delete_project(project_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id, include_deleted=True)
    if not project.deleted_at:
        project.deleted_at = utcnow()
        add_log(db, user, project.id, 'projects', project, 'delete')
        touch_project(db, project)
    commit(db)
    return {'ok': True}


@router.post('/projects/{project_id}/restore')
@permission('authenticated')
def restore_project(project_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id, include_deleted=True)
    ensure_restorable(project)
    if project.deleted_at:
        project.deleted_at = None
        add_log(db, user, project.id, 'projects', project, 'restore')
        touch_project(db, project)
    commit(db)
    return serialize(project)


def _get_model(kind):
    if kind not in KIND_MODELS:
        raise HTTPException(404, '记录类型不存在')
    return KIND_MODELS[kind]


def _get_row(db, project_id, kind, row_id, deleted=False):
    model = _get_model(kind)
    row = db.get(model, row_id, populate_existing=True)
    if not row or (row.deleted_at and not deleted):
        raise HTTPException(404, '记录不存在或已删除')
    if model is VehicleRecord:
        vehicle = db.get(Vehicle, row.vehicle_id)
        if not vehicle or vehicle.project_id != project_id or vehicle.deleted_at:
            raise HTTPException(404, '所属车辆不存在或已删除')
    elif row.project_id != project_id:
        raise HTTPException(404, '记录不属于本项目')
    return row


class VehicleModelSelection(BaseModel, extra='forbid'):
    id: UUID
    original_model: str = Field(alias='from')


class VehicleModelBatch(BaseModel, extra='forbid'):
    model: str
    vehicles: list[VehicleModelSelection] = Field(min_length=1)


@router.put('/projects/{project_id}/vehicles/batch-model')
@permission('authenticated')
def set_vehicle_models(project_id: str, payload: VehicleModelBatch, db: Session = Depends(get_db), user=Depends(get_current_user)):
    model = validate_values('vehicles', {'model': payload.model})['model']
    originals = {str(vehicle.id): vehicle.original_model for vehicle in payload.vehicles}
    if len(originals) != len(payload.vehicles):
        raise HTTPException(422, '所选车辆不能重复')
    project = _project_write(db, user, project_id)
    vehicles = db.query(Vehicle).filter(Vehicle.project_id == project_id, Vehicle.deleted_at.is_(None),
                                       Vehicle.id.in_(originals)).all()
    if len(vehicles) != len(originals):
        raise HTTPException(404, '所选车辆中有车辆已删除或不属于本项目，请刷新后重新选择')
    changed = 0
    for vehicle in vehicles:
        # A retry after a lost response is a no-op for rows already at the target.
        if vehicle.model == model:
            continue
        try:
            apply_patch(db, user, project.id, 'vehicles', vehicle,
                        {'model': {'from': originals[vehicle.id], 'to': model}})
        except HTTPException as exc:
            if exc.status_code != 409:
                raise
            raise HTTPException(409, {**exc.detail, 'vehicle_id': vehicle.id, 'vehicle_no': vehicle.vehicle_no,
                                      'message': f'{vehicle.vehicle_no} 的车型已被修改。请核对后再提交。'}) from exc
        changed += 1
    if changed:
        touch_project(db, project)
    commit(db)
    return {'affected': changed, 'rev': project.rev}


@router.put('/projects/{project_id}/vehicles/{vehicle_id}/steps/{step_id}')
@permission('authenticated')
def set_mark(project_id: str, vehicle_id: str, step_id: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    vehicle = _get_row(db, project_id, 'vehicles', vehicle_id)
    step = _get_row(db, project_id, 'steps', step_id)
    done = payload.get('done')
    if not isinstance(done, bool):
        raise HTTPException(422, '请指定 done 为 true 或 false')
    changed, mark = _set_mark(db, user, project, vehicle, step, done)
    if changed:
        touch_project(db, project)
    commit(db)
    return {'done': done, 'mark': serialize(mark) if mark and done else None, 'rev': project.rev}


def _set_mark(db, user, project, vehicle, step, done):
    mark = db.query(VehicleMark).filter_by(vehicle_id=vehicle.id, step_id=step.id).first()
    old = bool(mark and not mark.deleted_at)
    if old == done:
        return False, mark
    if done:
        if mark:
            mark.deleted_at = None
            mark.done_by, mark.done_at = user.id, utcnow()
        else:
            mark = VehicleMark(id=str(uuid4()), vehicle_id=vehicle.id, step_id=step.id,
                               done_by=user.id, done_at=utcnow(), created_by=user.id)
            db.add(mark)
    else:
        # Keep the unique pair as a tombstone; repeated requests do not add marks.
        mark.deleted_at = utcnow()
    add_log(db, user, project.id, 'vehicles', vehicle, 'update', step.name, old, done)
    return True, mark


@router.put('/projects/{project_id}/steps/{step_id}/all')
@permission('authenticated')
def set_column(project_id: str, step_id: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    step = _get_row(db, project_id, 'steps', step_id)
    done = payload.get('done', True)
    if not isinstance(done, bool):
        raise HTTPException(422, '请指定 done 为 true 或 false')
    count = 0
    for vehicle in _rows(db, Vehicle, project_id):
        changed, _ = _set_mark(db, user, project, vehicle, step, done)
        count += int(changed)
    if count:
        touch_project(db, project)
    commit(db)
    return {'affected': count, 'rev': project.rev}


@router.post('/projects/{project_id}/work-stages/rename')
@permission('authenticated')
def rename_work_stage(project_id: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    if set(payload) != {'from', 'to'}:
        raise HTTPException(422, '阶段改名需要提供 from 和 to')
    names = {}
    for key in ('from', 'to'):
        value = payload[key]
        if not isinstance(value, str) or not value.strip() or len(value.strip()) > 200:
            raise HTTPException(422, '阶段名称不能为空，且不能超过 200 字')
        names[key] = value.strip()
    project = _project_write(db, user, project_id)
    rows = db.query(WorkItem).filter(WorkItem.project_id == project_id,
                                    WorkItem.stage == names['from'], WorkItem.deleted_at.is_(None)).all()
    if not rows:
        raise HTTPException(404, '这个阶段已不存在，请刷新后重试')
    if names['from'] == names['to']:
        return {'affected': 0, 'merged': False, 'rev': project.rev}
    merged = db.query(WorkItem.id).filter(WorkItem.project_id == project_id,
                                          WorkItem.stage == names['to'], WorkItem.deleted_at.is_(None)).first() is not None
    for row in rows:
        add_log(db, user, project_id, 'work', row, 'update', 'stage', row.stage, names['to'])
        row.stage = names['to']
        row.updated_at = utcnow()
    touch_project(db, project)
    commit(db)
    return {'affected': len(rows), 'merged': merged, 'rev': project.rev}


@router.put('/projects/{project_id}/{kind}/order')
@permission('authenticated')
def order_records(project_id: str, kind: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    model = _get_model(kind)
    if not hasattr(model, 'sort_order'):
        raise HTTPException(422, '该记录不支持排序')
    ids = payload.get('ids')
    if not isinstance(ids, list) or not all(isinstance(rid, str) for rid in ids) or len(ids) != len(set(ids)) or len(ids) > 5000:
        raise HTTPException(422, '排序列表不正确')
    changed = False
    for index, row_id in enumerate(ids):
        row = _get_row(db, project_id, kind, row_id)
        old = row.sort_order
        if old != index:
            row.sort_order = index
            add_log(db, user, project_id, kind, row, 'update', 'sort_order', old, index)
            changed = True
    if changed:
        touch_project(db, project)
    commit(db)
    return {'ok': True, 'rev': project.rev}


@router.post('/projects/{project_id}/{kind}', status_code=201)
@permission('authenticated')
def create_record(project_id: str, kind: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    model = _get_model(kind)
    values = dict(payload)
    row_id = client_id(values.pop('id', None))
    existing = db.get(model, row_id)
    if existing:
        return serialize(_get_row(db, project_id, kind, row_id))
    values = validate_values(kind, values, create=True)
    if 'vehicle_id' in values:
        check_vehicle(db, project_id, values['vehicle_id'])
    if kind == 'vehicle-records':
        values.setdefault('recorded_by_name', user.display_name)
        values.setdefault('recorded_on', today_in(TIMEZONE).isoformat())
    else:
        values['project_id'] = project_id
    if hasattr(model, 'sort_order') and 'sort_order' not in values:
        values['sort_order'] = (db.query(func.max(model.sort_order)).filter(model.project_id == project_id).scalar() or 0) + 1
    row = model(id=row_id, created_by=user.id, **values)
    # Setting completed state at creation must preserve actor/date as normal toggles do.
    for key, prefix in (('done', 'done'), ('arrived', 'arrived'), ('is_closed', 'closed')):
        if values.get(key):
            setattr(row, prefix + '_by', user.id)
            setattr(row, prefix + '_at', utcnow())
    db.add(row)
    if kind == 'vehicles':
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, '车辆编号已使用，请核对后重试')
        from app.services.template_tree import sync_vehicle_documents
        sync_vehicle_documents(db, project, row, user)
    add_log(db, user, project_id, kind, row, 'create', new=values)
    if kind == 'items' and row.arrived:
        db.flush()  # Apply item defaults, including the demand and stock quantities.
        receive_arrival(db, user, row, no_history=True)
    touch_project(db, project)
    commit(db)
    return serialize(row)


@router.patch('/projects/{project_id}/{kind}/{row_id}')
@permission('authenticated')
def patch_record(project_id: str, kind: str, row_id: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    row = _get_row(db, project_id, kind, row_id)
    arrival_requested = kind == 'items' and 'arrived' in payload
    was_arrived = row.arrived if arrival_requested else False
    backfill = arrival_requested and payload['arrived'] == {'from': True, 'to': True}
    if backfill and not was_arrived:
        raise HTTPException(409, '此物品当前为待到货，请刷新后核对')
    changed = apply_patch(db, user, project_id, kind, row, payload)
    received = 0
    if arrival_requested and row.arrived and (not was_arrived or backfill):
        received = receive_arrival(db, user, row, unrecorded_only=backfill)
    if changed or received:
        touch_project(db, project)
    commit(db)
    result = serialize(row)
    if arrival_requested:
        result['arrival_received_quantity'] = received
    return result


@router.delete('/projects/{project_id}/{kind}/{row_id}')
@permission('authenticated')
def delete_record(project_id: str, kind: str, row_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    row = _get_row(db, project_id, kind, row_id, deleted=True)
    if not row.deleted_at:
        row.deleted_at = utcnow()
        add_log(db, user, project_id, kind, row, 'delete')
        touch_project(db, project)
    commit(db)
    return {'ok': True}


@router.post('/projects/{project_id}/{kind}/{row_id}/restore')
@permission('authenticated')
def restore_record(project_id: str, kind: str, row_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _project_write(db, user, project_id)
    row = _get_row(db, project_id, kind, row_id, deleted=True)
    ensure_restorable(row)
    if row.deleted_at:
        row.deleted_at = None
        add_log(db, user, project_id, kind, row, 'restore')
        touch_project(db, project)
    commit(db)
    return serialize(row)


@router.get('/vehicle-types')
@permission('authenticated')
def vehicle_types(db: Session = Depends(get_db), user=Depends(get_current_user)):
    return [serialize(row) for row in db.query(VehicleType).filter(VehicleType.deleted_at.is_(None)).order_by(VehicleType.sort_order, VehicleType.name).all()]


@router.post('/vehicle-types', status_code=201)
@permission('authenticated')
def create_vehicle_type(payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    recheck_user(db, user)
    values = dict(payload)
    row_id = client_id(values.pop('id', None))
    existing = db.get(VehicleType, row_id)
    if existing:
        if existing.deleted_at:
            raise HTTPException(409, '此车型已删除，请先恢复')
        return serialize(existing)
    row = VehicleType(id=row_id, created_by=user.id, **validate_values('vehicle-types', values, create=True))
    db.add(row)
    add_log(db, user, None, 'vehicle-types', row, 'create', new=values)
    commit(db)
    return serialize(row)


def _lock_type(db, row_id, user, deleted=False):
    db.execute(update(VehicleType).where(VehicleType.id == row_id).values(updated_at=VehicleType.updated_at))
    recheck_user(db, user)
    row = db.get(VehicleType, row_id, populate_existing=True)
    if not row or (row.deleted_at and not deleted):
        raise HTTPException(404, '车型不存在或已删除')
    return row


@router.patch('/vehicle-types/{row_id}')
@permission('authenticated')
def patch_vehicle_type(row_id: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    row = _lock_type(db, row_id, user)
    apply_patch(db, user, None, 'vehicle-types', row, payload)
    commit(db)
    return serialize(row)


@router.delete('/vehicle-types/{row_id}')
@permission('authenticated')
def delete_vehicle_type(row_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    row = _lock_type(db, row_id, user, deleted=True)
    if not row.deleted_at:
        row.deleted_at = utcnow()
        add_log(db, user, None, 'vehicle-types', row, 'delete')
    commit(db)
    return {'ok': True}


@router.post('/vehicle-types/{row_id}/restore')
@permission('authenticated')
def restore_vehicle_type(row_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    row = _lock_type(db, row_id, user, deleted=True)
    ensure_restorable(row)
    if row.deleted_at:
        row.deleted_at = None
        add_log(db, user, None, 'vehicle-types', row, 'restore')
    commit(db)
    return serialize(row)


@router.get('/history')
@permission('authenticated')
def history(project_id: str | None = None, user_id: str | None = None, before: int | None = None,
            db: Session = Depends(get_db), user=Depends(get_current_user)):
    query = db.query(ChangeLog)
    if project_id:
        query = query.filter(ChangeLog.project_id == project_id)
    if user_id:
        query = query.filter(ChangeLog.user_id == user_id)
    if before:
        query = query.filter(ChangeLog.seq < before)
    result = []
    projects = {p.id: p for p in db.query(Project).all()}
    for log in query.order_by(ChangeLog.seq.desc()).limit(100).all():
        data = serialize(log)
        data['can_restore'] = False
        project = projects.get(log.project_id)
        data['project_name'] = project.name if project else '模板与车型库'
        model = {'projects': Project, 'vehicle-types': VehicleType, 'files': File,
                 'templates': Template, 'template-rows': TemplateRow, **KIND_MODELS}.get(log.kind)
        if log.action == 'delete' and model:
            row = db.get(model, log.row_id)
            if row and row.deleted_at and row.deleted_at >= utcnow() - timedelta(days=30):
                data['can_restore'] = not project or not project.deleted_at or log.kind == 'projects'
                parent = None
                if isinstance(row, VehicleRecord):
                    parent = db.get(Vehicle, row.vehicle_id)
                elif isinstance(row, TemplateRow):
                    parent = db.get(Template, row.template_id)
                elif isinstance(row, File) and row.owner_kind in {'document', 'issue'}:
                    parent = db.get(Document if row.owner_kind == 'document' else Issue, row.owner_id)
                if parent is not None and parent.deleted_at:
                    data['can_restore'] = False
        result.append(data)
    return result


@router.get('/people')
@permission('authenticated')
def people(db: Session = Depends(get_db), user=Depends(get_current_user)):
    return [{'id': row.id, 'display_name': row.display_name} for row in db.query(User).order_by(User.display_name).all()]
