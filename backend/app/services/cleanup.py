"""Daily retention with a durable, retryable filesystem deletion journal."""
from datetime import timedelta
from pathlib import Path
import fcntl,json,os,tempfile
from sqlalchemy import select,delete
from app import config
from app.models import Project,ProjectStep,Vehicle,VehicleMark,VehicleRecord,WorkItem,Issue,Document,Item,ItemMovement,File,TemplateAsset,Template,TemplateRow,VehicleType,SiteVisit,VisitTask,VisitCheck,now

def _store_journal(path,values):
    fd,name=tempfile.mkstemp(prefix='.cleanup-',dir=config.DATA_DIR)
    try:
        with os.fdopen(fd,'w') as stream:
            json.dump(sorted(values),stream);stream.flush();os.fsync(stream.fileno())
        os.replace(name,path)
        directory=os.open(config.DATA_DIR,os.O_RDONLY)
        try:os.fsync(directory)
        finally:os.close(directory)
    finally:
        Path(name).unlink(missing_ok=True)

def cleanup(db,at=None):
    lock=config.DATA_DIR/'cleanup.lock'
    if lock.is_symlink():raise ValueError('清理锁路径不安全')
    fd=os.open(lock,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as stream:
        fcntl.flock(stream,fcntl.LOCK_EX)
        return _cleanup_locked(db,at)

def _cleanup_locked(db,at):
    cutoff=(at or now())-timedelta(days=30)
    journal=config.DATA_DIR/'cleanup-pending.json'
    if journal.is_symlink():raise ValueError('清理日志路径不安全')
    pending=set(json.loads(journal.read_text()) if journal.exists() else [])
    template_ids=list(db.scalars(select(Template.id).where(Template.deleted_at<cutoff)))
    project_ids=list(db.scalars(select(Project.id).where(Project.deleted_at<cutoff)))
    vehicle_ids=list(db.scalars(select(Vehicle.id).where(Vehicle.deleted_at<cutoff)))
    document_ids=list(db.scalars(select(Document.id).where((Document.deleted_at<cutoff)|(Document.vehicle_id.in_(vehicle_ids)))))
    issue_ids=list(db.scalars(select(Issue.id).where(Issue.deleted_at<cutoff)))
    visit_ids=list(db.scalars(select(SiteVisit.id).where(SiteVisit.deleted_at<cutoff)))
    task_ids=list(db.scalars(select(VisitTask.id).where((VisitTask.deleted_at<cutoff)|(VisitTask.visit_id.in_(visit_ids)))))
    check_ids=list(db.scalars(select(VisitCheck.id).where((VisitCheck.deleted_at<cutoff)|(VisitCheck.task_id.in_(task_ids)))))
    doomed=db.scalars(select(File).where((File.deleted_at<cutoff)|(File.project_id.in_(project_ids))|((File.owner_kind=='document')&File.owner_id.in_(document_ids))|((File.owner_kind=='issue')&File.owner_id.in_(issue_ids)))).all()
    doomed += db.scalars(select(TemplateAsset).where((TemplateAsset.deleted_at<cutoff)|(TemplateAsset.template_id.in_(template_ids)))).all()
    doomed += db.scalars(select(File).where(((File.owner_kind=='visit-task')&File.owner_id.in_(task_ids))|((File.owner_kind=='visit-check')&File.owner_id.in_(check_ids)))).all()
    for f in doomed:
        pending.add(f.storage_path);db.delete(f)
    # Persist before commit. After a crash, an entry is only unlinked when its
    # database row is gone; a rolled-back deletion therefore never loses bytes.
    _store_journal(journal,pending)
    db.flush()
    db.execute(delete(Document).where(Document.id.in_(document_ids)))
    for cls in (VisitCheck,VisitTask,SiteVisit,VehicleRecord,VehicleMark,Issue,WorkItem,Document,ItemMovement,Item,Vehicle,ProjectStep,TemplateRow,TemplateAsset,Template,VehicleType,Project):
        db.execute(delete(cls).where(cls.deleted_at<cutoff))
    db.commit()
    remaining=set();removed=0
    for relative in pending:
        path=(config.DATA_DIR/relative).resolve()
        if not path.is_relative_to(config.UPLOAD_DIR.resolve()):continue
        if db.scalar(select(File.id).where(File.storage_path==relative).limit(1)):continue
        if db.scalar(select(TemplateAsset.id).where(TemplateAsset.storage_path==relative).limit(1)):continue
        try:path.unlink(missing_ok=True);removed+=1
        except OSError:remaining.add(relative)
    _store_journal(journal,remaining)
    return {'files':removed,'projects':len(project_ids),'pending_files':len(remaining)}

def run_cleanup():
    from app.db import SessionLocal
    with SessionLocal() as db:return cleanup(db)
