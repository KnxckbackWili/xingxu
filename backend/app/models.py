"""行序 4.0：项目执行、章节模板与现场物品。业务对象软删除，审计只追加。"""
from datetime import datetime, timezone
from uuid import uuid4
from sqlalchemy import Column, String, Text, Integer, BigInteger, Boolean, Float, DateTime, ForeignKey, UniqueConstraint, Index, JSON
from app.db import Base

def now(): return datetime.now(timezone.utc).replace(tzinfo=None)
def uid(): return str(uuid4())
class Record:
    id = Column(String(36), primary_key=True, default=uid)
    created_at = Column(DateTime, nullable=False, default=now)
    created_by = Column(String(36), nullable=True)
    updated_at = Column(DateTime, nullable=False, default=now, onupdate=now)
    deleted_at = Column(DateTime, nullable=True, index=True)
class User(Record, Base):
    __tablename__ = 'users'
    username = Column(String(100), nullable=False, unique=True)
    display_name = Column(String(100), nullable=False)
    password_hash = Column(String(255), nullable=False)
    role = Column(String(20), nullable=False, default='employee')
    is_active = Column(Boolean, nullable=False, default=True)
    token_version = Column(Integer, nullable=False, default=0)
class LoginFailure(Base):
    __tablename__ = 'login_failures'
    key = Column(String(255), primary_key=True)
    count = Column(Integer, nullable=False, default=0)
    window_start = Column(DateTime, nullable=False, default=now)
class Project(Record, Base):
    __tablename__ = 'projects'
    name = Column(String(200), nullable=False)
    contract_no = Column(String(200), nullable=False, default='')
    customer = Column(String(200), nullable=False, default='')
    note = Column(Text, nullable=False, default='')
    status_label = Column(String(40), nullable=False, default='', server_default='')
    amount_fen = Column(BigInteger, nullable=True)
    expected_acceptance_date = Column(String(10), nullable=True)
    personnel = Column(JSON, nullable=False, default=list, server_default='[]')
    visa_records = Column(JSON, nullable=False, default=list, server_default='[]')
    is_closed = Column(Boolean, nullable=False, default=False)
    rev = Column(Integer, nullable=False, default=1)
    vehicle_document_rules = Column(JSON, nullable=False, default=list)
class ProjectStep(Record, Base):
    __tablename__ = 'project_steps'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    name = Column(String(200), nullable=False)
    chapter = Column(String(500), nullable=False, default='')
    number = Column(String(50), nullable=False, default='')
    note = Column(Text, nullable=False, default='')
    checks = Column(JSON, nullable=False, default=list)
    reference_docs = Column(JSON, nullable=False, default=list)
    sort_order = Column(Integer, nullable=False, default=0)
class Vehicle(Record, Base):
    __tablename__ = 'vehicles'
    __table_args__ = (UniqueConstraint('project_id','vehicle_no'),)
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    vehicle_no = Column(String(200), nullable=False)
    fleet_no = Column(String(200), nullable=False, default='')
    model = Column(String(200), nullable=False, default='')
    config_no = Column(String(200), nullable=False, default='')
    commissioning_note = Column(Text, nullable=False, default='')
    note = Column(Text, nullable=False, default='')
    sort_order = Column(Integer, nullable=False, default=0)
class VehicleMark(Record, Base):
    __tablename__ = 'vehicle_marks'
    __table_args__ = (UniqueConstraint('vehicle_id','step_id'),)
    vehicle_id = Column(String(36), ForeignKey('vehicles.id', ondelete='CASCADE'), nullable=False, index=True)
    step_id = Column(String(36), ForeignKey('project_steps.id', ondelete='CASCADE'), nullable=False, index=True)
    done_by = Column(String(36), nullable=True)
    done_at = Column(DateTime, nullable=False, default=now)
class VehicleRecord(Record, Base):
    __tablename__ = 'vehicle_records'
    vehicle_id = Column(String(36), ForeignKey('vehicles.id', ondelete='CASCADE'), nullable=False, index=True)
    category = Column(String(50), nullable=False, default='其他')
    content = Column(Text, nullable=False, default='')
    recorded_by_name = Column(String(100), nullable=False, default='')
    recorded_on = Column(String(50), nullable=False, default='')
class WorkItem(Record, Base):
    __tablename__ = 'work_items'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    stage = Column(String(200), nullable=False, default='准备工作')
    chapter = Column(String(500), nullable=False, default='')
    number = Column(String(50), nullable=False, default='')
    checks = Column(JSON, nullable=False, default=list)
    reference_docs = Column(JSON, nullable=False, default=list)
    name = Column(String(500), nullable=False)
    note = Column(Text, nullable=False, default='')
    done = Column(Boolean, nullable=False, default=False)
    done_by = Column(String(36), nullable=True)
    done_at = Column(DateTime, nullable=True)
    sort_order = Column(Integer, nullable=False, default=0)
class Issue(Record, Base):
    __tablename__ = 'issues'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    vehicle_id = Column(String(36), ForeignKey('vehicles.id', ondelete='SET NULL'), nullable=True, index=True)
    description = Column(Text, nullable=False)
    responsible_party = Column(String(100), nullable=False, default='', server_default='')
    resolution = Column(Text, nullable=False, default='')
    is_closed = Column(Boolean, nullable=False, default=False)
    closed_by = Column(String(36), nullable=True)
    closed_at = Column(DateTime, nullable=True)
class Document(Record, Base):
    __tablename__ = 'documents'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    name = Column(String(500), nullable=False)
    chapter = Column(String(500), nullable=False, default='')
    number = Column(String(50), nullable=False, default='')
    code = Column(String(100), nullable=False, default='')
    template_no = Column(String(100), nullable=False, default='')
    blank_file_id = Column(String(36), ForeignKey('files.id', ondelete='SET NULL'), nullable=True)
    rule_key = Column(String(100), nullable=False, default='')
    required = Column(Boolean, nullable=False, default=True)
    scope = Column(String(20), nullable=False, default='project')
    vehicle_id = Column(String(36), ForeignKey('vehicles.id', ondelete='SET NULL'), nullable=True, index=True)
    work_id = Column(String(36), ForeignKey('work_items.id', ondelete='SET NULL'), nullable=True, index=True)
    step_id = Column(String(36), ForeignKey('project_steps.id', ondelete='SET NULL'), nullable=True, index=True)
    note = Column(Text, nullable=False, default='')
    sort_order = Column(Integer, nullable=False, default=0)
class Item(Record, Base):
    __tablename__ = 'items'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    work_id = Column(String(36), ForeignKey('work_items.id', ondelete='SET NULL'), nullable=True, index=True)
    step_id = Column(String(36), ForeignKey('project_steps.id', ondelete='SET NULL'), nullable=True, index=True)
    name = Column(String(500), nullable=False)
    chapter = Column(String(500), nullable=False, default='')
    number = Column(String(50), nullable=False, default='')
    spec = Column(String(500), nullable=False, default='')
    quantity = Column(Float, nullable=False, default=1)
    stock_quantity = Column(Float, nullable=False, default=0)
    borrowed_quantity = Column(Float, nullable=False, default=0)
    item_code = Column(String(200), nullable=False, default='')
    category = Column(String(50), nullable=False, default='other')
    ownership = Column(String(50), nullable=False, default='company')
    serial_no = Column(String(200), nullable=False, default='')
    location = Column(String(200), nullable=False, default='')
    custodian = Column(String(200), nullable=False, default='')
    unit = Column(String(50), nullable=False, default='件')
    arrived = Column(Boolean, nullable=False, default=False)
    arrived_by = Column(String(36), nullable=True)
    arrived_at = Column(DateTime, nullable=True)
    note = Column(Text, nullable=False, default='')
    sort_order = Column(Integer, nullable=False, default=0)
class ItemMovement(Record, Base):
    """Append-only site stock ledger; returns reference a specific loan."""
    __tablename__ = 'item_movements'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    item_id = Column(String(36), ForeignKey('items.id', ondelete='CASCADE'), nullable=False, index=True)
    movement_type = Column(String(30), nullable=False)
    quantity = Column(Float, nullable=False)
    balance_after = Column(Float, nullable=False)
    borrowed_after = Column(Float, nullable=False)
    loan_id = Column(String(36), ForeignKey('item_movements.id', ondelete='CASCADE'), nullable=True, index=True)
    from_location = Column(String(200), nullable=False, default='')
    to_location = Column(String(200), nullable=False, default='')
    handler = Column(String(200), nullable=False, default='')
    occurred_on = Column(String(50), nullable=False)
    note = Column(Text, nullable=False, default='')
class File(Record, Base):
    __tablename__ = 'files'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    owner_kind = Column(String(20), nullable=False, default='other')
    owner_id = Column(String(36), nullable=True, index=True)
    filename = Column(String(500), nullable=False)
    size = Column(Integer, nullable=False)
    mime = Column(String(200), nullable=False, default='application/octet-stream')
    sha256 = Column(String(64), nullable=False, default='')
    storage_path = Column(Text, nullable=False)
class Template(Record, Base):
    __tablename__ = 'templates'
    name = Column(String(200), nullable=False)
    note = Column(Text, nullable=False, default='')
    rev = Column(Integer, nullable=False, default=1)
class TemplateRow(Record, Base):
    __tablename__ = 'template_rows'
    template_id = Column(String(36), ForeignKey('templates.id', ondelete='CASCADE'), nullable=False, index=True)
    parent_id = Column(String(36), ForeignKey('template_rows.id', ondelete='CASCADE'), nullable=True, index=True)
    kind = Column(String(20), nullable=False)
    stage = Column(String(200), nullable=False, default='')
    name = Column(String(500), nullable=False)
    note = Column(Text, nullable=False, default='')
    optional = Column(Boolean, nullable=False, default=False)
    per_vehicle = Column(Boolean, nullable=False, default=False)
    checks = Column(JSON, nullable=False, default=list)
    files = Column(JSON, nullable=False, default=list)
    reference_docs = Column(JSON, nullable=False, default=list)
    purchases = Column(JSON, nullable=False, default=list)
    spec = Column(String(500), nullable=False, default='')
    quantity = Column(Float, nullable=False, default=1)
    unit = Column(String(50), nullable=False, default='件')
    sort_order = Column(Integer, nullable=False, default=0)
class TemplateAsset(Record, Base):
    __tablename__ = 'template_assets'
    template_id = Column(String(36), ForeignKey('templates.id', ondelete='CASCADE'), nullable=False, index=True)
    filename = Column(String(500), nullable=False)
    size = Column(Integer, nullable=False)
    mime = Column(String(200), nullable=False, default='application/octet-stream')
    sha256 = Column(String(64), nullable=False, default='')
    storage_path = Column(Text, nullable=False)
class VehicleType(Record, Base):
    __tablename__ = 'vehicle_types'
    name = Column(String(200), nullable=False, unique=True)
    note = Column(Text, nullable=False, default='')
    is_enabled = Column(Boolean, nullable=False, default=True)
    sort_order = Column(Integer, nullable=False, default=0)
class SiteVisit(Record, Base):
    __tablename__ = 'site_visits'
    __table_args__ = (UniqueConstraint('project_id', 'sequence'),)
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    sequence = Column(Integer, nullable=False)
    entered_on = Column(String(10), nullable=False)
    entry_note = Column(Text, nullable=False, default='')
    departure_on = Column(String(10), nullable=False, default='')
    departure_reason = Column(Text, nullable=False, default='')
    status = Column(String(30), nullable=False, default='on_site')
    vehicles = Column(JSON, nullable=False, default=list)

class VisitTask(Record, Base):
    __tablename__ = 'visit_tasks'
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    visit_id = Column(String(36), ForeignKey('site_visits.id', ondelete='CASCADE'), nullable=False, index=True)
    phase = Column(String(20), nullable=False)
    kind = Column(String(20), nullable=False)
    name = Column(String(200), nullable=False)
    vehicle_id = Column(String(36), ForeignKey('vehicles.id', ondelete='SET NULL'), nullable=True, index=True)
    vehicle_no = Column(String(200), nullable=False, default='')
    required = Column(Boolean, nullable=False, default=True)
    done = Column(Boolean, nullable=False, default=False)
    done_by = Column(String(36), nullable=True)
    done_at = Column(DateTime, nullable=True)
    note = Column(Text, nullable=False, default='')
    sort_order = Column(Integer, nullable=False, default=0)

class VisitCheck(Record, Base):
    __tablename__ = 'visit_checks'
    __table_args__ = (UniqueConstraint('task_id', 'check_key'),)
    project_id = Column(String(36), ForeignKey('projects.id', ondelete='CASCADE'), nullable=False, index=True)
    task_id = Column(String(36), ForeignKey('visit_tasks.id', ondelete='CASCADE'), nullable=False, index=True)
    check_key = Column(String(50), nullable=False)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=False, default='')
    required = Column(Boolean, nullable=False, default=True)
    safety = Column(Boolean, nullable=False, default=False)
    result = Column(String(20), nullable=False, default='pending')
    note = Column(Text, nullable=False, default='')
    checked_by = Column(String(36), nullable=True)
    checked_at = Column(DateTime, nullable=True)
    sort_order = Column(Integer, nullable=False, default=0)

class ChangeLog(Base):
    __tablename__ = 'change_logs'
    __table_args__ = (Index('ix_change_logs_project_seq','project_id','seq'),)
    seq = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(String(36), nullable=True)
    user_id = Column(String(36), nullable=True, index=True)
    user_name = Column(String(100), nullable=False, default='')
    kind = Column(String(50), nullable=False)
    row_id = Column(String(100), nullable=False)
    row_label = Column(String(500), nullable=False, default='')
    action = Column(String(30), nullable=False)
    field = Column(String(100), nullable=True)
    old_value = Column(JSON, nullable=True)
    new_value = Column(JSON, nullable=True)
    created_at = Column(DateTime, nullable=False, default=now)
