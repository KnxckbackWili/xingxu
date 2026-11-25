import io,os,sys,json,sqlite3,subprocess
from datetime import timedelta
from pathlib import Path
from fastapi.testclient import TestClient
from sqlalchemy import inspect,select
from app.models import User,Project,Item,File,Template,TemplateRow,VehicleType,now
from app.db import engine,Base,SessionLocal
from app.main import app
from app.deps import validate_route_permissions

def test_password_login_cookie_only(client):
    assert client.get('/api/auth/me').json()['role']=='admin'
    with TestClient(app) as c:
        r=c.post('/api/auth/login',json={'username':'admin','password':'TestAdmin123!'})
        assert r.status_code==200
        assert set(r.json())=={'user'}
        assert 'HttpOnly' in r.headers.get_list('set-cookie')[0]
        assert not any('mfa' in path or '2fa' in path for path in app.openapi()['paths'])

def test_login_rate_limited():
    with TestClient(app) as c:
        for _ in range(5):assert c.post('/api/auth/login',json={'username':'admin','password':'wrong'}).status_code==401
        assert c.post('/api/auth/login',json={'username':'admin','password':'TestAdmin123!'}).status_code==429

def test_cookie_writes_require_csrf(client):
    del client.headers['X-CSRF-Token']
    assert client.post('/api/projects',json={'name':'blocked'}).status_code==403

def test_cross_origin_login_rejected():
    with TestClient(app) as c:
        assert c.post('/api/auth/login',json={'username':'admin','password':'TestAdmin123!'},headers={'origin':'https://other.example'}).status_code==403

def test_employee_cannot_enter_settings(employee_client):
    for path in ('users','system/backups','system/updates'):
        assert employee_client.get('/api/'+path).status_code==403
    assert employee_client.get('/api/trash/projects').status_code==200

def test_disable_revokes_existing_session(client,employee_client,employee):
    assert client.patch('/api/users/'+employee.id,json={'is_active':False}).status_code==200
    assert employee_client.get('/api/auth/me').status_code==401

def test_password_reset_revokes_existing_session(client,employee_client,employee):
    assert client.post('/api/users/'+employee.id+'/reset-password',json={'password':'Changed123!'}).status_code==200
    assert employee_client.get('/api/auth/me').status_code==401

def test_change_own_password(client):
    assert client.put('/api/auth/password',json={'old_password':'wrong','new_password':'NewPassword123!'}).status_code==400
    assert client.put('/api/auth/password',json={'old_password':'TestAdmin123!','new_password':'NewPassword123!'}).status_code==200
    assert client.get('/api/auth/me').status_code==401

def test_create_and_edit_user(client):
    r=client.post('/api/users',json={'username':'newuser','display_name':'小王','password':'NewUser123!'})
    assert r.status_code==201,r.text
    uid=r.json()['id']
    assert client.patch('/api/users/'+uid,json={'display_name':'王工','role':'admin'}).json()['display_name']=='王工'
    assert client.post('/api/users',json={'username':'newuser','display_name':'重复','password':'NewUser123!'}).status_code==409

def test_no_self_demotion(client,admin):
    assert client.patch('/api/users/'+admin.id,json={'is_active':False}).status_code==400
    assert client.patch('/api/users/'+admin.id,json={'role':'employee'}).status_code==400

def test_permissions_scan_detects_nested_missing_declaration():
    from fastapi import FastAPI,APIRouter
    validate_route_permissions(app)
    bad=FastAPI();outer=APIRouter();inner=APIRouter(prefix='/api')
    @inner.post('/unprotected')
    def missing():return {}
    outer.include_router(inner);bad.include_router(outer)
    import pytest
    with pytest.raises(RuntimeError,match='unprotected'):validate_route_permissions(bad)

def test_model_matches_baseline():
    assert len(Base.metadata.tables)==21
    assert set(inspect(engine).get_table_names())==set(Base.metadata.tables)|{'alembic_version'}
    from alembic.migration import MigrationContext
    from alembic.autogenerate import compare_metadata
    with engine.connect() as conn:
        assert compare_metadata(MigrationContext.configure(conn),Base.metadata)==[]

def test_existing_v4_status_column_is_added_once_without_replacing_project(client):
    from app.db import init_db
    project = client.post('/api/projects', json={'name': '已有项目', 'vehicle_count': 2}).json()
    path = '/api/projects/' + project['id']
    before = client.get(path).json()
    # Model the previous v4 schema in the dedicated test database.
    with engine.begin() as connection:
        connection.exec_driver_sql('ALTER TABLE projects DROP COLUMN status_label')
    init_db()
    after = client.get(path).json()
    assert after == before and after['project']['status_label'] == ''
    assert client.patch(path, json={'status_label': {'from': '', 'to': '现场联调'}}).status_code == 200
    init_db()
    assert client.get(path).json()['project']['status_label'] == '现场联调'

def test_existing_v4_adds_nullable_amount_without_losing_project_data(client):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from app.db import init_db
    created = client.post('/api/projects', json={'name': '旧项目', 'vehicle_count': 2,
                                                'status_label': '验收盖章', 'note': '原有备注'})
    path = '/api/projects/' + created.json()['id']
    before = client.get(path).json()
    with engine.begin() as connection:
        connection.exec_driver_sql('ALTER TABLE projects DROP COLUMN amount_fen')
    start = Barrier(2)

    def start_worker():
        start.wait()
        init_db()

    with ThreadPoolExecutor(max_workers=2) as pool:
        workers = [pool.submit(start_worker) for _ in range(2)]
        for worker in workers:
            worker.result()
    assert client.get(path).json() == before
    assert before['project']['amount_fen'] is None
    assert client.patch(path, json={'amount_fen': {'from': None, 'to': 5_100_000_001}}).status_code == 200
    init_db()
    assert client.get(path).json()['project']['amount_fen'] == 5_100_000_001


def test_existing_v4_adds_personnel_without_overwriting_amount_or_assignments(client):
    from app.db import init_db
    response = client.post('/api/projects', json={'name': '旧项目', 'status_label': '调试',
                                                 'amount_fen': 45_000, 'vehicle_count': 1})
    path = '/api/projects/' + response.json()['id']
    before = client.get(path).json()
    with engine.begin() as connection:
        connection.exec_driver_sql('ALTER TABLE projects DROP COLUMN personnel')
    init_db()
    after = client.get(path).json()
    assert after == before and after['project']['personnel'] == []
    assert client.patch(path, json={'personnel': {'from': [], 'to': ['谭京鸿']}}).status_code == 200
    init_db()
    assert client.get(path).json()['project']['personnel'] == ['谭京鸿']


def test_existing_v4_adds_expected_acceptance_date_without_changing_projects(client):
    from app.db import init_db
    res = client.post('/api/projects', json={'name': '历史项目', 'personnel': ['陆晨'], 'amount_fen': 12345})
    path = '/api/projects/' + res.json()['id']
    before = client.get(path).json()
    with engine.begin() as conn:
        conn.exec_driver_sql('ALTER TABLE projects DROP COLUMN expected_acceptance_date')
    init_db()
    assert client.get(path).json() == before
    assert before['project']['expected_acceptance_date'] is None
    change = {'expected_acceptance_date': {'from': None, 'to': '2027-06-01'}}
    assert client.patch(path, json=change).status_code == 200
    init_db()
    assert client.get(path).json()['project']['expected_acceptance_date'] == '2027-06-01'


def test_existing_v4_adds_visa_records_without_changing_projects(client):
    from app.db import init_db
    created = client.post('/api/projects', json={'name': '历史项目', 'personnel': ['陆晨'], 'vehicle_count': 1})
    path = '/api/projects/' + created.json()['id']
    original = client.get(path).json()
    with engine.begin() as conn:
        conn.exec_driver_sql('ALTER TABLE projects DROP COLUMN visa_records')
    init_db()
    assert client.get(path).json() == original
    assert original['project']['visa_records'] == []
    entries = [{'person': '陆晨', 'destination': '越南', 'status': '办理中', 'valid_until': None}]
    assert client.patch(path, json={'visa_records': {'from': [], 'to': entries}}).status_code == 200
    init_db()
    assert client.get(path).json()['project']['visa_records'] == entries


def test_existing_v4_adds_issue_responsibility_without_changing_issues(client):
    from uuid import uuid4
    from app.db import init_db
    pid = client.post('/api/projects', json={'name': '旧问题项目'}).json()['id']
    path = '/api/projects/' + pid
    rid = client.post(path + '/issues', json={'id': str(uuid4()), 'description': '历史记录'}).json()['id']
    original = client.get(path).json()
    with engine.begin() as conn:
        conn.exec_driver_sql('ALTER TABLE issues DROP COLUMN responsible_party')
    init_db()
    assert client.get(path).json() == original
    assert original['issues'][0]['responsible_party'] == ''
    change = {'responsible_party': {'from': '', 'to': '客户'}}
    assert client.patch(path + '/issues/' + rid, json=change).status_code == 200
    init_db()
    assert client.get(path).json()['issues'][0]['responsible_party'] == '客户'


def test_previous_v4_issue_responsibilities_accept_longer_names(client):
    from uuid import uuid4
    from app.db import init_db
    pid = client.post('/api/projects', json={'name': '历史责任方'}).json()['id']
    path = '/api/projects/' + pid
    issue = client.post(path + '/issues', json={'id': str(uuid4()), 'description': '设备检修', 'responsible_party': '我方'}).json()
    before = client.get(path).json()
    with engine.begin() as conn:
        conn.exec_driver_sql('ALTER TABLE issues DROP COLUMN responsible_party')
        conn.exec_driver_sql("ALTER TABLE issues ADD COLUMN responsible_party VARCHAR(4) NOT NULL DEFAULT ''")
        conn.exec_driver_sql("UPDATE issues SET responsible_party='我方'")
    init_db()
    assert client.get(path).json() == before
    party_type = next(col['type'] for col in inspect(engine).get_columns('issues') if col['name'] == 'responsible_party')
    assert party_type.length == 100
    name = '现场电气施工组'
    change = {'responsible_party': {'from': '我方', 'to': name}}
    assert client.patch(path + '/issues/' + issue['id'], json=change).status_code == 200
    init_db()
    assert client.get(path).json()['issues'][0]['responsible_party'] == name


def test_cleanup_keeps_recent_and_purges_expired(db,admin,tmp_path):
    from app import config
    from app.services.cleanup import cleanup
    at=now();old=at-timedelta(days=31)
    p=Project(name='旧项目',created_by=admin.id,deleted_at=old);q=Project(name='最近删除',deleted_at=at-timedelta(days=2));db.add_all([p,q]);db.flush()
    path=config.UPLOAD_DIR/p.id/'file';path.parent.mkdir(parents=True);path.write_bytes(b'test')
    db.add(File(project_id=p.id,filename='file.txt',size=4,storage_path=str(path.relative_to(config.DATA_DIR))))
    template=Template(name='旧模板',deleted_at=old);db.add(template);db.flush();db.add(TemplateRow(template_id=template.id,kind='work',name='子项'))
    db.add(VehicleType(name='旧车型',deleted_at=old));db.commit();pid=p.id;qid=q.id
    cleanup(db,at)
    db.expire_all()
    assert db.get(Project,pid) is None and db.get(Project,qid) is not None
    assert not path.exists() and db.scalar(select(TemplateRow.id)) is not None
    assert db.query(Template).filter_by(name='旧模板').first() is None

def test_encrypted_backup_and_staged_restore(client, tmp_path):
    from app import config
    from app.services.restore_bootstrap import apply_pending_restore
    entries = [{'person': '陆晨', 'destination': '越南', 'status': '已出签', 'valid_until': '2028-02-29'}]
    project = client.post('/api/projects', json={'name': '签证备份项目', 'visa_records': entries})
    assert project.status_code == 201
    r=client.put('/api/system/backup-encryption',json={'passphrase':'TestingBackupPassword123!'})
    assert r.status_code==200,r.text
    r=client.post('/api/system/backups',json={'label':'test'})
    assert r.status_code==200,r.text
    filename=r.json()['filename'];data=client.get('/api/system/backups/'+filename).content
    assert not data.startswith(b'\x1f\x8b')
    assert client.get('/api/system/backups').json()['items'][0]['encrypted']
    if config.DATABASE_URL.startswith('sqlite'):
        r=client.post('/api/system/restore?confirm=RESTORE',files={'file':(filename,data)},data={'passphrase':'TestingBackupPassword123!'})
        assert r.status_code==200,r.text
        pending = config.DATA_DIR / 'restore-pending.tar.gz'
        pending.replace(tmp_path / pending.name)
        assert apply_pending_restore(tmp_path)
        with sqlite3.connect(tmp_path / 'agvpm.db') as restored:
            stored = restored.execute('SELECT visa_records FROM projects WHERE id = ?', (project.json()['id'],)).fetchone()
            assert json.loads(stored[0]) == entries

def test_update_status_preserves_protocol(client):
    r=client.get('/api/system/updates')
    assert r.status_code==200,r.text
    assert r.json()['current']['version']=='4.0.0'

def test_sqlite_old_database_accounts_preserved_without_mfa(tmp_path):
    from app.routers.auth import hash_password
    dbpath=tmp_path/'agvpm.db'
    with sqlite3.connect(dbpath) as db:
        db.execute('CREATE TABLE users (id text, username text, display_name text, password_hash text, role text, is_active boolean, token_version integer)')
        db.execute('INSERT INTO users VALUES (?,?,?,?,?,?,?)',('old-admin','oldadmin','旧管理员',hash_password('OldPassword123!'),'admin',True,4))
        db.execute('CREATE TABLE two_factor_credentials (user_id text)');db.execute('INSERT INTO two_factor_credentials VALUES (?)',('old-admin',))
        db.execute('CREATE TABLE projects (id text)');db.execute("INSERT INTO projects VALUES ('old-project')")
        db.execute('CREATE TABLE alembic_version (version_num text)');db.execute("INSERT INTO alembic_version VALUES ('h0b0000000003')")
    (tmp_path/'uploads').mkdir();(tmp_path/'uploads'/'old.txt').write_text('old content')
    env={**os.environ,'DATA_DIR':str(tmp_path),'DATABASE_URL':'sqlite:///'+str(dbpath)}
    env.pop('INITIAL_ADMIN_PASSWORD',None)
    code="from app.db import init_db,SessionLocal;init_db();from app.models import User,Project;from app.routers.auth import verify_password;from sqlalchemy import inspect;from app.db import engine;db=SessionLocal();u=db.query(User).one();assert u.username=='oldadmin' and u.token_version==5;assert verify_password('OldPassword123!',u.password_hash);assert db.query(Project).count()==0;assert 'two_factor_credentials' not in inspect(engine).get_table_names()"
    r=subprocess.run([sys.executable,'-c',code],env=env,cwd=Path(__file__).resolve().parents[1],capture_output=True,text=True)
    assert r.returncode==0,r.stderr
    old=list(tmp_path.glob('old-*'));assert len(old)==1
    assert (old[0]/'uploads'/'old.txt').read_text()=='old content'
    assert (old[0]/'agvpm.db').exists()

def test_postgres_old_database_accounts_preserved(tmp_path):
    import pytest,uuid
    from sqlalchemy import create_engine,text
    from app import config
    if not config.DATABASE_URL.startswith('postgresql'):pytest.skip('PostgreSQL upgrade rehearsal runs in PG test pass')
    from app.routers.auth import hash_password
    name='xingxu_v4_test_upgrade_'+uuid.uuid4().hex[:12]
    management=create_engine(engine.url.set(database='postgres'),isolation_level='AUTOCOMMIT')
    with management.connect() as conn:conn.exec_driver_sql('CREATE DATABASE '+name)
    old_engine=create_engine(engine.url.set(database=name))
    try:
        with old_engine.begin() as conn:
            conn.exec_driver_sql('CREATE TABLE users (id varchar(36), username text, display_name text,password_hash text,role text,is_active boolean,token_version integer)')
            conn.execute(text('INSERT INTO users VALUES (:id,:username,:display_name,:password_hash,:role,true,3)'),{'id':'old-pg-admin','username':'oldadmin','display_name':'旧管理员','password_hash':hash_password('OldPassword123!'),'role':'admin'})
            conn.exec_driver_sql('CREATE TABLE projects (id text)');conn.exec_driver_sql("INSERT INTO projects VALUES ('old-project')")
            conn.exec_driver_sql('CREATE TABLE two_factor_credentials (user_id text)')
            conn.exec_driver_sql('CREATE TABLE alembic_version (version_num text)');conn.exec_driver_sql("INSERT INTO alembic_version VALUES ('h0b0000000003')")
        old_engine.dispose()
        (tmp_path/'uploads').mkdir();(tmp_path/'uploads'/'old.txt').write_text('old-pg-upload')
        env={**os.environ,'DATA_DIR':str(tmp_path),'DATABASE_URL':engine.url.set(database=name).render_as_string(hide_password=False)}
        env.pop('INITIAL_ADMIN_PASSWORD',None)
        code="from app.db import init_db,SessionLocal,engine;init_db();from app.models import User,Project;from app.routers.auth import verify_password;from sqlalchemy import inspect;db=SessionLocal();u=db.query(User).one();assert u.username=='oldadmin' and u.token_version==4;assert verify_password('OldPassword123!',u.password_hash);assert db.query(Project).count()==0;assert any(s.startswith('old_') for s in inspect(engine).get_schema_names());assert 'two_factor_credentials' not in inspect(engine).get_table_names()"
        r=subprocess.run([sys.executable,'-c',code],env=env,cwd=Path(__file__).resolve().parents[1],capture_output=True,text=True)
        assert r.returncode==0,r.stderr
        assert list(tmp_path.glob('old-*/uploads/old.txt'))
    finally:
        old_engine.dispose()
        with management.connect() as conn:conn.exec_driver_sql('DROP DATABASE '+name+' WITH (FORCE)')
        management.dispose()

def test_revocation_between_auth_and_write_is_rejected(db,employee):
    from app.deps import recheck_user
    from fastapi import HTTPException
    import pytest
    employee._session_version=employee.token_version
    with SessionLocal() as other:
        user=other.get(User,employee.id);user.token_version+=1;other.commit()
    with pytest.raises(HTTPException) as err:recheck_user(db,employee)
    assert err.value.status_code==401

def test_backup_rejects_missing_or_changed_file(client,db,admin):
    from app import config
    from app.services import backup_crypto as codec
    from app.services.system_backup import create_backup
    import hashlib,pytest
    codec.set_passphrase(config.DATA_DIR,'TestingBackupPassword123!')
    p=Project(name='原件核验',created_by=admin.id);db.add(p);db.flush()
    path=config.UPLOAD_DIR/p.id/'original';path.parent.mkdir(parents=True);path.write_bytes(b'proof')
    db.add(File(project_id=p.id,filename='evidence.txt',size=5,sha256=hashlib.sha256(b'proof').hexdigest(),storage_path=str(path.relative_to(config.DATA_DIR))))
    db.commit()
    path.write_bytes(b'wrong')
    with pytest.raises(codec.BackupError,match='SHA-256'):create_backup('tampered')
    path.unlink()
    with pytest.raises(codec.BackupError):create_backup('missing')

def test_update_maintenance_blocks_business_writes(client):
    from app import config
    marker=config.DATA_DIR/'update-maintenance.json';marker.write_text('{}')
    try:
        assert client.post('/api/projects',json={'name':'不应写入'}).status_code==503
        assert client.get('/api/system/updates').status_code==200
    finally:marker.unlink()

def test_cleanup_retries_failed_disk_delete(db,admin,monkeypatch):
    from app import config
    from app.services.cleanup import cleanup
    p=Project(name='等待清理');db.add(p);db.flush()
    target=config.UPLOAD_DIR/p.id/'retry';target.parent.mkdir(parents=True);target.write_bytes(b'x')
    db.add(File(project_id=p.id,filename='x',size=1,storage_path=str(target.relative_to(config.DATA_DIR)),deleted_at=now()-timedelta(days=31)));db.commit()
    original=Path.unlink
    def fail(path,*args,**kwargs):
        if path==target.resolve():raise OSError('simulated disk failure')
        return original(path,*args,**kwargs)
    with monkeypatch.context() as m:
        m.setattr(Path,'unlink',fail)
        assert cleanup(db)['pending_files']==1
    assert target.exists()
    assert cleanup(db)['pending_files']==0 and not target.exists()

def test_upload_rejects_declared_oversize_before_reading_body(client,monkeypatch):
    from app import config
    monkeypatch.setattr(config,'MAX_UPLOAD_MB',1)
    r=client.post('/api/projects/placeholder/files',content=b'',headers={'content-length':str(2*1024*1024),'content-type':'multipart/form-data; boundary=test'})
    assert r.status_code==413

def test_upload_rejects_chunked_oversize_before_end_of_stream(monkeypatch):
    import asyncio
    from app import config
    from app.middleware import UploadBodyLimitMiddleware
    from starlette.requests import Request
    from starlette.exceptions import HTTPException
    from starlette.responses import JSONResponse
    monkeypatch.setattr(config,'MAX_UPLOAD_MB',1)
    received=0
    sent=[]
    # Exercise the same Starlette multipart parser, without auth/database work.
    async def parse(scope,receive,send):
        try:
            async with Request(scope,receive).form():pass
            await JSONResponse({'ok':True})(scope,receive,send)
        except HTTPException as exc:
            await JSONResponse({'detail':exc.detail},status_code=exc.status_code)(scope,receive,send)
    middleware=UploadBodyLimitMiddleware(parse)
    prefix=b'--boundary\r\nContent-Disposition: form-data; name="file"; filename="large.txt"\r\nContent-Type: text/plain\r\n\r\n'
    chunks=[prefix]+[b'x'*(128*1024)]*24+[b'\r\n--boundary--\r\n']
    async def receive():
        nonlocal received
        chunk=chunks[received];received+=1
        return {'type':'http.request','body':chunk,'more_body':received<len(chunks)}
    async def send(message):sent.append(message)
    scope={'type':'http','method':'POST','path':'/api/projects/p/files','headers':[(b'content-type',b'multipart/form-data; boundary=boundary')], 'app':app}
    asyncio.run(middleware(scope,receive,send))
    assert sent[0]['status']==413
    assert received < len(chunks) and received<=11


def test_public_windows_downloads_serve_attachments_and_support_resume(monkeypatch):
    from urllib.parse import unquote
    from app import main
    public = Path(__file__).resolve().parents[2] / 'frontend/public'
    monkeypatch.setattr(main, 'web', public)
    with TestClient(app) as visitor:
        for package, filename, magic in [('setup.exe', 'AGV海外项目管理-Windows-x64-安装程序.exe', b'MZ'),
                                         ('portable.zip', 'AGV海外项目管理-Windows-x64.zip', b'PK')]:
            path = '/downloads/windows/' + package
            expected = (public / 'downloads/windows' / package).read_bytes()
            assert expected.startswith(magic)
            result = visitor.get(path)
            assert result.status_code == 200 and result.content == expected
            assert unquote(result.headers['content-disposition']) == "attachment; filename*=utf-8''" + filename
            head = visitor.head(path)
            assert head.status_code == 200 and head.content == b''
            assert int(head.headers['content-length']) == len(expected)
            part = visitor.get(path, headers={'Range': 'bytes=0-1'})
            assert part.status_code == 206 and part.content == magic
        assert visitor.get('/downloads/windows/missing.zip').status_code == 404
