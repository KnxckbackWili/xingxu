from datetime import timedelta
from fastapi import APIRouter,Depends
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.db import get_db
from app.deps import get_current_user,permission
from app.models import Project,now
from app.records import serialize
router=APIRouter(prefix='/api/trash',tags=['回收站'])
@router.get('/projects')
@permission('authenticated')
def deleted_projects(actor=Depends(get_current_user),db:Session=Depends(get_db)):
    rows=db.scalars(select(Project).where(Project.deleted_at.is_not(None),Project.deleted_at>=now()-timedelta(days=30)).order_by(Project.deleted_at.desc()))
    return {'items':[serialize(project) for project in rows]}
