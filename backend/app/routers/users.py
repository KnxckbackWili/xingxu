"""Administrator account management and immediate session revocation."""
from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,Field,ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from app.db import get_db
from app.deps import require_admin,permission,recheck_user
from app.models import User
from app.routers.auth import hash_password,public_user
from app.services.admin_audit import log_change
router=APIRouter(prefix='/api/users',tags=['账号'])
class NewUser(BaseModel):
    model_config=ConfigDict(extra='forbid')
    username:str=Field(min_length=1,max_length=100)
    display_name:str=Field(min_length=1,max_length=100)
    password:str
    role:str='employee'
class EditUser(BaseModel):
    model_config=ConfigDict(extra='forbid')
    display_name:str|None=Field(default=None,min_length=1,max_length=100)
    role:str|None=None
    is_active:bool|None=None
    password:str|None=None
class Reset(BaseModel): password:str
@router.get('')
@permission('admin')
def users(actor=Depends(require_admin),db:Session=Depends(get_db)):
    return {'items':[public_user(u) for u in db.scalars(select(User).where(User.deleted_at.is_(None)).order_by(User.created_at))]}
@router.post('',status_code=201)
@permission('admin')
def create_user(body:NewUser,actor=Depends(require_admin),db:Session=Depends(get_db)):
    recheck_user(db,actor)
    if body.role not in ('admin','employee'):raise HTTPException(422,'角色无效')
    values=body.model_dump();values['username']=values['username'].strip()
    if not values['username']:raise HTTPException(422,'用户名不能为空')
    values['password_hash']=hash_password(values.pop('password'))
    user=User(**values,created_by=actor.id);db.add(user)
    try:
        db.flush();log_change(db,None,'users',user.id,'create',actor.id,user.display_name,new_value=public_user(user));db.commit()
    except IntegrityError: db.rollback();raise HTTPException(409,'用户名已经存在') from None
    return public_user(user)
@router.patch('/{uid}')
@permission('admin')
def edit_user(uid:str,body:EditUser,actor=Depends(require_admin),db:Session=Depends(get_db)):
    recheck_user(db,actor)
    user=db.scalar(select(User).where(User.id==uid,User.deleted_at.is_(None)).with_for_update())
    if not user:raise HTTPException(404,'账号不存在')
    values=body.model_dump(exclude_none=True)
    if values.get('role',user.role) not in ('admin','employee'):raise HTTPException(422,'角色无效')
    if user.id==actor.id and (values.get('is_active') is False or values.get('role','admin')!='admin'):raise HTTPException(400,'不能停用自己或取消自己的管理员权限')
    old=public_user(user)
    if 'password' in values:values['password_hash']=hash_password(values.pop('password'))
    if any(k in values for k in ('is_active','role','password_hash')):user.token_version+=1
    for k,v in values.items():setattr(user,k,v)
    log_change(db,None,'users',user.id,'update',actor.id,user.display_name,old_value=old,new_value=public_user(user));db.commit()
    return public_user(user)
@router.post('/{uid}/reset-password')
@permission('admin')
def reset_password(uid:str,body:Reset,actor=Depends(require_admin),db:Session=Depends(get_db)):
    return edit_user(uid,EditUser(password=body.password),actor,db)
