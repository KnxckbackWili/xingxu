from datetime import timedelta
from fastapi import APIRouter,Depends
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.db import get_db
from app.deps import require_admin,permission
from app.models import Project,now
router=APIRouter(prefix='/api/trash',tags=['回收站'])
@router.get('/projects')
@permission('admin')
def deleted_projects(actor=Depends(require_admin),db:Session=Depends(get_db)):
    rows=db.scalars(select(Project).where(Project.deleted_at.is_not(None),Project.deleted_at>=now()-timedelta(days=30)).order_by(Project.deleted_at.desc()))
    return {'items':[{c.name:getattr(p,c.name) for c in p.__table__.columns} for p in rows]}
