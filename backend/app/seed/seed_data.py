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
        t=Template(name='AGV 标准实施模板',note='适用于常规 AGV 项目，可按现场实际调整')
        db.add(t);db.flush()
        for i,name in enumerate(['到货','安装','调试','交付']):db.add(TemplateRow(template_id=t.id,kind='step',name=name,sort_order=i))
        for i,(stage,name) in enumerate([('实施准备','确认现场条件'),('实施准备','核对项目资料'),('现场实施','部署调度系统'),('现场实施','联调测试'),('交付','操作培训')]):db.add(TemplateRow(template_id=t.id,kind='work',stage=stage,name=name,sort_order=i))
        for i,name in enumerate(['项目方案','调试记录','验收单']):db.add(TemplateRow(template_id=t.id,kind='document',name=name,sort_order=i))
        for i,name in enumerate(['充电设备','网络设备']):db.add(TemplateRow(template_id=t.id,kind='item',name=name,sort_order=i))
    db.flush()
