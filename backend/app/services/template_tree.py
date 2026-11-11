"""模板事项树、统一事项校验及独立项目副本。"""
from collections import defaultdict
from copy import deepcopy
import math
from uuid import uuid4

from fastapi import HTTPException

from app.models import TemplateRow, WorkItem, ProjectStep, Document, Item, Vehicle, File
from app.records import serialize

ROW_KINDS = {'chapter': '分组', 'work': '工作', 'document': '资料', 'step': '车辆环节', 'item': '物品'}
NESTED_FIELDS = {'checks', 'files', 'reference_docs', 'purchases'}


def validate_entries(field, value):
    if field in {'reference_docs', 'purchases'}:
        if not isinstance(value, list) or len(value) > 100:
            raise HTTPException(422, '参考资料和采购物品分别最多 100 项')
        permitted = ({'id', 'name', 'asset_id', 'note'} if field == 'reference_docs'
                     else {'id', 'name', 'spec', 'quantity', 'unit', 'note'})
        defaults = ({'note': ''} if field == 'reference_docs'
                    else {'spec': '', 'quantity': 1, 'unit': '件', 'note': ''})
        entries, ids = [], set()
        for raw in value:
            if not isinstance(raw, dict) or set(raw) - permitted:
                raise HTTPException(422, '事务配置包含未知栏目')
            entry = {**defaults, **raw}
            entry.setdefault('id', str(uuid4()))
            for key, content in entry.items():
                if key == 'quantity':
                    if isinstance(content, bool) or not isinstance(content, (int, float)) or not math.isfinite(content) or content < 0:
                        raise HTTPException(422, '采购数量须为大于等于零的数值')
                elif not isinstance(content, str) or len(content) > (10000 if key == 'note' else 36 if key in {'id', 'asset_id'} else 50 if key == 'unit' else 500):
                    raise HTTPException(422, '事务配置文字或编号格式不正确')
                else:
                    entry[key] = content.strip()
            if not entry.get('name') or not entry['id'] or entry['id'] in ids or (field == 'reference_docs' and not entry.get('asset_id')):
                raise HTTPException(422, '请填写名称并选择有效资料，条目编号不可重复')
            ids.add(entry['id'])
            entries.append(entry)
        return entries
    if not isinstance(value, list) or len(value) > (200 if field == 'checks' else 100):
        raise HTTPException(422, '检查点最多 200 条，关联资料最多 100 份')
    permitted = ({'id', 'name', 'description', 'required', 'safety'} if field == 'checks'
                 else {'id', 'code', 'name', 'template_no', 'required', 'scope', 'note', 'blank_asset_id'})
    defaults = ({'description': '', 'required': True, 'safety': False} if field == 'checks'
                else {'code': '', 'template_no': '', 'required': True, 'scope': 'project', 'note': ''})
    result, ids = [], set()
    for entry in value:
        if not isinstance(entry, dict) or set(entry) - permitted:
            raise HTTPException(422, '检查点或关联资料包含未知栏目')
        item = {**defaults, **entry}
        item.setdefault('id', str(uuid4()))
        if not isinstance(item['id'], str) or not 1 <= len(item['id']) <= 36 or item['id'] in ids:
            raise HTTPException(422, '检查点或关联资料编号无效或重复')
        ids.add(item['id'])
        for key, content in item.items():
            if key == 'blank_asset_id':
                if content is not None and (not isinstance(content, str) or not 1 <= len(content) <= 36):
                    raise HTTPException(422, '空白模板文件编号无效')
            elif key in {'required', 'safety'}:
                if not isinstance(content, bool):
                    raise HTTPException(422, '必需与安全项须为布尔值')
            elif key != 'id':
                limit = 10000 if key in {'description', 'note'} else 100 if key in {'code', 'template_no'} else 500
                if not isinstance(content, str) or len(content) > limit:
                    raise HTTPException(422, '检查点或关联资料文字超出长度限制')
                item[key] = content.strip()
        if not item.get('name'):
            raise HTTPException(422, '检查点和关联资料名称不能为空')
        if field == 'files' and item['scope'] not in {'project', 'vehicle'}:
            raise HTTPException(422, '资料范围须为项目一份或每台车一份')
        result.append(item)
    return result


def validate_shape(values):
    kind = values.get('kind')
    if (kind == 'step' or values.get('per_vehicle')) and len(values.get('name', '')) > 200:
        raise HTTPException(422, '车辆环节名称最多 200 个字符')
    if values.get('per_vehicle') and kind != 'work':
        raise HTTPException(422, '只有工作项可以设置按每台车记录')
    if values.get('checks') and kind not in {'work', 'step'}:
        raise HTTPException(422, '只有工作和车辆环节可以设置检查点')
    if (values.get('reference_docs') or values.get('purchases')) and kind not in {'work', 'step'}:
        raise HTTPException(422, '参考资料和采购物品请配置在事务内')
    if kind == 'chapter' and (values.get('files') or values.get('optional')):
        raise HTTPException(422, '请在分组内的工作、资料或物品事项上设置关联资料或可选项')


def active_rows(db, template_id):
    return db.query(TemplateRow).filter_by(template_id=template_id, deleted_at=None).order_by(
        TemplateRow.sort_order, TemplateRow.created_at, TemplateRow.id).all()


def row_values(row):
    return {key: getattr(row, key) for key in ('id', 'parent_id', 'kind', 'name', 'stage', 'sort_order',
                                             'optional', 'per_vehicle', 'checks', 'files', 'reference_docs', 'purchases')}


def validate_tree(rows):
    """Validate the complete proposed tree before a mutation is applied."""
    by_id = {row['id']: row for row in rows}
    for row in rows:
        validate_shape(row)
        parent_id, seen, depth = row.get('parent_id'), {row['id']}, 0
        while parent_id:
            parent = by_id.get(parent_id)
            if parent is None:
                raise HTTPException(422, '上级事项不存在、已删除或不属于此模板')
            if parent_id in seen:
                raise HTTPException(422, '事项不能移入自身或子事项')
            seen.add(parent_id)
            depth += 1
            if depth > 8:
                raise HTTPException(422, '事项最多支持 8 层嵌套')
            parent_id = parent.get('parent_id')


def validate_proposed(db, template_id, row_id, changes):
    rows = [row_values(row) for row in active_rows(db, template_id)]
    found = False
    for row in rows:
        if row['id'] == row_id:
            row.update(changes)
            found = True
    if not found:
        rows.append({'id': row_id, 'parent_id': None, 'kind': 'work', **changes})
    validate_tree(rows)
    from app.services.template_assets import validate_asset_links
    for row in rows:
        validate_asset_links(db, template_id, row)


def numbered_rows(rows):
    """A stable pre-order with computed numbers; model rows remain unchanged."""
    children = defaultdict(list)
    for row in rows:
        children[row.parent_id].append(row)
    for group in children.values():
        group.sort(key=lambda row: (row.sort_order, row.created_at, row.id))
    result = []

    def visit(parent_id, prefix='', ancestors=(), inherited_stage=''):
        for index, row in enumerate(children[parent_id], 1):
            number = f'{prefix}.{index}' if prefix else str(index)
            # A named parent is enough to organize the project work. Standalone
            # legacy rows can still use their explicit stage (or the usual default).
            stage = row.stage or inherited_stage or (row.name[:200] if children[row.id] or row.kind == 'chapter' else '')
            result.append((row, number, ' / '.join(ancestors)[:500], stage))
            visit(row.id, number, (*ancestors, f'{number} {row.name}'), stage)

    visit(None)
    return result


def serialized_rows(rows):
    return [{**serialize(row), 'number': number, 'chapter': chapter}
            for row, number, chapter, _ in numbered_rows(rows)]


def descendant_ids(rows, root_id):
    children = defaultdict(list)
    for row in rows:
        children[row.parent_id].append(row.id)
    result, pending = set(), [root_id]
    while pending:
        row_id = pending.pop()
        if row_id in result:
            continue
        result.add(row_id)
        pending.extend(children[row_id])
    return result


def redundant_stage_rows(rows, root_id):
    """Find old copied stage labels that should follow a moved/renamed parent.

    Prior seed data copied the parent's stage into every child. Only equal labels
    are redundant; a different explicit stage is a deliberate customization.
    """
    stages = {row.id: stage for row, _, _, stage in numbered_rows(rows)}
    subtree = descendant_ids(rows, root_id)
    return [row for row in rows if row.id in subtree and row.parent_id
            and row.stage and row.stage == stages.get(row.parent_id)]


def sync_vehicle_documents(db, project, vehicle, user):
    """Apply the project's copied rules to a newly added vehicle, idempotently.

    Tombstones count as existing copies so deleting a document is respected on retries.
    Rules live in the project snapshot, independent of later template edits or deletion.
    """
    existing = {row.rule_key for row in db.query(Document).filter_by(
        project_id=project.id, vehicle_id=vehicle.id).all()}
    for rule in project.vehicle_document_rules or []:
        if rule['rule_key'] in existing:
            continue
        values = deepcopy(rule)
        for field, model in (('work_id', WorkItem), ('step_id', ProjectStep)):
            if values.get(field) and db.get(model, values[field]) is None:
                values[field] = None
        if values.get('blank_file_id'):
            blank = db.get(File, values['blank_file_id'])
            if not blank or blank.project_id != project.id or blank.deleted_at:
                values['blank_file_id'] = None
        values['name'] = f"{rule['name']} · {vehicle.vehicle_no}"[:500]
        db.add(Document(id=str(uuid4()), project_id=project.id, created_by=user.id,
                        vehicle_id=vehicle.id, scope='vehicle', **values))
        existing.add(rule['rule_key'])
    db.flush()


def compile_template(db, template_id, project, user, optional_row_ids=None):
    """Copy the template once; the caller owns the project/template locks and transaction.

    Vehicles must already be flushed so per-vehicle documents can be copied for every vehicle.
    Missing optional_row_ids includes all optional items; an explicit empty list excludes them.
    """
    rows = active_rows(db, template_id)
    validate_tree([row_values(row) for row in rows])
    optional_ids = {row.id for row in rows if row.optional}
    if optional_row_ids is not None:
        if (not isinstance(optional_row_ids, list) or not all(isinstance(rid, str) for rid in optional_row_ids)
                or len(set(optional_row_ids)) != len(optional_row_ids) or set(optional_row_ids) - optional_ids):
            raise HTTPException(422, '所选可选事项不属于当前模板，请重新读取模板')
        selected = set(optional_row_ids)
    else:
        selected = optional_ids
    vehicles = db.query(Vehicle).filter_by(project_id=project.id, deleted_at=None).order_by(
        Vehicle.sort_order, Vehicle.created_at, Vehicle.id).all()
    from app.services.template_assets import validate_asset_links, project_asset
    for row in rows:
        validate_asset_links(db, template_id, row_values(row))
    document_order, vehicle_rules = 0, []
    asset_copies = {}
    omitted, execution_scopes = set(), {}
    for position, (source, number, chapter, stage) in enumerate(numbered_rows(rows)):
        # A deselected parent excludes its whole subtree, including required children.
        if source.parent_id in omitted or (source.optional and source.id not in selected):
            omitted.add(source.id)
            continue
        work_id, step_id = execution_scopes.get(source.parent_id, (None, None))
        if source.kind == 'chapter':
            execution_scopes[source.id] = (work_id, step_id)
            continue
        common = {'id': str(uuid4()), 'project_id': project.id, 'created_by': user.id,
                  'name': source.name, 'number': number, 'chapter': chapter, 'sort_order': position}
        references = [{**{key: entry[key] for key in ('id', 'name', 'note') if key in entry},
                       'file_id': project_asset(db, template_id, entry['asset_id'], project, user, asset_copies)}
                      for entry in source.reference_docs or []]
        if source.kind == 'work' and not source.per_vehicle:
            work = WorkItem(**common, stage=stage or '准备工作', note=source.note, checks=deepcopy(source.checks), reference_docs=references)
            db.add(work)
            work_id, step_id = work.id, None
        elif source.kind == 'step' or (source.kind == 'work' and source.per_vehicle):
            step = ProjectStep(**common, note=source.note, checks=deepcopy(source.checks), reference_docs=references)
            db.add(step)
            work_id, step_id = None, step.id
        elif source.kind == 'item':
            db.add(Item(**common, note=source.note, spec=source.spec, quantity=source.quantity, unit=source.unit, work_id=work_id, step_id=step_id))
        execution_scopes[source.id] = (work_id, step_id)
        db.flush()
        for purchase in source.purchases or []:
            db.add(Item(id=str(uuid4()), project_id=project.id, created_by=user.id,
                        name=purchase['name'], spec=purchase.get('spec', ''), quantity=purchase.get('quantity', 1),
                        unit=purchase.get('unit', '件'), note=purchase.get('note', ''),
                        number=number, chapter=chapter, sort_order=position, work_id=work_id, step_id=step_id))
        files = deepcopy(source.files or [])
        if source.kind == 'document' and not files:
            files = [{'name': source.name, 'note': source.note, 'required': True, 'scope': 'project'}]
        file_path = chapter
        if source.kind == 'document':
            # A document list has no separate project row. Copy its own label
            # into the path so the project can display that list independently
            # of the live template, even when its files have different names.
            own_path = f'{number} {source.name}'[:500]
            parent_budget = max(0, 500 - len(own_path) - 3)
            parent_path = chapter[:parent_budget]
            file_path = f'{parent_path} / {own_path}' if parent_path else own_path
        for file in files:
            values = {'name': file['name'], 'number': number, 'chapter': file_path,
                      'note': file.get('note', ''), 'code': file.get('code', ''),
                      'template_no': file.get('template_no', ''),
                      'blank_file_id': project_asset(db, template_id, file['blank_asset_id'], project, user, asset_copies) if file.get('blank_asset_id') else None, 'required': file.get('required', True),
                      'work_id': work_id, 'step_id': step_id, 'sort_order': document_order}
            if file.get('scope') == 'vehicle':
                vehicle_rules.append({**values, 'rule_key': f"{source.id}:{file.get('id') or uuid4()}"})
            else:
                db.add(Document(id=str(uuid4()), project_id=project.id, created_by=user.id,
                                scope='project', **values))
            document_order += 1
    project.vehicle_document_rules = vehicle_rules
    for vehicle in vehicles:
        sync_vehicle_documents(db, project, vehicle, user)
    db.flush()
