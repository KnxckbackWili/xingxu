"""项目/单页签导出和预览后原子导入。"""
from datetime import date
from io import BytesIO
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, File as Upload, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import Vehicle, VehicleRecord, VehicleType, WorkItem, Document, Item, Issue, File, User, ProjectStep, VehicleMark
from app.records import project_or_404, touch_project, serialize, add_log, commit, validate_values, json_value
from app.services.excel_io import (SCHEMAS, SHEET_NAMES, LIFECYCLE, MAX_EXCEL_BYTES, read_rows,
                                    parse_bool, parse_date, workbook_bytes)
from app.services.upload_safety import read_upload_limited
from app.services.item_stock import receive_arrival
from app.time_utils import utcnow

router = APIRouter(prefix="/api", tags=["Excel"])
MODELS = {"vehicles": Vehicle, "work": WorkItem, "documents": Document, "items": Item, "issues": Issue}


def xlsx_response(data, name):
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}", "Cache-Control": "private, no-store"})


def export_rows(db, pid, kind):
    vehicles = db.query(Vehicle).filter_by(project_id=pid, deleted_at=None).order_by(Vehicle.sort_order, Vehicle.created_at).all()
    lookup = {row.id: row.vehicle_no for row in vehicles}
    if kind == "vehicle-records":
        rows = db.query(VehicleRecord).filter(VehicleRecord.vehicle_id.in_(lookup), VehicleRecord.deleted_at.is_(None)).order_by(VehicleRecord.created_at).all()
    else:
        query = db.query(MODELS[kind]).filter_by(project_id=pid, deleted_at=None)
        if kind == "documents":
            query = query.filter(((Document.vehicle_id.is_(None)) & (Document.scope != 'vehicle')) | Document.vehicle_id.in_(lookup))
        rows = query.all()
    data = [serialize(row) for row in rows]
    for row in data:
        if kind in {"vehicle-records", "issues"}:
            row["vehicle_no"] = lookup.get(row.get("vehicle_id"), "")
        if kind == "documents":
            row["filenames"] = "、".join(f.filename for f in db.query(File).filter_by(project_id=pid, owner_kind="document", owner_id=row["id"], deleted_at=None))
    return data


@router.get("/projects/{pid}/export.xlsx")
def export_project(pid: str, kind: str = "", user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    project = project_or_404(db, pid)
    if kind and kind not in SCHEMAS:
        raise HTTPException(422, "未知的导出页签")
    kinds = [kind] if kind else list(SCHEMAS)
    sheets = []
    for k in kinds:
        columns, rows = list(SCHEMAS[k]), export_rows(db, pid, k)
        if k == "vehicles":
            steps = db.query(ProjectStep).filter_by(project_id=pid, deleted_at=None).order_by(ProjectStep.sort_order).all()
            marks = {(m.vehicle_id, m.step_id): m for m in db.query(VehicleMark).join(Vehicle, Vehicle.id == VehicleMark.vehicle_id).filter(Vehicle.project_id == pid, VehicleMark.deleted_at.is_(None))}
            names = {u.id: u.display_name for u in db.query(User)}
            for step in steps:
                prefix = "step_" + step.id
                columns.extend([(prefix, step.name + " · 已做"), (prefix + "_by", step.name + " · 操作者"), (prefix + "_at", step.name + " · 操作时间")])
                for row in rows:
                    mark = marks.get((row["id"], step.id))
                    row[prefix] = bool(mark)
                    row[prefix + "_by"] = names.get(mark.done_by, "") if mark else ""
                    row[prefix + "_at"] = mark.done_at.isoformat() + "Z" if mark else ""
        sheets.append((SHEET_NAMES[k], columns, rows))
    if not kind:
        from app.services.site_visits import export_visit_sheets
        visit_sheets = export_visit_sheets(db, pid)
        if visit_sheets[0][2]:
            sheets.extend(visit_sheets)
    data = workbook_bytes(sheets)
    return xlsx_response(data, f"{project.name}-{SHEET_NAMES.get(kind, '项目资料')}.xlsx")


@router.get("/projects/{pid}/lifecycle.xlsx")
def export_lifecycle(pid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    project = project_or_404(db, pid)
    data = []
    for vehicle in db.query(Vehicle).filter_by(project_id=pid, deleted_at=None).order_by(Vehicle.sort_order, Vehicle.created_at):
        records = db.query(VehicleRecord).filter_by(vehicle_id=vehicle.id, deleted_at=None).order_by(VehicleRecord.recorded_on, VehicleRecord.created_at).all()
        for record in records or [None]:
            row = {**serialize(vehicle), "project_name": project.name, "contract_no": project.contract_no, "index": len(data) + 1}
            if record:
                row.update({k: getattr(record, k) for k in ("category", "content", "recorded_by_name", "recorded_on")})
                if row["recorded_on"]:
                    parsed = date.fromisoformat(parse_date(row["recorded_on"]))
                    row["recorded_on"] = f"{parsed.year}.{parsed.month}.{parsed.day}"
            data.append(row)
    return xlsx_response(workbook_bytes([("车辆生命周期表", LIFECYCLE, data)]), f"{project.name}-车辆生命周期表.xlsx")


def import_plan(db, project, kind, rows, errors):
    """计划只包含纯数据，预览不创建 ORM 对象，也不更改会话。"""
    creates, updates, new_records, actions = 0, 0, 0, []
    unknown_models = set()
    known_models = {r.name for r in db.query(VehicleType).filter_by(deleted_at=None)}
    if kind == "lifecycle":
        existing = {v.vehicle_no: serialize(v) for v in db.query(Vehicle).filter_by(project_id=project.id, deleted_at=None)}
        deleted = {v.vehicle_no for v in db.query(Vehicle).filter(Vehicle.project_id == project.id, Vehicle.deleted_at.is_not(None))}
        seen = {(r.vehicle_id, r.category, r.content, r.recorded_on) for r in db.query(VehicleRecord).join(Vehicle, Vehicle.id == VehicleRecord.vehicle_id).filter(Vehicle.project_id == project.id, VehicleRecord.deleted_at.is_(None))}
        for row in rows:
            try:
                number = str(row["vehicle_no"])
                if number in deleted:
                    raise ValueError("此车辆编号在回收记录中，请先恢复车辆")
                values = {key: str(row.get(key) or "") for key, _ in SCHEMAS["vehicles"] if key in row}
                values = validate_values("vehicles", values, create=True)
                model = values.get("model")
                if model and model not in known_models:
                    unknown_models.add(model)
                vehicle = existing.get(number)
                if not vehicle:
                    vehicle = {**values, "id": str(uuid4())}
                    existing[number] = vehicle
                    actions.append(("create", "vehicles", vehicle["id"], values))
                    creates += 1
                else:
                    blanks = {k: v for k, v in values.items() if v and not vehicle.get(k)}
                    if blanks:
                        actions.append(("update", "vehicles", vehicle["id"], blanks))
                        vehicle.update(blanks)
                        updates += 1
                content = str(row.get("content") or "").strip()
                if content:
                    category = str(row.get("category") or "其他")
                    recorded_on = parse_date(row.get("recorded_on"))
                    key = (vehicle["id"], category, content, recorded_on)
                    if key not in seen:
                        values = validate_values("vehicle-records", {"vehicle_id": vehicle["id"], "category": category, "content": content, "recorded_by_name": str(row.get("recorded_by_name") or ""), "recorded_on": recorded_on}, create=True)
                        actions.append(("create", "vehicle-records", str(uuid4()), values))
                        new_records += 1
                        seen.add(key)
            except (ValueError, HTTPException) as error:
                errors.append({"row": row["_row"], "message": str(error.detail if isinstance(error, HTTPException) else error)})
    else:
        model_cls = MODELS[kind]
        key_fields = ["vehicle_no"] if kind == "vehicles" else (["stage", "name"] if kind == "work" else ["name"])
        existing = {tuple(getattr(r, k) for k in key_fields): serialize(r) for r in db.query(model_cls).filter_by(project_id=project.id, deleted_at=None)}
        deleted = {v.vehicle_no for v in db.query(Vehicle).filter(Vehicle.project_id == project.id, Vehicle.deleted_at.is_not(None))} if kind == "vehicles" else set()
        for row in rows:
            try:
                values = {}
                for field, label in SCHEMAS[kind]:
                    if field not in row or field == "filenames":
                        continue
                    value = row[field]
                    if field in {"done", "arrived"}:
                        values[field] = parse_bool(value)
                    elif field == "quantity":
                        values[field] = float(value) if value not in (None, "") else 1
                    else:
                        values[field] = str(value or "")
                if kind == "work":
                    values["stage"] = values.get("stage") or "准备工作"
                values = validate_values(kind, values, create=True)
                key = tuple(values[k] for k in key_fields)
                if kind == "vehicles" and values["vehicle_no"] in deleted:
                    raise ValueError("此车辆编号在回收记录中，请先恢复车辆")
                if kind == "vehicles" and values.get("model") and values["model"] not in known_models:
                    unknown_models.add(values["model"])
                old = existing.get(key)
                if old:
                    changes = {k: v for k, v in values.items() if old.get(k) != v}
                    if changes:
                        actions.append(("update", kind, old["id"], changes))
                        old.update(changes)
                        updates += 1
                else:
                    new_id = str(uuid4())
                    actions.append(("create", kind, new_id, values))
                    existing[key] = {"id": new_id, **values}
                    creates += 1
            except (ValueError, HTTPException) as error:
                errors.append({"row": row["_row"], "message": str(error.detail if isinstance(error, HTTPException) else error)})
    return {"creates": creates, "updates": updates, "records": new_records, "errors": errors, "unknown_models": sorted(unknown_models), "total": len(rows), "rev": project.rev, "sample": rows[:8]}, actions


@router.post("/projects/{pid}/import/{kind}")
@permission("authenticated")
async def import_project(pid: str, kind: str, preview: bool = True, add_models: bool = False, expected_rev: int | None = None, file: UploadFile = Upload(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if kind not in {"vehicles", "work", "documents", "items", "lifecycle"}:
        raise HTTPException(404, "不支持此类 Excel 导入")
    raw = await read_upload_limited(file, MAX_EXCEL_BYTES, "Excel")
    rows, errors = read_rows(raw, kind)
    project = project_or_404(db, pid, lock=not preview)
    recheck_user(db, user)
    if not preview and expected_rev is not None and project.rev != expected_rev:
        raise HTTPException(409, "预览后项目已变化，请重新预览再导入")
    result, actions = import_plan(db, project, kind, rows, errors)
    if preview:
        return result
    if result["errors"]:
        raise HTTPException(422, {"message": "请先修正有问题的行，未写入任何数据", **result})
    created_items = []
    arrival_candidates = {}
    for action, record_kind, rid, values in actions:
        cls = VehicleRecord if record_kind == "vehicle-records" else MODELS[record_kind]
        row = db.get(cls, rid) if action == "update" else cls(id=rid, created_by=user.id, **({} if record_kind == "vehicle-records" else {"project_id": pid}))
        if record_kind == "items" and "arrived" in values and rid not in arrival_candidates:
            arrival_candidates[rid] = (row, bool(row.arrived), action == "create")
        if action == "create" and hasattr(cls, "sort_order"):
            row.sort_order = db.query(cls).filter_by(project_id=pid).count()
        for field, value in values.items():
            old = getattr(row, field, None)
            setattr(row, field, value)
            if field in {"done", "arrived"}:
                by, at = ("done_by", "done_at") if field == "done" else ("arrived_by", "arrived_at")
                setattr(row, by, user.id if value else None)
                setattr(row, at, utcnow() if value else None)
            if action == "update":
                add_log(db, user, pid, record_kind, row, "update", field, old, value)
        db.add(row)
        db.flush()
        if action == "create" and record_kind == "vehicles":
            from app.services.template_tree import sync_vehicle_documents
            sync_vehicle_documents(db, project, row, user)
        if action == "create":
            add_log(db, user, pid, record_kind, row, "import", new=serialize(row))
            if record_kind == "items":
                created_items.append(row)
    # Repeated names in the workbook can amend the same item. Book only its
    # final quantity and status, comparing to its state before the first toggle.
    for row, was_arrived, new_item in arrival_candidates.values():
        if row.arrived and not was_arrived:
            receive_arrival(db, user, row, no_history=new_item)
    if add_models:
        for name in result["unknown_models"]:
            previous = db.query(VehicleType).filter_by(name=name).first()
            if previous:
                previous.deleted_at = None
                previous.is_enabled = True
                model = previous
            else:
                model = VehicleType(id=str(uuid4()), name=name, created_by=user.id)
                db.add(model)
            add_log(db, user, None, "vehicle-types", model, "import")
    if actions:
        touch_project(db, project)
    if kind == "items":
        # A duplicate name later in this file may have updated the newly created item.
        result["created_items"] = [{"id": item.id, "updated_at": json_value(item.updated_at)} for item in created_items]
    commit(db)
    return {**result, "imported": True}
