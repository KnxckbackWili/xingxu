"""普通流式上传、受认证的下载与三十天文件恢复。"""
import hashlib
import re
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File as Upload, Form, HTTPException, Request, UploadFile
from sqlalchemy.orm import Session

from app import config
from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import Document, File, Issue, User, Vehicle
from app.records import add_log, project_or_404, serialize, touch_project
from app.services.embedded_preview import embedded_image_response
from app.services.file_preview import ensure_file, native_mime, original_response, preview_response
from app.time_utils import utcnow

router = APIRouter(prefix="/api", tags=["文件"])
BLOCKED = {".html", ".htm", ".svg", ".js", ".mjs", ".exe", ".com", ".bat", ".cmd", ".sh", ".ps1", ".vbs", ".msi", ".scr", ".php", ".jar", ".app", ".lnk"}


def clean_filename(name):
    name = re.sub(r"[\x00-\x1f\x7f]", "", (name or "文件").replace("\\", "/").split("/")[-1]).strip(" .")
    if not name or len(name) > 240:
        raise HTTPException(400, "文件名为空或太长")
    if Path(name).suffix.lower() in BLOCKED:
        raise HTTPException(400, "不允许上传可执行文件或活动网页，请压缩后留档")
    return name


def file_path(row):
    root = (config.DATA_DIR / "uploads").resolve()
    path = (config.DATA_DIR / row.storage_path).resolve()
    if not path.is_relative_to(root):
        raise HTTPException(400, "文件路径无效")
    return path


def validate_owner(db, pid, kind, oid, *, writable=False):
    if kind in {'visit-task', 'visit-check'}:
        from app.services.site_visits import validate_attachment_owner
        validate_attachment_owner(db, pid, kind, oid, writable=writable)
        return
    if kind == "other":
        if oid:
            raise HTTPException(422, "其他文件不能指定资料或问题")
        return
    model = {"document": Document, "issue": Issue}.get(kind)
    row = db.get(model, oid) if model and oid else None
    if row is None or row.project_id != pid or row.deleted_at:
        raise HTTPException(404, "关联资料或问题不存在")
    if isinstance(row, Document) and (row.scope == 'vehicle' or row.vehicle_id):
        vehicle = db.get(Vehicle, row.vehicle_id) if row.vehicle_id else None
        if vehicle is None or vehicle.project_id != pid or vehicle.deleted_at:
            raise HTTPException(404, "资料所属车辆不存在或已删除")


@router.post("/projects/{pid}/files")
@permission("authenticated")
async def upload_file(pid: str, file: UploadFile = Upload(...), owner_kind: str = Form("other"), owner_id: str = Form(""), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    project_or_404(db, pid)
    validate_owner(db, pid, owner_kind, owner_id, writable=True)
    filename = clean_filename(file.filename)
    fid = str(uuid4())
    folder = config.DATA_DIR / "uploads" / pid
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / fid
    size, digest, head = 0, hashlib.sha256(), b""
    limit = max(1, config.MAX_UPLOAD_MB) * 1024 * 1024
    actor_id, actor_version = user.id, user.token_version
    db.rollback()  # 不在接收文件时持有数据库事务。
    try:
        with path.open("xb") as out:
            path.chmod(0o600)
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, f"单个文件不能超过 {config.MAX_UPLOAD_MB} MB")
                if not head:
                    head = chunk[:256]
                digest.update(chunk)
                out.write(chunk)
        if not size:
            raise HTTPException(400, "不能上传空文件")
        project = project_or_404(db, pid, lock=True)
        actor = db.get(User, actor_id, populate_existing=True)
        if not actor:
            raise HTTPException(401, "登录已失效，文件未保存")
        actor._session_version = actor_version
        recheck_user(db, actor)
        validate_owner(db, pid, owner_kind, owner_id, writable=True)
        mime = native_mime(head, filename) or 'application/octet-stream'
        row = File(id=fid, project_id=pid, owner_kind=owner_kind, owner_id=owner_id or None, filename=filename, size=size, mime=mime, sha256=digest.hexdigest(), storage_path=str(path.relative_to(config.DATA_DIR)), created_by=actor.id)
        db.add(row)
        db.flush()
        add_log(db, actor, pid, "files", row, "create")
        touch_project(db, project)
        db.commit()
        return serialize(row)
    except BaseException:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


def get_file(db, fid, *, deleted=False, lock=False):
    row = db.get(File, fid)
    if not row or (row.deleted_at and not deleted):
        raise HTTPException(404, "文件不存在")
    project = project_or_404(db, row.project_id, lock=lock)
    db.refresh(row)
    if row.deleted_at and not deleted:
        raise HTTPException(404, "文件不存在")
    validate_owner(db, row.project_id, row.owner_kind, row.owner_id, writable=lock)
    return row, project


def readable_file(db, fid):
    row, _ = get_file(db, fid)
    # Columns are loaded; release the read transaction before parsing or streaming bytes.
    db.close()
    return row


@router.get("/files/{fid}")
def download_file(fid: str, request: Request, preview: bool = False, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = readable_file(db, fid)
    return original_response(row, file_path(row), preview, request)


@router.get("/files/{fid}/preview")
@permission("authenticated")
def preview_file(fid: str, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = readable_file(db, fid)
    return preview_response(row, file_path(row), request)


@router.delete("/files/{fid}")
@permission("authenticated")
def delete_file(fid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row, project = get_file(db, fid, lock=True)
    recheck_user(db, user)
    row.deleted_at = utcnow()
    add_log(db, user, row.project_id, "files", row, "delete")
    touch_project(db, project)
    db.commit()
    return {"ok": True, "id": fid}


@router.post("/files/{fid}/restore")
@permission("authenticated")
def restore_file(fid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row, project = get_file(db, fid, deleted=True, lock=True)
    recheck_user(db, user)
    if row.deleted_at and row.deleted_at < utcnow() - timedelta(days=30):
        raise HTTPException(410, "已超过 30 天恢复期")
    if not file_path(row).is_file():
        raise HTTPException(410, "原文件已被清理")
    if row.deleted_at:
        row.deleted_at = None
        add_log(db, user, row.project_id, "files", row, "restore")
        touch_project(db, project)
        db.commit()
    return serialize(row)


@router.get('/files/{fid}/preview/images/{index}')
@permission('authenticated')
def preview_image(fid: str, index: int, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = readable_file(db, fid)
    path = file_path(row)
    ensure_file(path)
    return embedded_image_response(path, row.filename, index, request=request)
