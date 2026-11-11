"""Isolated v4 tests. PostgreSQL is opt-in via a dedicated TEST_DATABASE_URL."""
import os,sys,tempfile
from pathlib import Path
from urllib.parse import urlparse
import pytest
TEST_DIR=tempfile.mkdtemp(prefix='xingxu-v4-test-')
os.environ['DATA_DIR']=TEST_DIR
os.environ['INITIAL_ADMIN_PASSWORD']='TestAdmin123!'
os.environ['SCHEDULER_ENABLED']='0'
os.environ['PUBLIC_MODE']='0'
os.environ['COOKIE_SECURE']='0'
os.environ['TRUSTED_HOSTS']='*'
os.environ['FORCE_HTTPS']='0'
os.environ['SECRET_KEY']='v4-tests-only-secret-key-not-for-real-deployment'
url=os.environ.get('TEST_DATABASE_URL','')
if url:
    if not urlparse(url).path.lstrip('/').startswith('xingxu_v4_test'):raise RuntimeError('TEST_DATABASE_URL must point to a dedicated xingxu_v4_test* database')
    os.environ['DATABASE_URL']=url
else:os.environ['DATABASE_URL']='sqlite:///'+TEST_DIR+'/agvpm.db'
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from app.db import engine,Base,SessionLocal,init_db
from app.models import User
from app.routers.auth import hash_password
from fastapi.testclient import TestClient

@pytest.fixture(scope='session')
def baseline():
    # Only the explicitly validated test database is cleared.
    Base.metadata.drop_all(engine)
    with engine.begin() as conn:conn.exec_driver_sql('DROP TABLE IF EXISTS alembic_version')
    init_db()
    with SessionLocal() as db:
        db.add(User(username='employee',display_name='测试员工',role='employee',password_hash=hash_password('TestEmployee123!')));db.commit()
    with engine.connect() as conn:
        snapshot={t.name:[dict(x) for x in conn.execute(t.select()).mappings()] for t in Base.metadata.sorted_tables}
    return snapshot
@pytest.fixture(autouse=True)
def reset_database(baseline):
    with engine.begin() as conn:
        for table in reversed(Base.metadata.sorted_tables):conn.execute(table.delete())
        for table in Base.metadata.sorted_tables:
            if baseline[table.name]:conn.execute(table.insert(),baseline[table.name])
    yield
@pytest.fixture
def db():
    with SessionLocal() as session:yield session
@pytest.fixture
def admin(db):return db.query(User).filter_by(username='admin').one()
@pytest.fixture
def employee(db):return db.query(User).filter_by(username='employee').one()

def logged_in(username,password):
    from app.main import app
    client=TestClient(app)
    response=client.post('/api/auth/login',json={'username':username,'password':password})
    assert response.status_code==200,response.text
    client.headers['X-CSRF-Token']=client.cookies.get('agvpm_csrf')
    return client
@pytest.fixture
def client():
    with logged_in('admin','TestAdmin123!') as c:yield c
@pytest.fixture
def employee_client():
    with logged_in('employee','TestEmployee123!') as c:yield c
