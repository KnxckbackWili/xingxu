"""Two roles, revocable sessions and explicit route permissions."""
from datetime import timedelta
from functools import wraps
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session
from app import config
from app.db import get_db
from app.models import User, now

def permission(level):
    if level not in ('public','authenticated','admin'): raise ValueError(level)
    def decorator(fn):
        fn.permission = level
        return fn
    return decorator

def validate_route_permissions(app):
    from fastapi.routing import APIRoute
    def routes(container):
        for route in container.routes:
            nested=getattr(route,'original_router',None)
            if nested is not None:yield from routes(nested)
            else:yield route
    for route in routes(app):
        if isinstance(route, APIRoute) and route.path.startswith('/api') and route.methods & {'POST','PUT','PATCH','DELETE'}:
            if getattr(route.endpoint,'permission',None) not in ('public','authenticated','admin'):
                raise RuntimeError(f'接口缺少权限声明: {route.path}')

def create_token(user, refresh=False, **_):
    expire = now() + (timedelta(days=config.REFRESH_TOKEN_EXPIRE_DAYS) if refresh else timedelta(minutes=config.ACCESS_TOKEN_EXPIRE_MINUTES))
    return jwt.encode({'sub':user.id,'tv':user.token_version,'type':'refresh' if refresh else 'access','exp':expire}, config.AUTH_SIGNING_KEY, algorithm=config.ALGORITHM)

def decode_token(token, db, token_type='access'):
    try:
        payload=jwt.decode(token,config.AUTH_SIGNING_KEY,algorithms=[config.ALGORITHM])
        if payload.get('type') != token_type: raise ValueError()
        user=db.get(User,payload.get('sub'))
        if not user or not user.is_active or user.deleted_at or user.token_version != payload.get('tv'): raise ValueError()
        user._session_version=payload.get('tv')
        return user
    except (jwt.PyJWTError,ValueError,TypeError):
        raise HTTPException(401,'未登录或登录已过期') from None

def get_current_user(request: Request, db: Session=Depends(get_db)):
    header=request.headers.get('authorization','')
    token=header[7:] if header.lower().startswith('bearer ') else request.cookies.get(config.COOKIE_ACCESS_NAME)
    if not token: raise HTTPException(401,'请先登录')
    user=decode_token(token,db)
    level=getattr(request.scope.get('endpoint'),'permission','authenticated')
    if level=='admin' and user.role!='admin': raise HTTPException(403,'仅管理员可以执行此操作')
    return user

def require_admin(user=Depends(get_current_user)):
    if user.role!='admin': raise HTTPException(403,'仅管理员可以执行此操作')
    return user

require_pm = get_current_user

def recheck_user(db, actor):
    expected=getattr(actor,'_session_version',actor.token_version)
    # SQL SELECT bypasses the ORM identity map. A row lock keeps revocation and
    # business mutation ordered within this transaction on PostgreSQL.
    row=db.execute(select(User.is_active,User.token_version,User.deleted_at).where(User.id==actor.id).with_for_update()).first()
    if not row or not row.is_active or row.deleted_at or row.token_version!=expected:
        raise HTTPException(401,'账号已停用或登录已失效，请重新登录')
    return actor
