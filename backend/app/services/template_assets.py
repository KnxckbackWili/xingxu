"""Template library ownership and independent, transaction-safe file snapshots."""
from pathlib import Path
from shutil import copyfileobj
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import event
from sqlalchemy.orm import Session
from app import config
from app.models import File, TemplateAsset


@event.listens_for(Session, 'after_commit')
def _keep_committed_files(db):
    db.info.pop('new_asset_paths', None)


@event.listens_for(Session, 'after_transaction_end')
def _remove_uncommitted_files(db, transaction):
    if transaction.parent is None:
        for path in db.info.pop('new_asset_paths', []):
            Path(path).unlink(missing_ok=True)


def track_new_file(db, path):
    db.info.setdefault('new_asset_paths', []).append(str(path))


def asset_or_422(db, tid, aid):
    asset = db.get(TemplateAsset, aid) if aid else None
    if not asset or asset.deleted_at or asset.template_id != tid:
        raise HTTPException(422, '参考资料或空白模板必须选择本模板资料库中的有效文件')
    return asset


def validate_asset_links(db, tid, values):
    for entry in values.get('reference_docs') or []:
        asset_or_422(db, tid, entry['asset_id'])
    for entry in values.get('files') or []:
        if entry.get('blank_asset_id'):
            asset_or_422(db, tid, entry['blank_asset_id'])


def copy_asset(db, source, user, *, project_id=None, template_id=None):
    from app.routers.files import file_path
    source_path = file_path(source)
    if not source_path.is_file():
        raise HTTPException(409, '模板资料原文件不存在，请重新上传后再试')
    aid = str(uuid4())
    folder = config.UPLOAD_DIR / (project_id if project_id else 'templates/' + template_id)
    folder.mkdir(parents=True, exist_ok=True)
    target_path = folder / aid
    with target_path.open('xb') as target:
        target_path.chmod(0o600)
        track_new_file(db, target_path)
        with source_path.open('rb') as origin:
            copyfileobj(origin, target, 1024 * 1024)
    values = dict(id=aid, filename=source.filename, size=source.size, mime=source.mime,
                  sha256=source.sha256, storage_path=str(target_path.relative_to(config.DATA_DIR)), created_by=user.id)
    row = (File(project_id=project_id, owner_kind='other', **values) if project_id
           else TemplateAsset(template_id=template_id, **values))
    db.add(row)
    db.flush()
    return row


def project_asset(db, tid, aid, project, user, cache):
    if aid not in cache:
        cache[aid] = copy_asset(db, asset_or_422(db, tid, aid), user, project_id=project.id).id
    return cache[aid]
