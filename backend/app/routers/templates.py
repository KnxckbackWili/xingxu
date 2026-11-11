"""任意层级的统一事项模板，复制到项目后不再联动。"""
from datetime import timedelta
from copy import deepcopy
import json
import math
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import Template, TemplateRow, User, ChangeLog
from app.records import add_log, serialize, client_id, commit
from app.routers.excel import xlsx_response
from app.services.excel_io import read_workbook, read_sheet, workbook_bytes, MAX_EXCEL_BYTES
from app.services.upload_safety import read_upload_limited
from app.services.template_tree import (ROW_KINDS, NESTED_FIELDS, active_rows, serialized_rows,
                                        validate_entries, validate_proposed, validate_tree,
                                        row_values, descendant_ids, redundant_stage_rows)
from app.time_utils import utcnow

router = APIRouter(prefix="/api/templates", tags=["模板"])
KINDS = {"work": "工作", "document": "资料", "step": "车辆环节", "item": "物品"}
COLS = {"work": [("stage", "阶段"), ("name", "工作项")], "document": [("name", "资料名称")], "step": [("name", "环节名称")], "item": [("name", "名称"), ("spec", "规格"), ("quantity", "数量"), ("unit", "单位")]}
ROW_FIELDS = {"kind", "stage", "name", "spec", "quantity", "unit", "sort_order", "parent_id",
              "note", "optional", "per_vehicle", "checks", "files", "reference_docs", "purchases"}
TREE_COLUMNS = [("number", "编号"), ("parent_number", "上级编号"), ("kind", "类型"), ("name", "名称"),
                ("stage", "阶段"), ("note", "说明"), ("optional", "可选"), ("per_vehicle", "每台车"),
                ("spec", "规格"), ("quantity", "数量"), ("unit", "单位"),
                ("checks", "检查点JSON"), ("files", "资料JSON"),
                ("reference_docs", "参考资料JSON"), ("purchases", "采购物品JSON")]


def get_template(db, tid, *, lock=False, deleted=False):
    if lock:
        db.execute(update(Template).where(Template.id == tid).values(rev=Template.rev))
    row = db.get(Template, tid, populate_existing=True)
    if row is None or (row.deleted_at and not deleted):
        raise HTTPException(404, "模板不存在或已删除")
    return row


def touch(db, template):
    db.flush()
    db.execute(update(Template).where(Template.id == template.id).values(rev=Template.rev + 1, updated_at=utcnow()))


def detail(db, template):
    rows = active_rows(db, template.id)
    data = serialize(template)
    return {**data, "template": data, "rows": serialized_rows(rows)}


def values_checked(payload, *, row=False, create=False):
    if not isinstance(payload, dict):
        raise HTTPException(422, "数据格式不正确")
    permitted = ROW_FIELDS if row else {"name", "note"}
    if set(payload) - permitted:
        raise HTTPException(422, "包含未知栏目")
    result = {}
    for key, value in payload.items():
        if key in NESTED_FIELDS:
            value = validate_entries(key, value)
        elif key == "parent_id":
            if value is not None and (not isinstance(value, str) or not 1 <= len(value) <= 36):
                raise HTTPException(422, "上级事项编号无效")
        elif key in {"optional", "per_vehicle"}:
            if not isinstance(value, bool):
                raise HTTPException(422, "可选和每台车须为布尔值")
        elif key == "quantity":
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
                raise HTTPException(422, "数量须为大于等于零的数值")
        elif key == "sort_order":
            if isinstance(value, bool) or not isinstance(value, int) or abs(value) > 1000000:
                raise HTTPException(422, "顺序须为整数")
        else:
            if not isinstance(value, str):
                raise HTTPException(422, "请填写文字")
            value = value.strip()
            if len(value) > (10000 if key == "note" else 50 if key == "unit" else 500 if key in {"name", "spec"} and row else 200):
                raise HTTPException(422, "文字超出长度限制")
            if key == "name" and not value:
                raise HTTPException(422, "名称不能为空")
            if key == "kind" and value not in ROW_KINDS:
                raise HTTPException(422, "模板清单类型不正确")
        result[key] = value
    if create and (not result.get("name") or (row and not result.get("kind"))):
        raise HTTPException(422, "请填写名称与清单类型")
    return result


def patch(db, user, target, payload, *, is_row=False):
    if not isinstance(payload, dict) or not payload:
        raise HTTPException(422, "没有要保存的栏目")
    desired = {}
    for field, change in payload.items():
        if field not in (ROW_FIELDS if is_row else {"name", "note"}):
            raise HTTPException(422, "未知栏目")
        if not isinstance(change, dict) or set(change) != {"from", "to"}:
            raise HTTPException(422, "每个栏目须提供 from 和 to")
        current = getattr(target, field)
        if current != change["from"]:
            last = db.query(ChangeLog).filter_by(row_id=target.id, field=field).order_by(ChangeLog.seq.desc()).first()
            raise HTTPException(409, {"field": field, "current": current, "changed_by": last.user_name if last else "其他成员"})
        desired[field] = change["to"]
    desired = values_checked(desired, row=is_row)
    inherited_rows = []
    if is_row:
        if desired.get('kind', target.kind) == 'document' and 'files' in desired and not desired['files']:
            raise HTTPException(422, '资料清单至少保留一份资料；不再需要时请删除整个事项')
        moving = 'parent_id' in desired and desired['parent_id'] != target.parent_id
        renaming = 'name' in desired and desired['name'] != target.name
        if moving or renaming:
            inherited_rows = redundant_stage_rows(active_rows(db, target.template_id), target.id)
            if 'stage' not in desired and (target in inherited_rows or (renaming and target.stage == target.name)):
                desired['stage'] = ''
        validate_proposed(db, target.template_id, target.id, desired)
    for field, value in desired.items():
        old = getattr(target, field)
        if old != value:
            setattr(target, field, value)
            add_log(db, user, None, "template-rows" if is_row else "templates", target, "update", field, old, value)
    for child in inherited_rows:
        if child.id != target.id:
            add_log(db, user, None, 'template-rows', child, 'update', 'stage', child.stage, '')
            child.stage = ''


@router.get("")
def list_templates(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return [detail(db, t) for t in db.query(Template).filter_by(deleted_at=None).order_by(Template.created_at)]


@router.post("")
@permission("authenticated")
def create_template(payload: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rid = client_id(payload.pop("id", None))
    existing = db.get(Template, rid)
    if existing:
        if existing.deleted_at:
            raise HTTPException(409, "此模板已删除，请先恢复")
        return detail(db, existing)
    recheck_user(db, user)
    row = Template(id=rid, created_by=user.id, **values_checked(payload, create=True))
    db.add(row)
    db.flush()
    add_log(db, user, None, "templates", row, "create")
    commit(db)
    return detail(db, row)


def _import_rows(wb):
    from app.services.excel_io import parse_bool
    rows, errors = [], []
    sheet_name = next((name for name in ('事项内容', '章节内容') if name in wb.sheetnames), None)
    if sheet_name:
        values, invalid = read_sheet(wb[sheet_name], TREE_COLUMNS, {"number", "kind", "name"})
        errors.extend([{**e, "sheet": sheet_name} for e in invalid])
        numbers, pending = {}, []
        reverse_kinds = {label: kind for kind, label in ROW_KINDS.items()}
        reverse_kinds["章节"] = "chapter"  # Earlier exported group labels.
        for value in values:
            try:
                number = str(value.get("number") or "").strip()
                if not number or len(number) > 50 or number in numbers:
                    raise ValueError("事项编号不能为空或重复，且最多 50 个字符")
                rid = str(uuid4())
                fields = {key: value[key] for key in ROW_FIELDS - {"parent_id"} if key in value}
                fields["kind"] = reverse_kinds.get(fields["kind"], fields["kind"])
                for key in ("optional", "per_vehicle"):
                    fields[key] = parse_bool(fields.get(key))
                for key in NESTED_FIELDS:
                    fields[key] = json.loads(fields[key]) if fields.get(key) else []
                fields["quantity"] = float(fields.get("quantity") if fields.get("quantity") not in (None, "") else 1)
                for key in ("stage", "note", "spec", "unit"):
                    fields[key] = str(fields.get(key) or ("件" if key == "unit" else ""))
                fields = values_checked(fields, row=True, create=True)
                fields.update(id=rid, sort_order=len(rows))
                rows.append(fields)
                numbers[number] = rid
                pending.append((fields, str(value.get("parent_number") or "").strip(), value["_row"]))
            except (ValueError, TypeError, HTTPException) as error:
                errors.append({"sheet": sheet_name, "row": value["_row"], "message": str(error.detail if isinstance(error, HTTPException) else error)})
        for fields, parent, line in pending:
            if parent and parent not in numbers:
                errors.append({"sheet": sheet_name, "row": line, "message": "上级编号不存在"})
            fields["parent_id"] = numbers.get(parent)
        if not errors:
            try:
                validate_tree(rows)
            except HTTPException as error:
                errors.append({"sheet": sheet_name, "row": 0, "message": str(error.detail)})
        return rows, errors
    # Earlier 4.0 workbooks remain importable with no hierarchy.
    for kind, title in KINDS.items():
        if title not in wb.sheetnames:
            errors.append({"row": 0, "message": f"缺少工作表：{title}"})
            continue
        values, invalid = read_sheet(wb[title], COLS[kind], {"name"}, {"名称": "name", "工作名称": "name", "资料": "name", "环节": "name"})
        errors.extend([{**e, "sheet": title} for e in invalid])
        for value in values:
            try:
                fields = {k: str(v if v is not None else "") for k, v in value.items() if k != "_row"}
                if "quantity" in fields:
                    fields["quantity"] = float(fields["quantity"] or 1)
                rows.append({"id": str(uuid4()), "sort_order": len(rows), **values_checked({**fields, "kind": kind}, row=True, create=True)})
            except (ValueError, HTTPException) as error:
                errors.append({"sheet": title, "row": value["_row"], "message": str(error.detail if isinstance(error, HTTPException) else error)})
    return rows, errors


def _insert_tree(db, template, rows, user):
    # Insert parents first for immediate foreign-key checks on both supported databases.
    pending, inserted = list(rows), set()
    while pending:
        ready = [row for row in pending if row.get("parent_id") is None or row["parent_id"] in inserted]
        if not ready:
            raise HTTPException(422, "事项结构无效")
        for fields in ready:
            from app.services.template_assets import validate_asset_links
            validate_asset_links(db, template.id, fields)
            db.add(TemplateRow(template_id=template.id, created_by=user.id, **fields))
            db.flush()
            inserted.add(fields["id"])
            pending.remove(fields)


@router.post("/import")
@permission("authenticated")
async def import_template(preview: bool = True, name: str = Form(""), file: UploadFile = File(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    raw = await read_upload_limited(file, MAX_EXCEL_BYTES, "Excel")
    wb = read_workbook(raw)
    try:
        rows, errors = _import_rows(wb)
        template_name = name.strip() or str(wb.properties.title or (file.filename or "导入模板").rsplit(".", 1)[0])[:200]
    finally:
        wb.close()
    from app.models import TemplateAsset
    from app.routers.files import file_path
    from app.services.template_assets import copy_asset
    asset_ids = {entry['asset_id'] for row in rows for entry in row.get('reference_docs', [])}
    asset_ids.update(entry['blank_asset_id'] for row in rows for entry in row.get('files', []) if entry.get('blank_asset_id'))
    source_assets = {}
    for aid in sorted(asset_ids):
        asset = db.get(TemplateAsset, aid)
        source_template = db.get(Template, asset.template_id) if asset else None
        if not asset or asset.deleted_at or not source_template or source_template.deleted_at or not file_path(asset).is_file():
            errors.append({'row': 0, 'message': '工作簿引用的资料库文件不存在或已删除，请在来源系统恢复文件后重新导入', 'asset_id': aid})
        else:
            source_assets[aid] = asset
    result = {"creates": len(rows), "updates": 0, "errors": errors, "name": template_name, "sample": rows[:8]}
    if preview:
        return result
    if errors:
        raise HTTPException(422, {"message": "导入失败，未写入任何内容", **result})
    for source_tid in sorted({asset.template_id for asset in source_assets.values()}):
        get_template(db, source_tid, lock=True)
    recheck_user(db, user)
    # Locking the source templates prevents an asset disappearing during the copy.
    for asset in source_assets.values():
        db.refresh(asset)
        if asset.deleted_at:
            raise HTTPException(409, '来源文件已删除，请重新预览导入')
    template = Template(id=str(uuid4()), name=template_name, created_by=user.id)
    db.add(template)
    db.flush()
    mapped = {aid: copy_asset(db, asset, user, template_id=template.id).id for aid, asset in source_assets.items()}
    for row in rows:
        for entry in row.get('reference_docs', []):
            entry['asset_id'] = mapped[entry['asset_id']]
        for entry in row.get('files', []):
            if entry.get('blank_asset_id'):
                entry['blank_asset_id'] = mapped[entry['blank_asset_id']]
    _insert_tree(db, template, rows, user)
    add_log(db, user, None, "templates", template, "import")
    commit(db)
    return {**result, **detail(db, template), "imported": True}


@router.get("/{tid}")
def read_template(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return detail(db, get_template(db, tid))


@router.patch("/{tid}")
@permission("authenticated")
def update_template(tid: str, payload: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    patch(db, user, template, payload)
    touch(db, template)
    commit(db)
    return detail(db, template)


@router.delete("/{tid}")
@permission("authenticated")
def delete_template(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    template.deleted_at = utcnow()
    add_log(db, user, None, "templates", template, "delete")
    touch(db, template)
    commit(db)
    return {"ok": True}


@router.post("/{tid}/restore")
@permission("authenticated")
def restore_template(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True, deleted=True)
    recheck_user(db, user)
    if template.deleted_at and template.deleted_at < utcnow() - timedelta(days=30):
        raise HTTPException(410, "已超过 30 天恢复期")
    template.deleted_at = None
    add_log(db, user, None, "templates", template, "restore")
    touch(db, template)
    commit(db)
    return detail(db, template)


@router.post("/{tid}/copy")
@permission("authenticated")
def copy_template(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    source = get_template(db, tid, lock=True)
    recheck_user(db, user)
    target = Template(id=str(uuid4()), name=source.name[:190] + " · 副本", note=source.note, created_by=user.id)
    db.add(target)
    db.flush()
    rows = active_rows(db, tid)
    ids = {row.id: str(uuid4()) for row in rows}
    from app.models import TemplateAsset
    from app.services.template_assets import copy_asset
    asset_ids = {a.id: copy_asset(db, a, user, template_id=target.id).id
                 for a in db.query(TemplateAsset).filter_by(template_id=tid, deleted_at=None).all()}
    copies = []
    for row in rows:
        fields = deepcopy({field: getattr(row, field) for field in ROW_FIELDS})
        fields.update(id=ids[row.id], parent_id=ids.get(row.parent_id))
        for field in NESTED_FIELDS:
            for entry in fields[field]:
                entry['id'] = str(uuid4())
        for entry in fields['reference_docs']:
            entry['asset_id'] = asset_ids[entry['asset_id']]
        for entry in fields['files']:
            if entry.get('blank_asset_id'):
                entry['blank_asset_id'] = asset_ids[entry['blank_asset_id']]
        copies.append(fields)
    _insert_tree(db, target, copies, user)
    add_log(db, user, None, "templates", target, "create")
    commit(db)
    return detail(db, target)


@router.get("/{tid}/export.xlsx")
def export_template(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid)
    rows = active_rows(db, tid)
    tree = serialized_rows(rows)
    numbers = {row['id']: row['number'] for row in tree}
    content = [{**row, 'kind': ROW_KINDS[row['kind']], 'parent_number': numbers.get(row['parent_id'], ''),
                **{field: json.dumps(row[field], ensure_ascii=False) for field in NESTED_FIELDS}} for row in tree]
    if any(len(row[field]) > 32767 for row in content for field in NESTED_FIELDS):
        raise HTTPException(422, '单个事项的检查点或资料内容超出 Excel 单元格限制，请拆分事项后再导出')
    data = workbook_bytes([('事项内容', TREE_COLUMNS, content)] +
                          [(title, COLS[kind], [serialize(r) for r in rows if r.kind == kind]) for kind, title in KINDS.items()])
    return xlsx_response(data, template.name + ".xlsx")


@router.post("/{tid}/rows")
@permission("authenticated")
def add_row(tid: str, payload: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    rid = client_id(payload.pop("id", None))
    existing = db.get(TemplateRow, rid)
    if existing:
        if existing.template_id != tid or existing.deleted_at:
            raise HTTPException(409, "记录编号已使用")
        return serialize(existing)
    values = values_checked(payload, row=True, create=True)
    if values['kind'] == 'document' and not values.get('files'):
        values['files'] = validate_entries('files', [{'name': values['name'], 'note': values.get('note', '')}])
    validate_proposed(db, tid, rid, values)
    if "sort_order" not in values:
        siblings = [r.sort_order for r in active_rows(db, tid) if r.parent_id == values.get('parent_id')]
        values["sort_order"] = max(siblings, default=-1) + 1
    row = TemplateRow(id=rid, template_id=tid, created_by=user.id, **values)
    db.add(row)
    db.flush()
    add_log(db, user, None, "template-rows", row, "create", new={"template_id": tid})
    touch(db, template)
    commit(db)
    return next(r for r in detail(db, template)['rows'] if r['id'] == row.id)


@router.put("/{tid}/rows/order")
@permission("authenticated")
def reorder(tid: str, payload: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    ids = payload.get("ids", [])
    if not isinstance(ids, list) or not all(isinstance(rid, str) for rid in ids) or len(set(ids)) != len(ids):
        raise HTTPException(422, "排序编号不能重复")
    rows = {r.id: r for r in active_rows(db, tid)}
    if any(rid not in rows for rid in ids):
        raise HTTPException(422, "排序中有不属于此模板的行")
    # Full tree orders and complete single-sibling orders are both accepted. A partial
    # sibling list would collide with unseen rows and silently reshuffle collaborators' work.
    parents = {rows[rid].parent_id for rid in ids}
    if any({r.id for r in rows.values() if r.parent_id == parent} - set(ids) for parent in parents):
        raise HTTPException(409, "事项内容已变化，请刷新后调整顺序")
    counts = {}
    for rid in ids:
        row = rows[rid]
        order = counts.get(row.parent_id, 0)
        counts[row.parent_id] = order + 1
        if row.sort_order != order:
            add_log(db, user, None, "template-rows", row, "update", "sort_order", row.sort_order, order)
            row.sort_order = order
    touch(db, template)
    commit(db)
    return detail(db, template)


def template_row(db, tid, rid, deleted=False):
    row = db.get(TemplateRow, rid)
    if not row or row.template_id != tid or (row.deleted_at and not deleted):
        raise HTTPException(404, "模板清单行不存在")
    return row


@router.patch("/{tid}/rows/{rid}")
@permission("authenticated")
def update_row(tid: str, rid: str, payload: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    row = template_row(db, tid, rid)
    patch(db, user, row, payload, is_row=True)
    touch(db, template)
    commit(db)
    return next(r for r in detail(db, template)['rows'] if r['id'] == row.id)


@router.delete("/{tid}/rows/{rid}")
@permission("authenticated")
def delete_row(tid: str, rid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    row = template_row(db, tid, rid)
    rows = active_rows(db, tid)
    deleted_ids = descendant_ids(rows, row.id)
    deleted_at = utcnow()
    for target in rows:
        if target.id in deleted_ids:
            target.deleted_at = deleted_at
            add_log(db, user, None, "template-rows", target, "delete", new={"template_id": tid})
    touch(db, template)
    commit(db)
    return {"ok": True}


@router.post("/{tid}/rows/{rid}/restore")
@permission("authenticated")
def restore_row(tid: str, rid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    row = template_row(db, tid, rid, deleted=True)
    if row.deleted_at and row.deleted_at < utcnow() - timedelta(days=30):
        raise HTTPException(410, "已超过 30 天恢复期")
    if row.parent_id:
        parent = db.get(TemplateRow, row.parent_id)
        if not parent or parent.deleted_at:
            raise HTTPException(409, "请先恢复上级事项")
    if row.deleted_at:
        rows = db.query(TemplateRow).filter_by(template_id=tid).all()
        restored_ids = descendant_ids(rows, rid)
        deleted_at = row.deleted_at
        restoring = [target for target in rows if target.id in restored_ids and target.deleted_at == deleted_at]
        validate_tree([row_values(target) for target in rows if not target.deleted_at or target in restoring])
        for target in rows:
            if target.id in restored_ids and target.deleted_at == deleted_at:
                target.deleted_at = None
                add_log(db, user, None, "template-rows", target, "restore")
    touch(db, template)
    commit(db)
    return serialize(row)
