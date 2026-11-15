"""Project visits, independently retained inspections and departure backups."""
from datetime import date
from typing import Literal
from uuid import uuid4
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import SiteVisit, VisitTask, VisitCheck, Vehicle, ChangeLog
from app.records import client_id, project_or_404, serialize, add_log, touch_project, commit, json_value
from app.time_utils import utcnow
from app.services.site_visits import CHECKS, visit_or_404, task_or_404, check_or_404, task_missing, export_visit_sheets
from app.services.excel_io import workbook_bytes
from app.routers.excel import xlsx_response

router = APIRouter(prefix='/api', tags=['进退场'])

class StrictBody(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)

class VisitBody(StrictBody):
    id: str | None = None
    entered_on: date
    entry_note: str = Field(default='', max_length=10000)
    vehicle_ids: list[str] | None = Field(default=None, max_length=1000)

class DepartureBody(StrictBody):
    departure_on: date
    reason: str = Field(min_length=1, max_length=10000)
    expected_status: Literal['on_site', 'preparing_departure'] | None = None

class TaskBody(StrictBody):
    id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    phase: Literal['entry', 'departure']
    vehicle_id: str | None = None
    required: bool = Field(default=True, strict=True)

class DoneBody(StrictBody):
    done: bool = Field(strict=True)

def _write(db, user, pid):
    project = project_or_404(db, pid, lock=True)
    recheck_user(db, user)
    return project

def _finish(db, project, row):
    touch_project(db, project)
    commit(db)
    return serialize(row)

def _new_task(db, user, visit, phase, kind, name, *, vehicle=None, order=0, identifier=None, required=True):
    vehicle_id = vehicle['id'] if vehicle and db.get(Vehicle, vehicle['id']) else None
    task = VisitTask(id=identifier or str(uuid4()), project_id=visit.project_id, visit_id=visit.id,
                     phase=phase, kind=kind, name=name, vehicle_id=vehicle_id,
                     vehicle_no=vehicle['vehicle_no'] if vehicle else '', required=required,
                     done=False, note='', sort_order=order, created_by=user.id)
    db.add(task)
    db.flush()
    add_log(db, user, visit.project_id, 'visit-tasks', task, 'create', new=serialize(task))
    if kind == 'inspection':
        for index, (key, title, description, safety) in enumerate(CHECKS):
            db.add(VisitCheck(id=str(uuid4()), project_id=visit.project_id, task_id=task.id,
                             check_key=key, name=title, description=description, required=True,
                             safety=safety, result='pending', note='', sort_order=index, created_by=user.id))
    return task

@router.post('/projects/{pid}/site-visits', status_code=201)
@permission('authenticated')
def create_visit(pid: str, body: VisitBody, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    identifier = client_id(body.id)
    selected = [client_id(v) for v in body.vehicle_ids] if body.vehicle_ids is not None else None
    if selected is not None and len(selected) != len(set(selected)):
        raise HTTPException(422, '车辆不能重复选择')
    prior = db.get(SiteVisit, identifier)
    if prior:
        if (prior.project_id != pid or prior.deleted_at or prior.entered_on != body.entered_on.isoformat()
                or prior.entry_note != body.entry_note or (selected is not None and set(selected) != {v['id'] for v in prior.vehicles})):
            raise HTTPException(409, '这个进场编号已有其他内容，请刷新核对')
        return serialize(prior)
    if db.query(SiteVisit.id).filter(SiteVisit.project_id == pid, SiteVisit.deleted_at.is_(None), SiteVisit.status != 'departed').first():
        raise HTTPException(409, '本项目还有未撤场的批次，请先完成该批次撤场')
    last = db.query(SiteVisit).filter_by(project_id=pid).order_by(SiteVisit.sequence.desc()).first()
    if last and last.departure_on and body.entered_on.isoformat() < last.departure_on:
        raise HTTPException(422, '再次进场日期不能早于上次撤场日期')
    vehicles = db.query(Vehicle).filter_by(project_id=pid, deleted_at=None).order_by(Vehicle.sort_order, Vehicle.vehicle_no).all()
    if selected is not None:
        if set(selected) - {v.id for v in vehicles}:
            raise HTTPException(422, '所选车辆不存在或不属于本项目')
        vehicles = [v for v in vehicles if v.id in selected]
    visit = SiteVisit(id=identifier, project_id=pid, sequence=(last.sequence + 1 if last else 1),
                      entered_on=body.entered_on.isoformat(), entry_note=body.entry_note, status='on_site',
                      vehicles=[{'id': v.id, 'vehicle_no': v.vehicle_no, 'model': v.model} for v in vehicles], created_by=user.id)
    db.add(visit)
    db.flush()
    _new_task(db, user, visit, 'entry', 'handover', '进场交接', order=0)
    for index, vehicle in enumerate(visit.vehicles, 1):
        _new_task(db, user, visit, 'entry', 'inspection', '进场车辆点检', vehicle=vehicle, order=index)
    add_log(db, user, pid, 'site-visits', visit, 'create', new=serialize(visit))
    return _finish(db, project, visit)

@router.post('/projects/{pid}/site-visits/{vid}/prepare-departure')
@permission('authenticated')
def prepare_departure(pid: str, vid: str, body: DepartureBody, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    visit = visit_or_404(db, pid, vid, writable=True)
    departure_on = body.departure_on.isoformat()
    if departure_on < visit.entered_on:
        raise HTTPException(422, '撤场日期不能早于进场日期')
    if visit.status == 'preparing_departure':
        if visit.departure_on == departure_on and visit.departure_reason == body.reason:
            return serialize(visit)
        raise HTTPException(409, '该批次已在准备撤场，请核对已登记的撤场日期和原因')
    if body.expected_status and visit.status != body.expected_status:
        raise HTTPException(409, '批次状态已变化，请刷新后重试')
    for field, value in [('status', 'preparing_departure'), ('departure_on', departure_on), ('departure_reason', body.reason)]:
        add_log(db, user, pid, 'site-visits', visit, 'update', field, getattr(visit, field), value)
        setattr(visit, field, value)
    order = (db.query(func.max(VisitTask.sort_order)).filter_by(visit_id=vid).scalar() or 0) + 1
    _new_task(db, user, visit, 'departure', 'handover', '撤场交接与现场状态确认', order=order)
    for vehicle in visit.vehicles:
        order += 1
        _new_task(db, user, visit, 'departure', 'inspection', '撤场车辆点检', vehicle=vehicle, order=order)
        order += 1
        _new_task(db, user, visit, 'departure', 'backup', '车辆参数备份', vehicle=vehicle, order=order)
    _new_task(db, user, visit, 'departure', 'backup', '调度文件备份', order=order + 1)
    _new_task(db, user, visit, 'departure', 'backup', '地图文件备份', order=order + 2)
    return _finish(db, project, visit)

@router.post('/projects/{pid}/site-visits/{vid}/tasks', status_code=201)
@permission('authenticated')
def create_task(pid: str, vid: str, body: TaskBody, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    visit = visit_or_404(db, pid, vid, writable=True)
    identifier = client_id(body.id)
    vehicle_id = client_id(body.vehicle_id) if body.vehicle_id else None
    prior = db.get(VisitTask, identifier)
    if prior:
        if (prior.project_id != pid or prior.visit_id != vid or prior.deleted_at or prior.kind != 'custom'
                or prior.name != body.name or prior.phase != body.phase or prior.vehicle_id != vehicle_id or prior.required != body.required):
            raise HTTPException(409, '这个事务编号已有其他内容，请刷新核对')
        return serialize(prior)
    if body.phase == 'departure' and visit.status != 'preparing_departure':
        raise HTTPException(409, '请先登记临时撤场，再补充撤场事务')
    vehicle = next((v for v in visit.vehicles if v['id'] == vehicle_id), None) if vehicle_id else None
    if vehicle_id and not vehicle:
        raise HTTPException(422, '车辆不在本次进场范围内')
    order = (db.query(func.max(VisitTask.sort_order)).filter_by(visit_id=vid).scalar() or 0) + 1
    task = _new_task(db, user, visit, body.phase, 'custom', body.name, vehicle=vehicle, order=order, identifier=identifier, required=body.required)
    return _finish(db, project, task)

def _patch(db, user, pid, kind, row, payload, allowed):
    if not isinstance(payload, dict) or not payload or set(payload) - allowed:
        raise HTTPException(422, '没有要保存的栏目或包含不支持的栏目')
    changes = {}
    for field, change in payload.items():
        if not isinstance(change, dict) or set(change) != {'from', 'to'}:
            raise HTTPException(422, '保存栏目时必须包含 from 和 to')
        value = change['to']
        if not isinstance(value, str) or len(value) > 10000:
            raise HTTPException(422, '请填写不超过 10000 字的文字')
        value = value.strip()
        if field == 'result' and value not in {'pending', 'normal', 'abnormal', 'unable'}:
            raise HTTPException(422, '检查结果不正确')
        current = json_value(getattr(row, field))
        if current != change['from']:
            last = db.query(ChangeLog).filter_by(row_id=row.id, field=field).order_by(ChangeLog.seq.desc()).first()
            raise HTTPException(409, {'field': field, 'current': current, 'changed_by': last.user_name if last else '其他成员', 'message': '这一项刚被其他成员修改'})
        changes[field] = value
    changed = False
    for field, value in changes.items():
        old = getattr(row, field)
        if old != value:
            setattr(row, field, value)
            add_log(db, user, pid, kind, row, 'update', field, old, value)
            changed = True
    return changed

@router.patch('/projects/{pid}/site-visits/{vid}')
@permission('authenticated')
def patch_visit(pid: str, vid: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    visit = visit_or_404(db, pid, vid, writable=True)
    if not isinstance(payload, dict) or not payload or set(payload) - {'entered_on', 'entry_note', 'departure_on', 'departure_reason'}:
        raise HTTPException(422, '不支持的批次栏目')
    values = {}
    for field, change in payload.items():
        if not isinstance(change, dict) or set(change) != {'from', 'to'} or not isinstance(change['to'], str):
            raise HTTPException(422, '保存栏目时必须包含 from 和 to')
        values[field] = change['to'].strip()
    entered = values.get('entered_on', visit.entered_on)
    departure = values.get('departure_on', visit.departure_on)
    try:
        if date.fromisoformat(entered).isoformat() != entered:
            raise ValueError()
        if departure and date.fromisoformat(departure).isoformat() != departure:
            raise ValueError()
    except ValueError:
        raise HTTPException(422, '日期应为 YYYY-MM-DD')
    prior = db.query(SiteVisit).filter(SiteVisit.project_id == pid, SiteVisit.sequence < visit.sequence).order_by(SiteVisit.sequence.desc()).first()
    if (departure and departure < entered) or (prior and prior.departure_on and entered < prior.departure_on):
        raise HTTPException(422, '日期顺序不正确：进场不能早于上次撤场，撤场不能早于本次进场')
    if visit.status == 'preparing_departure' and (not departure or not values.get('departure_reason', visit.departure_reason)):
        raise HTTPException(422, '撤场日期和原因不能为空')
    if _patch(db, user, pid, 'site-visits', visit, payload, {'entered_on', 'entry_note', 'departure_on', 'departure_reason'}):
        return _finish(db, project, visit)
    commit(db)
    return serialize(visit)

@router.patch('/projects/{pid}/visit-tasks/{tid}')
@permission('authenticated')
def patch_task(pid: str, tid: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    task = task_or_404(db, pid, tid, writable=True)
    if _patch(db, user, pid, 'visit-tasks', task, payload, {'note'}):
        return _finish(db, project, task)
    commit(db)
    return serialize(task)

@router.patch('/projects/{pid}/visit-checks/{cid}')
@permission('authenticated')
def patch_check(pid: str, cid: str, payload: dict = Body(...), db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    check = check_or_404(db, pid, cid, writable=True)
    if _patch(db, user, pid, 'visit-checks', check, payload, {'result', 'note'}):
        check.checked_by = user.id if check.result != 'pending' else None
        check.checked_at = utcnow() if check.result != 'pending' else None
        return _finish(db, project, check)
    commit(db)
    return serialize(check)

@router.put('/projects/{pid}/visit-tasks/{tid}/done')
@permission('authenticated')
def set_task_done(pid: str, tid: str, body: DoneBody, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = _write(db, user, pid)
    task = task_or_404(db, pid, tid, writable=True, allow_done=True)
    if body.done:
        missing = task_missing(db, task)
        if missing:
            raise HTTPException(409, {'message': '此事务尚有未完成要求：' + '；'.join(missing), 'missing': missing})
    if task.done != body.done:
        add_log(db, user, pid, 'visit-tasks', task, 'update', 'done', task.done, body.done)
        task.done, task.done_by, task.done_at = body.done, user.id if body.done else None, utcnow() if body.done else None
        return _finish(db, project, task)
    commit(db)
    return serialize(task)

@router.post('/projects/{pid}/site-visits/{vid}/complete-departure')
@permission('authenticated')
def complete_departure(pid: str, vid: str, payload: dict = Body(default={}), db: Session = Depends(get_db), user=Depends(get_current_user)):
    if payload:
        raise HTTPException(422, '确认撤场不需要额外字段')
    project = _write(db, user, pid)
    visit = visit_or_404(db, pid, vid)
    if visit.status == 'departed':
        return serialize(visit)
    if visit.status != 'preparing_departure':
        raise HTTPException(409, '请先登记临时撤场并完成撤场要求')
    tasks = db.query(VisitTask).filter_by(visit_id=vid, phase='departure', deleted_at=None).all()
    missing = []
    for task in tasks:
        if not task.required:
            continue
        label = f'{task.vehicle_no} {task.name}'.strip()
        if not task.done:
            missing.append(label + '：尚未确认完成')
        missing.extend(label + '：' + text for text in task_missing(db, task))
    if missing:
        raise HTTPException(409, {'message': '撤场前还有未完成要求：' + '；'.join(missing), 'missing': missing})
    add_log(db, user, pid, 'site-visits', visit, 'update', 'status', visit.status, 'departed')
    visit.status = 'departed'
    return _finish(db, project, visit)

@router.get('/projects/{pid}/site-visits/export.xlsx')
@permission('authenticated')
def export_visits(pid: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = project_or_404(db, pid)
    return xlsx_response(workbook_bytes(export_visit_sheets(db, pid)), f'{project.name}-进退场记录.xlsx')
