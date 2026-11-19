"""Repeated site visits retain inspection evidence and require withdrawal backups."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from threading import Barrier
from uuid import uuid4
import base64
import importlib.util
import sqlite3

from openpyxl import load_workbook

from app.db import engine


PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6WQAAAAASUVORK5CYII=')


def successful(response):
    assert response.status_code in (200, 201), response.text
    return response.json()


def snapshot(client, pid):
    return successful(client.get(f'/api/projects/{pid}'))


def project(client, count=1):
    pid = successful(client.post('/api/projects', json={'name': '多次进退场', 'vehicle_count': count}))['id']
    return pid, snapshot(client, pid)['vehicles']


def visit_body(vehicles, **changes):
    return {'id': str(uuid4()), 'entered_on': '2026-11-01', 'entry_note': '现场进场交接',
            'vehicle_ids': [v['id'] for v in vehicles], **changes}


def create_visit(client, pid, vehicles, **changes):
    body = visit_body(vehicles, **changes)
    successful(client.post(f'/api/projects/{pid}/site-visits', json=body))
    return next(v for v in snapshot(client, pid)['site_visits'] if v['id'] == body['id'])


def tasks(client, pid, vid, phase=None):
    return [t for t in snapshot(client, pid)['visit_tasks'] if t['visit_id'] == vid and (phase is None or t['phase'] == phase)]


def checks(client, pid, tid):
    return [c for c in snapshot(client, pid)['visit_checks'] if c['task_id'] == tid]


def set_check(client, pid, row, result='normal', note=''):
    return client.patch(f'/api/projects/{pid}/visit-checks/{row["id"]}', json={
        'result': {'from': row['result'], 'to': result}, 'note': {'from': row['note'], 'to': note}})


def set_done(client, pid, tid, value=True):
    return client.put(f'/api/projects/{pid}/visit-tasks/{tid}/done', json={'done': value})


def upload(client, pid, kind, owner, photo=False, filename=None):
    return client.post(f'/api/projects/{pid}/files', data={'owner_kind': kind, 'owner_id': owner},
                       files={'file': (filename or ('现场照片.png' if photo else '参数备份.json'),
                                       PNG if photo else b'{"parameter": "saved"}', 'image/png' if photo else 'application/json')})


def prepare(client, pid, vid, day='2026-11-02', reason='现场尚未具备施工条件'):
    return client.post(f'/api/projects/{pid}/site-visits/{vid}/prepare-departure',
                       json={'departure_on': day, 'reason': reason})


def close_visit(client, pid, vid):
    return client.post(f'/api/projects/{pid}/site-visits/{vid}/complete-departure', json={})


def complete_task(client, pid, task):
    if task['done']:
        return
    if task['kind'] == 'inspection':
        for check in checks(client, pid, task['id']):
            successful(set_check(client, pid, check))
    if task['kind'] == 'backup':
        successful(upload(client, pid, 'visit-task', task['id']))
    successful(set_done(client, pid, task['id']))


def complete_departure(client, pid, vid):
    for task in tasks(client, pid, vid, 'departure'):
        complete_task(client, pid, task)
    successful(close_visit(client, pid, vid))


def test_three_visits_have_independent_results_and_backup_files(client):
    pid, vehicles = project(client)
    def latest():
        return next(p for p in successful(client.get('/api/overview'))['projects'] if p['id'] == pid)['latest_visit']

    assert latest() is None
    first = create_visit(client, pid, vehicles)
    assert latest() == {'id': first['id'], 'sequence': 1, 'status': 'on_site', 'required_pending': 2}
    assert first['sequence'] == 1 and first['status'] == 'on_site'
    entry = tasks(client, pid, first['id'], 'entry')
    assert len([t for t in entry if t['kind'] == 'inspection']) == 1
    assert len(checks(client, pid, next(t['id'] for t in entry if t['kind'] == 'inspection'))) >= 6
    successful(prepare(client, pid, first['id']))
    assert latest() == {'id': first['id'], 'sequence': 1, 'status': 'preparing_departure', 'required_pending': 5}
    backups = [t for t in tasks(client, pid, first['id'], 'departure') if t['kind'] == 'backup']
    assert len(backups) == 3  # One vehicle plus project dispatch and map files.
    complete_departure(client, pid, first['id'])
    assert latest() == {'id': first['id'], 'sequence': 1, 'status': 'departed', 'required_pending': 0}
    original = snapshot(client, pid)
    old_task_ids = {t['id'] for t in original['visit_tasks']}
    old_checks = original['visit_checks']
    old_files = original['files']
    second = create_visit(client, pid, vehicles, entered_on='2026-11-03', entry_note='再次进场')
    assert second['sequence'] == 2
    current = snapshot(client, pid)
    assert [c for c in current['visit_checks'] if c['task_id'] in old_task_ids] == old_checks
    assert current['files'] == old_files
    assert all(c['result'] == 'pending' for c in current['visit_checks'] if c['task_id'] not in old_task_ids)
    successful(prepare(client, pid, second['id'], day='2026-11-04'))
    complete_departure(client, pid, second['id'])
    third = create_visit(client, pid, vehicles, entered_on='2026-11-05')
    assert third['sequence'] == 3
    assert latest() == {'id': third['id'], 'sequence': 3, 'status': 'on_site', 'required_pending': 2}
    for file in old_files:
        assert client.get('/api/files/' + file['id']).status_code == 200


def test_visit_and_departure_retries_are_idempotent_but_changed_payload_conflicts(client):
    pid, vehicles = project(client)
    body = visit_body(vehicles)
    path = f'/api/projects/{pid}/site-visits'
    successful(client.post(path, json=body))
    before = snapshot(client, pid)
    successful(client.post(path, json=body))
    assert snapshot(client, pid) == before
    assert client.post(path, json={**body, 'entry_note': '另一项创建请求'}).status_code == 409
    assert client.post(path, json={**body, 'id': str(uuid4())}).status_code == 409
    successful(prepare(client, pid, body['id']))
    before = snapshot(client, pid)
    successful(prepare(client, pid, body['id']))
    assert snapshot(client, pid) == before
    assert prepare(client, pid, body['id'], reason='不同原因').status_code == 409


def test_backups_and_inspection_evidence_are_required_before_departure(client):
    pid, vehicles = project(client)
    visit = create_visit(client, pid, vehicles)
    successful(prepare(client, pid, visit['id']))
    before = snapshot(client, pid)
    assert close_visit(client, pid, visit['id']).status_code in (409, 422)
    assert snapshot(client, pid) == before
    departure = tasks(client, pid, visit['id'], 'departure')
    backup = next(t for t in departure if t['kind'] == 'backup')
    assert set_done(client, pid, backup['id']).status_code in (409, 422)
    file = successful(upload(client, pid, 'visit-task', backup['id']))
    successful(client.delete('/api/files/' + file['id']))
    assert set_done(client, pid, backup['id']).status_code in (409, 422)
    successful(client.post('/api/files/' + file['id'] + '/restore'))
    successful(set_done(client, pid, backup['id']))
    inspection = next(t for t in departure if t['kind'] == 'inspection')
    rows = checks(client, pid, inspection['id'])
    for row in rows[1:]:
        successful(set_check(client, pid, row))
    bad = rows[0]
    successful(set_check(client, pid, bad, 'abnormal', '左侧车体已有碰撞痕迹'))
    assert set_done(client, pid, inspection['id']).status_code in (409, 422)
    successful(upload(client, pid, 'visit-check', bad['id']))
    assert set_done(client, pid, inspection['id']).status_code in (409, 422)  # A JSON file is not a photo.
    successful(upload(client, pid, 'visit-check', bad['id'], photo=True))
    successful(set_done(client, pid, inspection['id']))
    for task in departure:
        if task['id'] not in {backup['id'], inspection['id']}:
            complete_task(client, pid, task)
    successful(close_visit(client, pid, visit['id']))
    assert snapshot(client, pid)['site_visits'][0]['status'] == 'departed'


def test_check_result_and_note_use_atomic_cas_and_preserve_actor(client, employee_client):
    pid, vehicles = project(client)
    visit = create_visit(client, pid, vehicles)
    task = next(t for t in tasks(client, pid, visit['id']) if t['kind'] == 'inspection')
    row = checks(client, pid, task['id'])[0]
    before = snapshot(client, pid)
    successful(set_check(employee_client, pid, row, 'normal', '进场时完好'))
    after = snapshot(client, pid)
    current = next(c for c in after['visit_checks'] if c['id'] == row['id'])
    assert current['checked_by'] and current['checked_at']
    assert current['checked_by_name'] == '测试员工'
    assert after['rev'] == before['rev'] + 1
    response = set_check(client, pid, row, 'abnormal', '旧草稿不能覆盖现场结论')
    assert response.status_code == 409
    assert snapshot(client, pid) == after
    successful(set_check(client, pid, current, current['result'], current['note']))
    unchanged = snapshot(client, pid)
    assert unchanged['rev'] == after['rev']
    assert unchanged['visit_checks'] == after['visit_checks']
    logs = successful(client.get('/api/history', params={'project_id': pid}))
    updates = [log for log in logs if log['row_id'] == row['id'] and log['action'] == 'update']
    assert {log['field'] for log in updates} >= {'result', 'note'}
    assert all(log['user_name'] == '测试员工' for log in updates)


def test_unable_requires_explanation_and_is_not_relabelled_normal(client):
    pid, vehicles = project(client)
    visit = create_visit(client, pid, vehicles)
    task = next(t for t in tasks(client, pid, visit['id']) if t['kind'] == 'inspection')
    rows = checks(client, pid, task['id'])
    for row in rows:
        successful(set_check(client, pid, row, 'normal'))
    row = checks(client, pid, task['id'])[0]
    response = set_check(client, pid, row, 'unable', '')
    if response.status_code in (200, 201):
        assert set_done(client, pid, task['id']).status_code in (409, 422)
        row = checks(client, pid, task['id'])[0]
    else:
        assert response.status_code == 422
    successful(set_check(client, pid, row, 'unable', '现场停电，暂无法通电测试'))
    successful(set_done(client, pid, task['id']))
    assert checks(client, pid, task['id'])[0]['result'] == 'unable'


def test_completed_task_and_closed_visit_reject_all_evidence_writes(client):
    pid, vehicles = project(client)
    visit = create_visit(client, pid, vehicles)
    successful(prepare(client, pid, visit['id']))
    task = next(t for t in tasks(client, pid, visit['id'], 'departure') if t['kind'] == 'backup')
    deleted_file = successful(upload(client, pid, 'visit-task', task['id']))
    successful(client.delete('/api/files/' + deleted_file['id']))
    active_file = successful(upload(client, pid, 'visit-task', task['id']))
    successful(set_done(client, pid, task['id']))
    assert upload(client, pid, 'visit-task', task['id']).status_code == 409
    assert client.delete('/api/files/' + active_file['id']).status_code == 409
    assert client.post('/api/files/' + deleted_file['id'] + '/restore').status_code == 409
    successful(set_done(client, pid, task['id'], False))
    successful(client.post('/api/files/' + deleted_file['id'] + '/restore'))
    complete_departure(client, pid, visit['id'])
    frozen = snapshot(client, pid)
    assert set_done(client, pid, task['id'], False).status_code == 409
    assert client.patch(f'/api/projects/{pid}/visit-tasks/{task["id"]}', json={'note': {'from': '', 'to': '修改历史'}}).status_code == 409
    row = frozen['visit_checks'][0]
    assert set_check(client, pid, row, 'normal', '修改历史点检').status_code == 409
    assert upload(client, pid, 'visit-check', row['id'], photo=True).status_code == 409
    assert client.delete('/api/files/' + active_file['id']).status_code == 409
    assert snapshot(client, pid) == frozen
    assert client.get('/api/files/' + active_file['id']).status_code == 200


def test_cross_project_owners_unknown_fields_and_unprotected_crud_are_rejected(client):
    pid, vehicles = project(client)
    other, foreign = project(client)
    body = visit_body(foreign)
    assert client.post(f'/api/projects/{pid}/site-visits', json=body).status_code in (404, 422)
    visit = create_visit(client, pid, vehicles)
    task = next(t for t in tasks(client, pid, visit['id']) if t['kind'] == 'inspection')
    row = checks(client, pid, task['id'])[0]
    assert set_check(client, other, row).status_code == 404
    assert set_done(client, other, task['id']).status_code == 404
    assert upload(client, other, 'visit-task', task['id']).status_code == 404
    assert upload(client, other, 'visit-check', row['id'], photo=True).status_code == 404
    assert prepare(client, other, visit['id']).status_code == 404
    assert client.patch(f'/api/projects/{pid}/visit-tasks/{task["id"]}', json={'done': {'from': False, 'to': True}}).status_code == 422
    assert client.patch(f'/api/projects/{pid}/visit-checks/{row["id"]}', json={'checked_by': {'from': None, 'to': 'forged'}}).status_code == 422
    assert client.delete(f'/api/projects/{pid}/visit-tasks/{task["id"]}').status_code in (404, 405, 422)


def test_custom_task_retry_and_scope_are_safe(client):
    pid, vehicles = project(client, count=2)
    visit = create_visit(client, pid, vehicles[:1])
    path = f'/api/projects/{pid}/site-visits/{visit["id"]}/tasks'
    body = {'id': str(uuid4()), 'name': '补充现场联调', 'phase': 'entry', 'required': True, 'vehicle_id': vehicles[0]['id']}
    successful(client.post(path, json=body))
    before = snapshot(client, pid)
    successful(client.post(path, json=body))
    assert snapshot(client, pid) == before
    assert client.post(path, json={**body, 'name': '重复编号不同内容'}).status_code == 409
    assert client.post(path, json={**body, 'id': str(uuid4()), 'vehicle_id': vehicles[1]['id']}).status_code in (404, 422)
    assert client.post(path, json={**body, 'id': str(uuid4()), 'phase': 'departure'}).status_code in (409, 422)


def test_invalid_states_and_forged_completion_do_not_write(client):
    pid, vehicles = project(client)
    path = f'/api/projects/{pid}/site-visits'
    assert client.post(path, json={**visit_body(vehicles), 'status': 'departed'}).status_code == 422
    visit = create_visit(client, pid, vehicles)
    task = next(t for t in tasks(client, pid, visit['id']) if t['kind'] == 'inspection')
    row = checks(client, pid, task['id'])[0]
    before = snapshot(client, pid)
    assert set_done(client, pid, task['id'], 'false').status_code == 422
    assert set_check(client, pid, row, 'passed-without-check').status_code == 422
    assert client.patch(f'/api/projects/{pid}/visit-checks/{row["id"]}', json={'result': 'normal'}).status_code == 422
    assert snapshot(client, pid) == before


def test_missing_backup_bytes_are_rechecked_at_final_departure(client, db):
    from app import config
    from app.models import File
    pid, vehicles = project(client)
    visit = create_visit(client, pid, vehicles)
    successful(prepare(client, pid, visit['id']))
    for task in tasks(client, pid, visit['id'], 'departure'):
        complete_task(client, pid, task)
    file = snapshot(client, pid)['files'][0]
    path = config.DATA_DIR / db.get(File, file['id']).storage_path
    original = path.read_bytes()
    path.unlink()
    assert close_visit(client, pid, visit['id']).status_code == 409
    path.write_bytes(b'truncated')
    assert close_visit(client, pid, visit['id']).status_code == 409
    path.write_bytes(original)
    successful(close_visit(client, pid, visit['id']))


def test_visit_metadata_is_cas_checked_date_validated_and_frozen_after_departure(client):
    pid, vehicles = project(client, count=0)
    visit = create_visit(client, pid, vehicles)
    path = f'/api/projects/{pid}/site-visits/{visit["id"]}'
    successful(client.patch(path, json={'entry_note': {'from': '现场进场交接', 'to': '客户尚未停线'}}))
    before = snapshot(client, pid)
    stale = client.patch(path, json={'entry_note': {'from': '现场进场交接', 'to': '覆盖说明'},
                                     'entered_on': {'from': '2026-11-01', 'to': '2026-11-02'}})
    assert stale.status_code == 409
    assert snapshot(client, pid) == before
    successful(prepare(client, pid, visit['id']))
    before = snapshot(client, pid)
    assert client.patch(path, json={'departure_on': {'from': '2026-11-02', 'to': '2026-10-31'}}).status_code == 422
    assert client.patch(path, json={'departure_reason': {'from': '现场尚未具备施工条件', 'to': ''}}).status_code == 422
    assert snapshot(client, pid) == before
    complete_departure(client, pid, visit['id'])
    frozen = snapshot(client, pid)
    assert client.patch(path, json={'entry_note': {'from': '客户尚未停线', 'to': '修改归档记录'}}).status_code == 409
    successful(close_visit(client, pid, visit['id']))
    assert snapshot(client, pid) == frozen


def test_dates_and_simultaneous_visits_cannot_create_inconsistent_batches(client, employee_client):
    pid, vehicles = project(client)
    bad = visit_body(vehicles, entered_on='2026-02-30')
    assert client.post(f'/api/projects/{pid}/site-visits', json=bad).status_code == 422
    barrier = Barrier(2)
    def create(api):
        barrier.wait()
        return api.post(f'/api/projects/{pid}/site-visits', json=visit_body(vehicles))
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(create, [client, employee_client]))
    assert sorted(r.status_code for r in responses) in ([200, 409], [201, 409])
    visit = snapshot(client, pid)['site_visits'][0]
    assert prepare(client, pid, visit['id'], day='2026-10-31').status_code == 422
    successful(prepare(client, pid, visit['id']))
    complete_departure(client, pid, visit['id'])
    bad = visit_body(vehicles, entered_on='2026-11-01')
    assert client.post(f'/api/projects/{pid}/site-visits', json=bad).status_code == 422


def test_vehicle_and_project_deletion_preserve_history_and_attachment_scope(client, db):
    from app.models import Vehicle, now
    from app.services.cleanup import cleanup
    pid, vehicles = project(client)
    vehicle = vehicles[0]
    visit = create_visit(client, pid, vehicles)
    successful(prepare(client, pid, visit['id']))
    complete_departure(client, pid, visit['id'])
    original = snapshot(client, pid)
    file = original['files'][0]
    successful(client.delete(f'/api/projects/{pid}/vehicles/{vehicle["id"]}'))
    assert client.get('/api/files/' + file['id']).status_code == 200
    current = snapshot(client, pid)
    assert current['site_visits'][0]['vehicles'] == original['site_visits'][0]['vehicles']
    with db.begin_nested():
        db.get(Vehicle, vehicle['id']).deleted_at = now() - timedelta(days=31)
    db.commit()
    cleanup(db)
    db.expire_all()
    assert db.get(Vehicle, vehicle['id']) is None
    current = snapshot(client, pid)
    assert current['site_visits'][0]['vehicles'] == original['site_visits'][0]['vehicles']
    assert any(t['vehicle_no'] == vehicle['vehicle_no'] for t in current['visit_tasks'])
    assert client.get('/api/files/' + file['id']).status_code == 200
    successful(client.delete(f'/api/projects/{pid}'))
    assert client.get('/api/files/' + file['id']).status_code == 404
    successful(client.post(f'/api/projects/{pid}/restore'))
    assert client.get('/api/files/' + file['id']).status_code == 200


def test_visit_export_includes_evidence_and_escapes_formulas(client):
    pid, vehicles = project(client)
    visit = create_visit(client, pid, vehicles, entry_note='=SUM(A1:A2)')
    task = next(t for t in tasks(client, pid, visit['id']) if t['kind'] == 'inspection')
    check = checks(client, pid, task['id'])[0]
    successful(set_check(client, pid, check, 'abnormal', '=1+1'))
    file = successful(upload(client, pid, 'visit-check', check['id'], photo=True))
    for path in (f'/api/projects/{pid}/site-visits/export.xlsx', f'/api/projects/{pid}/export.xlsx'):
        response = client.get(path)
        assert response.status_code == 200, response.text
        workbook = load_workbook(BytesIO(response.content))
        cells = [c for sheet in workbook for row in sheet for c in row]
        assert all(c.data_type != 'f' for c in cells)
        values = [str(c.value) for c in cells]
        assert any('=1+1' in v for v in values)
        assert any(file['filename'] in v for v in values)


def test_offline_upgrade_preserves_existing_data_and_is_repeatable(client, tmp_path):
    from sqlalchemy import create_engine
    from alembic.migration import MigrationContext
    from alembic.autogenerate import compare_metadata
    from app.db import Base
    pid, _ = project(client)
    target = tmp_path / 'before-site-visits.db'
    raw = engine.raw_connection()
    try:
        with sqlite3.connect(target) as connection:
            raw.driver_connection.backup(connection)
    finally:
        raw.close()
    with sqlite3.connect(target) as connection:
        connection.execute('PRAGMA foreign_keys=OFF')
        for table in ('visit_checks', 'visit_tasks', 'site_visits'):
            connection.execute('DROP TABLE ' + table)
    spec = importlib.util.spec_from_file_location('site_visits_upgrade', Path(__file__).parents[1] / 'scripts' / 'upgrade_site_visits.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    result = module.upgrade(target)
    assert Path(result['backup']).is_file()
    with sqlite3.connect(result['backup']) as connection:
        assert not connection.execute("SELECT name FROM sqlite_master WHERE name='site_visits'").fetchall()
    with sqlite3.connect(target) as connection:
        assert connection.execute('SELECT name FROM projects WHERE id=?', (pid,)).fetchone() == ('多次进退场',)
        assert connection.execute('PRAGMA foreign_key_check').fetchall() == []
        assert connection.execute('SELECT version_num FROM alembic_version').fetchone() == ('i0c0000000001',)
    module.upgrade(target)
    check_engine = create_engine('sqlite:///' + str(target))
    try:
        with check_engine.connect() as connection:
            assert compare_metadata(MigrationContext.configure(connection), Base.metadata) == []
    finally:
        check_engine.dispose()
