"""Files owned by a template; project creation takes an independent byte copy."""
import hashlib
from uuid import uuid4
from fastapi import APIRouter, Depends, File as Upload, UploadFile, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from app import config
from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import TemplateAsset, User
from app.records import add_log, serialize, commit
from app.routers.templates import get_template, touch
from app.routers.files import clean_filename, file_path
from app.services.template_assets import track_new_file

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
                    head = chunk[:32]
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
        mime = 'application/octet-stream'
        for magic, value in ((b'%PDF-', 'application/pdf'), (b'\x89PNG\r\n\x1a\n', 'image/png'),
                             (b'\xff\xd8\xff', 'image/jpeg'), (b'GIF87a', 'image/gif'), (b'GIF89a', 'image/gif')):
            if head.startswith(magic):
                mime = value
        if head.startswith(b'RIFF') and head[8:12] == b'WEBP':
            mime = 'image/webp'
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


@router.get('/template-assets/{aid}')
@permission('authenticated')
def download_asset(aid: str, preview: bool = False, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    asset = db.get(TemplateAsset, aid)
    if not asset or asset.deleted_at:
        raise HTTPException(404, '模板资料不存在')
    get_template(db, asset.template_id)
    path = file_path(asset)
    if not path.is_file():
        raise HTTPException(404, '磁盘上的原文件不存在')
    inline = preview and asset.mime in {'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'}
    return FileResponse(path, media_type=asset.mime, filename=asset.filename,
                        content_disposition_type='inline' if inline else 'attachment',
                        headers={'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'private, no-store'})
