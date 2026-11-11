import os
from sqlalchemy import select
from app.models import User,Template,TemplateRow,VehicleType
from app.routers.auth import hash_password

def seed_all(db):
    if not db.scalar(select(User.id).where(User.role=='admin',User.is_active.is_(True),User.deleted_at.is_(None))):
        password=os.getenv('INITIAL_ADMIN_PASSWORD','')
        if not password: raise RuntimeError('首次启动请设置 INITIAL_ADMIN_PASSWORD（至少8位）')
        db.add(User(username=os.getenv('INITIAL_ADMIN_USERNAME','admin'),display_name='管理员',role='admin',password_hash=hash_password(password)))
    if not db.scalar(select(Template.id)):
        from app.seed.default_template import seed_default_template
        seed_default_template(db)
    db.flush()
