"""四清单模板，复制到项目后不再联动。"""
from datetime import timedelta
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
from app.time_utils import utcnow

router = APIRouter(prefix="/api/templates", tags=["模板"])
KINDS = {"work": "工作", "document": "资料", "step": "车辆环节", "item": "物品"}
COLS = {"work": [("stage", "阶段"), ("name", "工作项")], "document": [("name", "资料名称")], "step": [("name", "环节名称")], "item": [("name", "名称"), ("spec", "规格"), ("quantity", "数量"), ("unit", "单位")]}
ROW_FIELDS = {"kind", "stage", "name", "spec", "quantity", "unit", "sort_order"}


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
    rows = db.query(TemplateRow).filter_by(template_id=template.id, deleted_at=None).order_by(TemplateRow.sort_order, TemplateRow.created_at).all()
    data = serialize(template)
    return {**data, "template": data, "rows": [serialize(r) for r in rows]}


def values_checked(payload, *, row=False, create=False):
    if not isinstance(payload, dict):
        raise HTTPException(422, "数据格式不正确")
    permitted = ROW_FIELDS if row else {"name", "note"}
    if set(payload) - permitted:
        raise HTTPException(422, "包含未知栏目")
    result = {}
    for key, value in payload.items():
        if key == "quantity":
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
                raise HTTPException(422, "数量须为大于等于零的数值")
        elif key == "sort_order":
            if isinstance(value, bool) or not isinstance(value, int) or abs(value) > 1000000:
                raise HTTPException(422, "顺序须为整数")
        else:
            if not isinstance(value, str):
                raise HTTPException(422, "请填写文字")
            value = value.strip()
            if len(value) > (10000 if key == "note" else 50 if key == "unit" else 200):
                raise HTTPException(422, "文字超出长度限制")
            if key == "name" and not value:
                raise HTTPException(422, "名称不能为空")
            if key == "kind" and value not in KINDS:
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
    for field, value in desired.items():
        old = getattr(target, field)
        if old != value:
            setattr(target, field, value)
            add_log(db, user, None, "template-rows" if is_row else "templates", target, "update", field, old, value)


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


@router.post("/import")
@permission("authenticated")
async def import_template(preview: bool = True, name: str = Form(""), file: UploadFile = File(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    raw = await read_upload_limited(file, MAX_EXCEL_BYTES, "Excel")
    wb = read_workbook(raw)
    rows, errors = [], []
    try:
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
                    rows.append(values_checked({**fields, "kind": kind}, row=True, create=True))
                except (ValueError, HTTPException) as error:
                    errors.append({"sheet": title, "row": value["_row"], "message": str(error.detail if isinstance(error, HTTPException) else error)})
        template_name = name.strip() or str(wb.properties.title or (file.filename or "导入模板").rsplit(".", 1)[0])[:200]
    finally:
        wb.close()
    result = {"creates": len(rows), "updates": 0, "errors": errors, "name": template_name, "sample": rows[:8]}
    if preview:
        return result
    if errors:
        raise HTTPException(422, {"message": "导入失败，未写入任何内容", **result})
    recheck_user(db, user)
    template = Template(id=str(uuid4()), name=template_name, created_by=user.id)
    db.add(template)
    db.flush()
    for i, fields in enumerate(rows):
        row = TemplateRow(id=str(uuid4()), template_id=template.id, created_by=user.id, sort_order=i, **fields)
        db.add(row)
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
    for row in db.query(TemplateRow).filter_by(template_id=tid, deleted_at=None).all():
        db.add(TemplateRow(id=str(uuid4()), template_id=target.id, created_by=user.id, **{field: getattr(row, field) for field in ROW_FIELDS}))
    add_log(db, user, None, "templates", target, "create")
    commit(db)
    return detail(db, target)


@router.get("/{tid}/export.xlsx")
def export_template(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid)
    rows = db.query(TemplateRow).filter_by(template_id=tid, deleted_at=None).order_by(TemplateRow.sort_order).all()
    data = workbook_bytes([(title, COLS[kind], [serialize(r) for r in rows if r.kind == kind]) for kind, title in KINDS.items()])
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
    if "sort_order" not in values:
        values["sort_order"] = db.query(TemplateRow).filter_by(template_id=tid).count()
    row = TemplateRow(id=rid, template_id=tid, created_by=user.id, **values)
    db.add(row)
    db.flush()
    add_log(db, user, None, "template-rows", row, "create", new={"template_id": tid})
    touch(db, template)
    commit(db)
    return serialize(row)


@router.put("/{tid}/rows/order")
@permission("authenticated")
def reorder(tid: str, payload: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    ids = payload.get("ids", [])
    if not isinstance(ids, list) or not all(isinstance(rid, str) for rid in ids) or len(set(ids)) != len(ids):
        raise HTTPException(422, "排序编号不能重复")
    rows = {r.id: r for r in db.query(TemplateRow).filter_by(template_id=tid, deleted_at=None)}
    if any(rid not in rows for rid in ids):
        raise HTTPException(422, "排序中有不属于此模板的行")
    for order, rid in enumerate(ids):
        row = rows[rid]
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
    return serialize(row)


@router.delete("/{tid}/rows/{rid}")
@permission("authenticated")
def delete_row(tid: str, rid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    template = get_template(db, tid, lock=True)
    recheck_user(db, user)
    row = template_row(db, tid, rid)
    row.deleted_at = utcnow()
    add_log(db, user, None, "template-rows", row, "delete", new={"template_id": tid})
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
    row.deleted_at = None
    add_log(db, user, None, "template-rows", row, "restore")
    touch(db, template)
    commit(db)
    return serialize(row)
