"""Files owned by a template; project creation takes an independent byte copy."""
import hashlib
from uuid import uuid4
from fastapi import APIRouter, Depends, File as Upload, UploadFile, HTTPException, Request
from sqlalchemy.orm import Session
from app import config
from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import TemplateAsset, User
from app.records import add_log, serialize, commit
from app.routers.templates import get_template, touch
from app.routers.files import clean_filename, file_path
from app.services.template_assets import track_new_file
from app.services.embedded_preview import embedded_image_response
from app.services.file_preview import ensure_file, native_mime, original_response, preview_response

router = APIRouter(prefix='/api', tags=['模板资料库'])


@router.get('/templates/{tid}/assets')
@permission('authenticated')
def list_assets(tid: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    get_template(db, tid)
    return [serialize(a) for a in db.query(TemplateAsset).filter_by(template_id=tid, deleted_at=None)
            .order_by(TemplateAsset.created_at, TemplateAsset.id).all()]


@router.post('/templates/{tid}/assets')
@permission('authenticated')
async def upload_asset(tid: str, file: UploadFile = Upload(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    get_template(db, tid)
    filename = clean_filename(file.filename)
    aid = str(uuid4())
    folder = config.UPLOAD_DIR / 'templates' / tid
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / aid
    actor_id, actor_version = user.id, user.token_version
    db.rollback()
    size, digest, head = 0, hashlib.sha256(), b''
    try:
        with path.open('xb') as out:
            path.chmod(0o600)
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > max(1, config.MAX_UPLOAD_MB) * 1024 * 1024:
                    raise HTTPException(413, f'单个文件不能超过 {config.MAX_UPLOAD_MB} MB')
                if not head:
                    head = chunk[:256]
                digest.update(chunk)
                out.write(chunk)
        if not size:
            raise HTTPException(400, '不能上传空文件')
        template = get_template(db, tid, lock=True)
        actor = db.get(User, actor_id, populate_existing=True)
        if not actor:
            raise HTTPException(401, '登录已失效，文件未保存')
        actor._session_version = actor_version
        recheck_user(db, actor)
        mime = native_mime(head, filename) or 'application/octet-stream'
        asset = TemplateAsset(id=aid, template_id=tid, filename=filename, size=size, mime=mime,
                              sha256=digest.hexdigest(), storage_path=str(path.relative_to(config.DATA_DIR)), created_by=actor.id)
        track_new_file(db, path)
        db.add(asset)
        db.flush()
        add_log(db, actor, None, 'template-assets', asset, 'create', new={'template_id': tid})
        touch(db, template)
        commit(db)
        return serialize(asset)
    except BaseException:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


def _get_asset(db, aid):
    asset = db.get(TemplateAsset, aid)
    if not asset or asset.deleted_at:
        raise HTTPException(404, '模板资料不存在')
    get_template(db, asset.template_id)
    db.close()  # Release the read transaction before preview generation or streaming.
    return asset


@router.get('/template-assets/{aid}')
@permission('authenticated')
def download_asset(aid: str, request: Request, preview: bool = False, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    asset = _get_asset(db, aid)
    return original_response(asset, file_path(asset), preview, request)


@router.get('/template-assets/{aid}/preview')
@permission('authenticated')
def preview_asset(aid: str, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    asset = _get_asset(db, aid)
    return preview_response(asset, file_path(asset), request)


@router.get('/template-assets/{aid}/preview/images/{index}')
@permission('authenticated')
def preview_image(aid: str, index: int, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = _get_asset(db, aid)
    path = file_path(row)
    ensure_file(path)
    return embedded_image_response(path, row.filename, index, request=request)
