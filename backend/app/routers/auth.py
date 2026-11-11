"""Password-only authentication; no second-factor paths or state."""
from datetime import timedelta
import bcrypt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from app import config
from app.db import get_db
from app.models import User,LoginFailure,now
from app.deps import create_token,decode_token,get_current_user,permission,recheck_user
from app.services.cookies import set_auth_cookies,clear_auth_cookies
router=APIRouter(prefix='/api/auth',tags=['登录'])
class Login(BaseModel):
    username:str=Field(min_length=1,max_length=100)
    password:str=Field(min_length=1,max_length=200)
class Password(BaseModel):
    old_password:str
    new_password:str

def hash_password(value):
    validate_password(value)
    return bcrypt.hashpw(value.encode(),bcrypt.gensalt()).decode()
def validate_password(value):
    if len(value)<8 or len(value.encode())>72: raise HTTPException(422,'密码须为8位以上，且不超过72字节')
def verify_password(value,hashed):
    try: return bcrypt.checkpw(value.encode(),hashed.encode())
    except (ValueError,TypeError): return False
def public_user(user):
    return {k:getattr(user,k) for k in ('id','username','display_name','role','is_active')}

@router.post('/login')
@permission('public')
def login(body:Login,response:Response,db:Session=Depends(get_db)):
    key=body.username.strip().lower()
    at=now()
    # Atomic upsert serializes concurrent failed attempts across workers.
    dialect=db.get_bind().dialect.name
    if dialect=='postgresql':
        from sqlalchemy.dialects.postgresql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    db.execute(insert(LoginFailure).values(key=key,count=0,window_start=at).on_conflict_do_nothing(index_elements=['key']))
    failure=db.execute(select(LoginFailure).where(LoginFailure.key==key).with_for_update()).scalar_one()
    if failure.window_start<at-timedelta(minutes=15): failure.count=0;failure.window_start=at
    if failure.count>=5:
        db.commit();raise HTTPException(429,'尝试次数过多，请15分钟后重试')
    user=db.execute(select(User).where(User.username==body.username.strip(),User.deleted_at.is_(None))).scalar_one_or_none()
    if not user or not user.is_active or not verify_password(body.password,user.password_hash):
        failure.count+=1;db.commit();raise HTTPException(401,'用户名或密码不正确')
    failure.count=0
    db.commit()
    set_auth_cookies(response,create_token(user),create_token(user,True))
    return {'user':public_user(user)}
@router.get('/me')
@permission('authenticated')
def me(user=Depends(get_current_user)): return public_user(user)
@router.post('/refresh')
@permission('public')
def refresh(request:Request,response:Response,db:Session=Depends(get_db)):
    token=request.cookies.get(config.COOKIE_REFRESH_NAME)
    if not token: raise HTTPException(401,'登录已过期')
    user=decode_token(token,db,'refresh')
    set_auth_cookies(response,create_token(user),create_token(user,True))
    return {'user':public_user(user)}
@router.post('/logout')
@permission('authenticated')
def logout(response:Response,user=Depends(get_current_user)):
    clear_auth_cookies(response)
    return {'ok':True}
@router.put('/password')
@permission('authenticated')
def password(body:Password,response:Response,user=Depends(get_current_user),db:Session=Depends(get_db)):
    recheck_user(db,user)
    if not verify_password(body.old_password,user.password_hash): raise HTTPException(400,'原密码不正确')
    user.password_hash=hash_password(body.new_password);user.token_version+=1
    db.commit();clear_auth_cookies(response)
    return {'ok':True,'message':'密码已修改，请重新登录'}
