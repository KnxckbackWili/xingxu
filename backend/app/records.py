"""Shared record rules and transaction primitives for the v4 workspace."""
from datetime import date, datetime, timedelta
from decimal import Decimal
import math
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import inspect, update
from sqlalchemy.exc import IntegrityError

from app.models import (Project, ProjectStep, Vehicle, VehicleRecord, WorkItem, Issue,
                        Document, Item, ChangeLog)
from app.time_utils import utcnow

KIND_MODELS = {'steps': ProjectStep, 'vehicles': Vehicle, 'vehicle-records': VehicleRecord,
               'work': WorkItem, 'issues': Issue, 'documents': Document, 'items': Item}
FIELDS = {
    'projects': {'name': '项目名称', 'contract_no': '合同号', 'customer': '客户', 'note': '备注',
                 'status_label': '项目状态', 'amount_fen': '项目金额', 'personnel': '项目人员',
                 'expected_acceptance_date': '预计验收时间', 'visa_records': '签证情况', 'is_closed': '已结束'},
    'steps': {'name': '逐车事务', 'chapter': '分类', 'note': '说明', 'sort_order': '顺序'},
    'vehicles': {'vehicle_no': '车辆编号', 'fleet_no': '车号', 'model': '型号', 'config_no': '配置号',
                 'commissioning_note': '调车时间记录', 'note': '备注', 'sort_order': '顺序'},
    'vehicle-records': {'vehicle_id': '车辆', 'category': '分类', 'content': '变更内容',
                        'recorded_by_name': '记录人', 'recorded_on': '记录时间'},
    'work': {'stage': '分类', 'chapter': '分类', 'name': '事务', 'note': '备注', 'done': '已做', 'sort_order': '顺序'},
    'issues': {'vehicle_id': '车辆', 'description': '问题描述', 'responsible_party': '责任方', 'resolution': '处理结果', 'is_closed': '已关'},
    'documents': {'name': '资料', 'note': '备注', 'code': '资料编号', 'template_no': '模板编号', 'required': '必交', 'sort_order': '顺序'},
    'items': {'name': '名称', 'spec': '规格', 'quantity': '数量', 'unit': '单位', 'arrived': '已到',
              'item_code': '物品编号', 'category': '物品分类', 'ownership': '归属', 'serial_no': '序列号',
              'location': '现场位置', 'custodian': '保管人',
              'note': '备注', 'sort_order': '顺序'},
    'vehicle-types': {'name': '型号名称', 'note': '备注', 'is_enabled': '启用', 'sort_order': '顺序'},
}
BOOL_FIELDS = {'done', 'is_closed', 'arrived', 'is_enabled', 'required'}
REQUIRED = {'projects': {'name'}, 'steps': {'name'}, 'vehicles': {'vehicle_no'},
            'vehicle-records': {'vehicle_id', 'content'}, 'work': {'name'},
            'issues': {'description'}, 'documents': {'name'}, 'items': {'name'}, 'vehicle-types': {'name'}}


def json_value(value):
    if isinstance(value, datetime):
        return value.isoformat() + ('Z' if value.tzinfo is None else '')
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    return value


def serialize(row):
    result = {c.key: json_value(getattr(row, c.key)) for c in inspect(row).mapper.column_attrs
              if c.key not in {'password_hash', 'token_version', 'storage_path'}}
    return result


def client_id(value=None):
    if value is None:
        return str(uuid4())
    try:
        return str(UUID(str(value)))
    except (ValueError, TypeError):
        raise HTTPException(422, '记录编号必须是 UUID')


def project_or_404(db, project_id, lock=False, include_deleted=False):
    if lock:
        # Take a write lock before reading business rows on SQLite, row lock on PostgreSQL.
        db.execute(update(Project).where(Project.id == project_id).values(updated_at=Project.updated_at))
    project = db.get(Project, project_id, populate_existing=True)
    if project is None or (project.deleted_at and not include_deleted):
        raise HTTPException(404, '项目不存在或已删除')
    return project


def touch_project(db, project):
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, '编号或名称已存在，请核对后重试')
    db.execute(update(Project).where(Project.id == project.id)
               .values(rev=Project.rev + 1, updated_at=utcnow()).execution_options(synchronize_session=False))
    db.refresh(project)


def row_label(row):
    if type(row).__name__ == 'SiteVisit':
        return f'第 {row.sequence} 次进场'
    return str(getattr(row, 'name', None) or getattr(row, 'vehicle_no', None)
               or getattr(row, 'description', None) or getattr(row, 'content', None)
               or getattr(row, 'filename', None) or getattr(row, 'id', ''))[:500]


def add_log(db, user, project_id, kind, row, action, field='', old=None, new=None):
    log = ChangeLog(project_id=project_id, user_id=user.id, user_name=user.display_name,
                    kind=kind, row_id=row.id, row_label=row_label(row), action=action,
                    field=field, old_value=json_value(old), new_value=json_value(new))
    db.add(log)
    return log


def commit(db):
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, '编号或名称已存在，请核对后重试')


def validate_amount_fen(value):
    if value is not None and (type(value) is not int or not 0 <= value <= 99_999_999_999_999):
        raise HTTPException(422, '项目金额须以整数分提交，范围为 0 至 999,999,999,999.99 元，也可留空')


def validate_optional_date(value, label):
    if value is None:
        return
    try:
        if date.fromisoformat(value).isoformat() == value:
            return
    except (TypeError, ValueError):
        pass
    raise HTTPException(422, f'{label}应为有效的 YYYY-MM-DD 日期，也可留空')


def normalize_personnel(value):
    if not isinstance(value, list):
        raise HTTPException(422, '项目人员须为姓名列表')
    names = []
    for name in value:
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
            raise HTTPException(422, '人员姓名须为 1 到 100 字的文字')
        names.append(name.strip())
    return list(dict.fromkeys(names))


def normalize_visa_records(value):
    if not isinstance(value, list) or len(value) > 100:
        raise HTTPException(422, '签证情况须为列表，每个项目最多填写 100 条')
    records = []
    seen = set()
    for entry in value:
        if not isinstance(entry, dict) or set(entry) != {'person', 'destination', 'status', 'valid_until'}:
            raise HTTPException(422, '每条签证记录须包含人员、目的地、办理状态和有效期四个栏目')
        record = entry.copy()
        for key, label in [('person', '人员姓名'), ('destination', '目的地')]:
            text = record[key]
            if not isinstance(text, str) or not 1 <= len(text.strip()) <= 100:
                raise HTTPException(422, f'{label}须为 1 到 100 字的文字')
            record[key] = text.strip()
        if record['status'] not in ('待办理', '办理中', '已出签', '免签', '未获签'):
            raise HTTPException(422, '请选择有效的签证办理状态')
        validate_optional_date(record['valid_until'], '签证有效期')
        key = (record['person'], record['destination'])
        if key in seen:
            raise HTTPException(422, '同一人员在同一目的地只能填写一条签证记录')
        seen.add(key)
        records.append(record)
    return records


def validate_values(kind, values, *, create=False):
    if not isinstance(values, dict):
        raise HTTPException(422, '请提供记录字段')
    unknown = set(values) - set(FIELDS[kind])
    if unknown:
        raise HTTPException(422, '不支持的栏目：' + '、'.join(sorted(unknown)))
    if create and any(not values.get(field) for field in REQUIRED.get(kind, set())):
        raise HTTPException(422, '必填栏目不能为空')
    result = {}
    for key, value in values.items():
        if key in BOOL_FIELDS:
            if not isinstance(value, bool):
                raise HTTPException(422, '勾选状态必须是 true 或 false')
        elif key == 'amount_fen':
            validate_amount_fen(value)
        elif key == 'expected_acceptance_date':
            validate_optional_date(value, '预计验收时间')
        elif key == 'personnel':
            value = normalize_personnel(value)
        elif key == 'visa_records':
            value = normalize_visa_records(value)
        elif key == 'quantity':
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
                raise HTTPException(422, '数量必须是大于等于零的数值')
        elif key == 'sort_order':
            if isinstance(value, bool) or not isinstance(value, int) or abs(value) > 1000000:
                raise HTTPException(422, '顺序必须是整数')
        elif key == 'vehicle_id':
            if value is not None:
                value = client_id(value)
        elif key == 'recorded_on':
            if value in (None, ''):
                value = ''
            else:
                try:
                    value = date.fromisoformat(str(value).replace('.', '-').split('T')[0]).isoformat()
                except ValueError:
                    raise HTTPException(422, '记录时间应为 YYYY-MM-DD')
        else:
            if not isinstance(value, str):
                raise HTTPException(422, '文本栏目必须填写文字')
            value = value.strip()
            limit = (10000 if key in {'content', 'description', 'resolution', 'note', 'commissioning_note'}
                     else {'chapter': 500, 'recorded_by_name': 100, 'unit': 50, 'status_label': 40, 'responsible_party': 100}.get(key, 200))
            if len(value) > limit:
                raise HTTPException(422, f'{FIELDS[kind][key]}不能超过 {limit} 字')
            if key in REQUIRED.get(kind, set()) and not value:
                raise HTTPException(422, '必填栏目不能为空')
        if key == 'responsible_party' and any(ord(char) < 32 or char in '\x7f\x85\u2028\u2029' for char in value):
            raise HTTPException(422, '责任方须填写单行文字')
        if key == 'category' and kind == 'items' and value not in {'equipment', 'tool', 'spare_part', 'material', 'consumable', 'document', 'other'}:
            raise HTTPException(422, '物品分类不正确')
        if key == 'ownership' and kind == 'items' and value not in {'company', 'client', 'third_party'}:
            raise HTTPException(422, '物品归属不正确')
        if key == 'category' and kind != 'items' and value not in {'故障', '维修', '保养', '检查', '其他'}:
            raise HTTPException(422, '车辆记录分类不正确')
        result[key] = value
    return result


def check_vehicle(db, project_id, vehicle_id):
    if vehicle_id:
        vehicle = db.get(Vehicle, vehicle_id)
        if not vehicle or vehicle.project_id != project_id or vehicle.deleted_at:
            raise HTTPException(422, '关联车辆不存在或不属于本项目')


def ensure_restorable(row):
    if row.deleted_at and row.deleted_at < utcnow() - timedelta(days=30):
        raise HTTPException(410, '已超过 30 天恢复期限')


def apply_patch(db, user, project_id, kind, row, payload):
    if not payload or not isinstance(payload, dict):
        raise HTTPException(422, '没有要保存的栏目')
    desired, original = {}, {}
    for field, change in payload.items():
        if field not in FIELDS[kind]:
            raise HTTPException(422, '不支持的栏目：' + field)
        if isinstance(change, dict) and set(change) == {'from', 'to'}:
            desired[field], original[field] = change['to'], change['from']
        elif field in BOOL_FIELDS and isinstance(change, bool):
            desired[field] = change
        else:
            raise HTTPException(422, '保存栏目时必须包含 from 和 to')
    desired = validate_values(kind, desired)
    for field, expected in original.items():
        if field == 'amount_fen':
            validate_amount_fen(expected)
        if field == 'expected_acceptance_date':
            validate_optional_date(expected, '预计验收时间')
        if field == 'personnel':
            expected = normalize_personnel(expected)
        if field == 'visa_records':
            expected = normalize_visa_records(expected)
        current = json_value(getattr(row, field))
        if field not in BOOL_FIELDS and current != expected:
            last = db.query(ChangeLog).filter(ChangeLog.row_id == row.id, ChangeLog.field == field).order_by(ChangeLog.seq.desc()).first()
            raise HTTPException(409, {'field': field, 'current': current,
                                      'changed_by': last.user_name if last else '其他成员',
                                      'message': '这一格刚被其他成员修改'})
    if 'vehicle_id' in desired:
        check_vehicle(db, project_id, desired['vehicle_id'])
    changed = False
    for field, new in desired.items():
        old = getattr(row, field)
        if old == new:
            continue
        setattr(row, field, new)
        stamps = {'done': ('done_by', 'done_at'), 'arrived': ('arrived_by', 'arrived_at'),
                  'is_closed': ('closed_by', 'closed_at')}
        if field in stamps:
            by, at = stamps[field]
            if hasattr(row, by):
                setattr(row, by, user.id if new else None)
                setattr(row, at, utcnow() if new else None)
        add_log(db, user, project_id, kind, row, 'update', field, old, new)
        changed = True
    if changed:
        row.updated_at = utcnow()
    return changed
