"""Tests for v4's explicit gap rules, row writes and collaboration protocol."""
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import event

from app.db import engine
from app.models import Project, Vehicle, VehicleRecord, VehicleMark, WorkItem, ChangeLog
from app.time_utils import utcnow


def project(client, **extra):
    response = client.post('/api/projects', json={'id': str(uuid4()), 'name': '苏州实施项目', **extra})
    assert response.status_code == 201, response.text
    return response.json()['id']


def create(client, pid, kind, **values):
    response = client.post(f'/api/projects/{pid}/{kind}', json={'id': str(uuid4()), **values})
    assert response.status_code == 201, response.text
    return response.json()


def snapshot(client, pid):
    response = client.get(f'/api/projects/{pid}')
    assert response.status_code == 200, response.text
    return response.json()


def patch(client, pid, kind, rid, field, old, new):
    return client.patch(f'/api/projects/{pid}/{kind}/{rid}', json={field: {'from': old, 'to': new}})


def test_issue_responsibility_is_optional_editable_and_audited(client, employee_client):
    pid = project(client, vehicle_count=1)
    car = snapshot(client, pid)['vehicles'][0]['id']
    issue = create(client, pid, 'issues', vehicle_id=car, description='扫码失败')
    assert issue['responsible_party'] == ''
    rid = issue['id']
    assert patch(employee_client, pid, 'issues', rid, 'responsible_party', '', '客户').status_code == 200
    assert patch(client, pid, 'issues', rid, 'responsible_party', '', '我方').status_code == 409
    custom = '现场电气施工组'
    assert patch(client, pid, 'issues', rid, 'responsible_party', '客户', '  ' + custom + '  ').json()['responsible_party'] == custom
    for invalid in ['超' * 101, 123, 'a\x00b', 'a\x7fb', '多\n行', '多\u2028行']:
        assert patch(client, pid, 'issues', rid, 'responsible_party', custom, invalid).status_code == 422
    assert patch(client, pid, 'issues', rid, 'is_closed', False, True).json()['responsible_party'] == custom
    assert snapshot(client, pid)['issues'][0]['responsible_party'] == custom
    assert patch(client, pid, 'issues', rid, 'responsible_party', custom, '').status_code == 200
    assert create(client, pid, 'issues', description='地面清理', responsible_party='我方')['responsible_party'] == '我方'
    history = client.get('/api/history', params={'project_id': pid}).json()
    changes = [(h['old_value'], h['new_value']) for h in history if h['field'] == 'responsible_party']
    assert changes == [(custom, ''), ('客户', custom), ('', '客户')]


def test_issue_presets_and_custom_labels_reach_overview(client):
    pid = project(client)
    labels = ['客户', '实施', '汉和', '采购', '供应商', '售前', '研发', '质量', '工' * 100]
    for party in labels:
        create(client, pid, 'issues', description='设备问题', responsible_party=party)
    summary = next(row for row in client.get('/api/overview').json()['projects'] if row['id'] == pid)
    assert sorted(row['responsible_party'] for row in summary['details']['issues']) == sorted(labels)

def test_project_status_shared_across_overview_and_snapshot(client, employee_client):
    label = '🚚' * 40
    pid = project(client, status_label='  ' + label + ' ')
    path = f'/api/projects/{pid}'
    first = client.get('/api/overview')
    assert next(row for row in first.json()['projects'] if row['id'] == pid)['status_label'] == label

    saved = employee_client.patch(path, json={'status_label': {'from': label, 'to': '  客户排期中  '}})
    assert saved.status_code == 200 and saved.json()['status_label'] == '客户排期中'
    assert saved.json()['is_closed'] is False
    overview = client.get('/api/overview', headers={'If-None-Match': first.headers['etag']})
    assert overview.status_code == 200
    assert next(row for row in overview.json()['projects'] if row['id'] == pid)['status_label'] == '客户排期中'
    conflict = client.patch(path, json={'status_label': {'from': label, 'to': '调试中'}})
    assert conflict.status_code == 409 and conflict.json()['detail']['current'] == '客户排期中'
    history = client.get('/api/history', params={'project_id': pid}).json()
    assert any(row['field'] == 'status_label' and row['old_value'] == label and
               row['new_value'] == '客户排期中' and row['user_name'] == '测试员工' for row in history)

    closed = client.patch(path, json={'is_closed': True})
    assert closed.json()['status_label'] == '客户排期中'
    cleared = client.patch(path, json={'status_label': {'from': '客户排期中', 'to': '  '}})
    assert cleared.json()['is_closed'] and snapshot(client, pid)['project']['status_label'] == ''
    assert client.post('/api/projects', json={'name': '超长', 'status_label': label + '!'}).status_code == 422
    assert client.patch(path, json={'status_label': {'from': '', 'to': label + '!'}}).status_code == 422


def test_project_personnel_preserve_order_and_sync_across_views(client, employee_client):
    pid = project(client, personnel=[' 谭京鸿 ', '孙晓杰', '谭京鸿'], status_label='验收', amount_fen=4586)
    path = f'/api/projects/{pid}'
    first = client.get('/api/overview')
    original = ['谭京鸿', '孙晓杰']
    assert next(row for row in first.json()['projects'] if row['id'] == pid)['personnel'] == original
    updated = ['孙晓杰', '自填人员']
    change = {'personnel': {'from': original, 'to': updated}}
    saved = employee_client.patch(path, json=change)
    assert saved.status_code == 200 and saved.json()['personnel'] == updated
    fresh = client.get('/api/overview', headers={'If-None-Match': first.headers['etag']})
    assert fresh.status_code == 200
    assert next(row for row in fresh.json()['projects'] if row['id'] == pid)['personnel'] == updated
    conflict = client.patch(path, json=change)
    assert conflict.status_code == 409
    assert conflict.json()['detail']['current'] == updated
    assert conflict.json()['detail']['changed_by'] == '测试员工'
    assert any(row['field'] == 'personnel' and row['old_value'] == original and row['new_value'] == updated
               for row in client.get('/api/history', params={'project_id': pid}).json())
    assert client.delete(path).status_code == 200
    assert client.post(path + '/restore').status_code == 200
    assert snapshot(client, pid)['project']['personnel'] == updated
    cleared = client.patch(path, json={'personnel': {'from': updated, 'to': []}}).json()
    assert cleared['personnel'] == [] and cleared['amount_fen'] == 4586 and cleared['status_label'] == '验收'


def test_project_personnel_validate_names_and_default_to_empty(client):
    pid = project(client)
    path = f'/api/projects/{pid}'
    assert snapshot(client, pid)['project']['personnel'] == []
    for invalid in (None, '陆晨', ['  '], [5], ['许' * 101]):
        assert client.post('/api/projects', json={'name': '项目', 'personnel': invalid}).status_code == 422
        assert client.patch(path, json={'personnel': {'from': [], 'to': invalid}}).status_code == 422
        assert client.patch(path, json={'personnel': {'from': invalid, 'to': []}}).status_code == 422
    assert snapshot(client, pid)['project']['personnel'] == []


def test_project_visas_cover_different_people_destinations_and_concurrent_edits(client, employee_client):
    original = [{'person': '李工', 'destination': '巴西', 'status': '待办理', 'valid_until': None}]
    pid = project(client, personnel=['李工'], visa_records=[{**original[0], 'destination': ' 巴西 '}])
    path = f'/api/projects/{pid}'
    assert snapshot(client, pid)['project']['visa_records'] == original
    first = client.get('/api/overview')
    updated = [
        {**original[0], 'status': '已出签', 'valid_until': '2028-02-29'},
        {**original[0], 'destination': '波兰', 'status': '办理中'},
        {**original[0], 'person': '支援人员', 'status': '免签'},
    ]
    change = {'visa_records': {'from': original, 'to': updated}}
    saved = employee_client.patch(path, json=change)
    assert saved.status_code == 200 and saved.json()['visa_records'] == updated
    fresh = client.get('/api/overview', headers={'If-None-Match': first.headers['etag']})
    assert fresh.status_code == 200
    assert next(row for row in fresh.json()['projects'] if row['id'] == pid)['visa_records'] == updated
    stale = client.patch(path, json={'visa_records': {'from': original, 'to': []}})
    assert stale.status_code == 409
    assert stale.json()['detail']['current'] == updated and stale.json()['detail']['changed_by'] == '测试员工'
    same = client.patch(path, json={'visa_records': {'from': updated, 'to': updated}})
    assert same.json()['rev'] == saved.json()['rev']
    history = client.get('/api/history', params={'project_id': pid}).json()
    assert any(row['field'] == 'visa_records' and row['old_value'] == original and row['new_value'] == updated
               for row in history)
    assert client.patch(path, json={'personnel': {'from': ['李工'], 'to': []}}).json()['visa_records'] == updated
    assert client.delete(path).status_code == 200
    assert client.post(path + '/restore').status_code == 200
    assert snapshot(client, pid)['project']['visa_records'] == updated
    assert client.patch(path, json={'visa_records': {'from': updated, 'to': []}}).json()['visa_records'] == []


def test_project_visas_validate_dates_unique_travelers_and_exact_fields(client):
    pid = project(client)
    path = f'/api/projects/{pid}'
    row = {'person': '陆晨', 'destination': '阿联酋', 'status': '未获签', 'valid_until': None}
    invalid_values = [
        None, {}, [None], [row, {**row, 'person': ' 陆晨 '}], [dict(row, trip='one')],
        [{k: v for k, v in row.items() if k != 'destination'}],
        [{**row, 'person': ' '}], [{**row, 'person': 2}], [{**row, 'destination': 'x' * 101}],
        [{**row, 'status': '已过期'}], [{**row, 'status': []}],
        [{**row, 'valid_until': '2027-02-29'}], [{**row, 'valid_until': '20280101'}],
        [dict(row, destination=str(index)) for index in range(101)],
    ]
    for invalid in invalid_values:
        assert client.post('/api/projects', json={'name': '签证测试', 'visa_records': invalid}).status_code == 422
        assert client.patch(path, json={'visa_records': {'from': [], 'to': invalid}}).status_code == 422
        assert client.patch(path, json={'visa_records': {'from': invalid, 'to': [row]}}).status_code == 422
    assert snapshot(client, pid)['project']['visa_records'] == []
    assert client.patch(path, json={'visa_records': {'from': [], 'to': [row]}}).status_code == 200


def test_expected_acceptance_date_is_shared_and_conflicting_edits_are_rejected(client, employee_client):
    field = 'expected_acceptance_date'
    pid = project(client, expected_acceptance_date='2028-02-29')
    path = f'/api/projects/{pid}'
    overview = client.get('/api/overview')
    assert next(p for p in overview.json()['projects'] if p['id'] == pid)[field] == '2028-02-29'
    change = {field: {'from': '2028-02-29', 'to': '2028-03-01'}}
    saved = employee_client.patch(path, json=change)
    assert saved.status_code == 200 and saved.json()[field] == '2028-03-01'
    assert snapshot(client, pid)['project'][field] == '2028-03-01'
    fresh = client.get('/api/overview', headers={'If-None-Match': overview.headers['etag']})
    assert fresh.status_code == 200
    assert next(p for p in fresh.json()['projects'] if p['id'] == pid)[field] == '2028-03-01'
    conflict = client.patch(path, json=change)
    assert conflict.status_code == 409
    assert conflict.json()['detail']['current'] == '2028-03-01'
    assert conflict.json()['detail']['changed_by'] == '测试员工'
    unchanged = client.patch(path, json={field: {'from': '2028-03-01', 'to': '2028-03-01'}})
    assert unchanged.json()['rev'] == saved.json()['rev']
    history = client.get('/api/history', params={'project_id': pid}).json()
    assert any(row['field'] == field and row['old_value'] == '2028-02-29' and row['new_value'] == '2028-03-01'
               for row in history)
    assert client.delete(path).status_code == 200
    assert client.post(path + '/restore').status_code == 200
    assert client.patch(path, json={field: {'from': '2028-03-01', 'to': None}}).json()[field] is None


def test_expected_acceptance_date_validates_new_and_original_dates(client):
    field = 'expected_acceptance_date'
    pid = project(client)
    path = f'/api/projects/{pid}'
    assert snapshot(client, pid)['project'][field] is None
    for invalid in ('', '2027-02-29', '2026-2-3', '20261130', '2026-12-01T00:00:00Z', '0000-01-01', True, 42):
        assert client.post('/api/projects', json={'name': '项目', field: invalid}).status_code == 422
        assert client.patch(path, json={field: {'from': None, 'to': invalid}}).status_code == 422
        assert client.patch(path, json={field: {'from': invalid, 'to': None}}).status_code == 422
    assert client.patch(path, json={field: {'from': None, 'to': '2026-12-01'}}).status_code == 200


def test_project_amount_is_exact_nullable_and_shared(client, employee_client):
    limit = 99_999_999_999_999
    pid = project(client, status_label='验收', amount_fen=limit)
    path = f'/api/projects/{pid}'
    first = client.get('/api/overview')
    assert next(p for p in first.json()['projects'] if p['id'] == pid)['amount_fen'] == limit
    assert snapshot(client, pid)['project']['amount_fen'] == limit

    saved = employee_client.patch(path, json={'amount_fen': {'from': limit, 'to': 0}})
    assert saved.status_code == 200 and saved.json()['amount_fen'] == 0
    unchanged = client.patch(path, json={'amount_fen': {'from': 0, 'to': 0}})
    assert unchanged.json()['rev'] == saved.json()['rev']
    fresh = client.get('/api/overview', headers={'If-None-Match': first.headers['etag']})
    assert fresh.status_code == 200
    assert next(p for p in fresh.json()['projects'] if p['id'] == pid)['amount_fen'] == 0
    conflict = client.patch(path, json={'amount_fen': {'from': limit, 'to': 125}})
    assert conflict.status_code == 409
    assert conflict.json()['detail']['current'] == 0
    assert conflict.json()['detail']['changed_by'] == '测试员工'
    history = client.get('/api/history', params={'project_id': pid}).json()
    assert any(r['field'] == 'amount_fen' and r['old_value'] == limit and r['new_value'] == 0
               for r in history)

    assert client.delete(path).status_code == 200
    assert all(p['id'] != pid for p in client.get('/api/overview').json()['projects'])
    assert client.post(path + '/restore').status_code == 200
    assert snapshot(client, pid)['project']['amount_fen'] == 0
    cleared = client.patch(path, json={'amount_fen': {'from': 0, 'to': None}})
    assert cleared.json()['amount_fen'] is None
    assert cleared.json()['status_label'] == '验收'
    assert client.patch(path, json={'amount_fen': {'from': None, 'to': 1}}).json()['amount_fen'] == 1


def test_project_amount_rejects_invalid_values_and_originals(client):
    pid = project(client)
    path = f'/api/projects/{pid}'
    assert snapshot(client, pid)['project']['amount_fen'] is None
    assert client.patch(path, json={'amount_fen': {'from': None, 'to': 1}}).status_code == 200
    for invalid in (True, False, 1.0, 0.01, '', '1', [], {}, -1, 100_000_000_000_000):
        assert client.post('/api/projects', json={'name': '无效金额', 'amount_fen': invalid}).status_code == 422
        assert client.patch(path, json={'amount_fen': {'from': 1, 'to': invalid}}).status_code == 422
        assert client.patch(path, json={'amount_fen': {'from': invalid, 'to': 2}}).status_code == 422
    assert snapshot(client, pid)['project']['amount_fen'] == 1


@pytest.mark.parametrize('kind,fields,key', [
    ('steps', {'name': '安装'}, 'name'),
    ('vehicles', {'vehicle_no': 'V001'}, 'vehicle_no'),
    ('work', {'name': '网络测试'}, 'name'),
    ('issues', {'description': '无线断连'}, 'description'),
    ('documents', {'name': '验收单'}, 'name'),
    ('items', {'name': '路由器'}, 'name'),
])
def test_record_crud_restore_and_idempotency(client, kind, fields, key):
    pid = project(client)
    identifier = str(uuid4())
    response = client.post(f'/api/projects/{pid}/{kind}', json={'id': identifier, **fields})
    assert response.status_code == 201
    rev = snapshot(client, pid)['rev']
    assert client.post(f'/api/projects/{pid}/{kind}', json={'id': identifier, **fields}).status_code == 201
    assert snapshot(client, pid)['rev'] == rev
    assert patch(client, pid, kind, identifier, key, fields[key], '修改后').status_code == 200
    assert client.delete(f'/api/projects/{pid}/{kind}/{identifier}').status_code == 200
    assert snapshot(client, pid)[kind] == []
    assert client.post(f'/api/projects/{pid}/{kind}/{identifier}/restore').status_code == 200
    assert snapshot(client, pid)[kind][0][key] == '修改后'
    logs = client.get('/api/history', params={'project_id': pid}).json()
    assert {'create', 'update', 'delete', 'restore'} <= {log['action'] for log in logs}


def test_vehicle_record_crud_and_parent_scope(client):
    pid, other_pid = project(client), project(client)
    vehicle = create(client, pid, 'vehicles', vehicle_no='AGV-1')
    record = create(client, pid, 'vehicle-records', vehicle_id=vehicle['id'], content='更换轮胎', category='维修')
    assert record['recorded_by_name'] and record['recorded_on']
    assert len(snapshot(client, pid)['vehicle_records']) == 1
    response = client.post(f'/api/projects/{other_pid}/vehicle-records', json={'vehicle_id': vehicle['id'], 'content': '跨项目'})
    assert response.status_code == 422
    assert patch(client, pid, 'vehicle-records', record['id'], 'content', '更换轮胎', '轮胎已更换').status_code == 200
    assert client.delete(f"/api/projects/{pid}/vehicle-records/{record['id']}").status_code == 200
    assert client.post(f"/api/projects/{pid}/vehicle-records/{record['id']}/restore").status_code == 200
    client.delete(f"/api/projects/{pid}/vehicles/{vehicle['id']}")
    assert snapshot(client, pid)['vehicle_records'] == []
    assert patch(client, pid, 'vehicle-records', record['id'], 'content', '轮胎已更换', '错误写入').status_code == 404


def test_different_cells_merge_same_cell_conflicts(client, employee_client):
    pid = project(client)
    row = create(client, pid, 'items', name='传感器', quantity=2, note='')
    assert patch(client, pid, 'items', row['id'], 'quantity', 2, 3).status_code == 200
    assert patch(employee_client, pid, 'items', row['id'], 'note', '', '现场备用').status_code == 200
    conflict = patch(employee_client, pid, 'items', row['id'], 'quantity', 2, 4)
    assert conflict.status_code == 409
    assert conflict.json()['detail']['current'] == 3
    assert conflict.json()['detail']['changed_by']
    assert patch(employee_client, pid, 'items', row['id'], 'quantity', 3, 4).status_code == 200
    result = snapshot(client, pid)['items'][0]
    assert result['quantity'] == 4 and result['note'] == '现场备用'


def test_multicell_conflict_atomicity(client):
    pid = project(client)
    row = create(client, pid, 'items', name='电源', quantity=2, note='')
    response = client.patch(f"/api/projects/{pid}/items/{row['id']}", json={
        'note': {'from': '', 'to': '不得写入'}, 'quantity': {'from': 1, 'to': 3}})
    assert response.status_code == 409
    assert snapshot(client, pid)['items'][0]['note'] == ''


def test_marks_column_idempotence_and_scope(client):
    pid = project(client, vehicle_count=3)
    step = create(client, pid, 'steps', name='安装')
    path = f"/api/projects/{pid}/steps/{step['id']}/all"
    first = client.put(path, json={'done': True})
    assert first.status_code == 200 and first.json()['affected'] == 3
    assert client.put(path, json={'done': True}).json()['affected'] == 0
    snap = snapshot(client, pid)
    assert len(snap['marks']) == 3
    assert all(mark['done_by'] and mark['done_at'] for mark in snap['marks'])
    vehicle = snap['vehicles'][0]
    one = f"/api/projects/{pid}/vehicles/{vehicle['id']}/steps/{step['id']}"
    assert client.put(one, json={'done': False}).status_code == 200
    assert len(snapshot(client, pid)['marks']) == 2
    assert client.put(one, json={'done': True}).status_code == 200
    assert len(snapshot(client, pid)['marks']) == 3
    other = project(client)
    assert client.put(f"/api/projects/{other}/vehicles/{vehicle['id']}/steps/{step['id']}", json={'done': True}).status_code == 404


def test_batch_vehicle_model_changes_only_selected_rows_and_retries_without_new_logs(client, employee_client):
    pid = project(client, vehicle_count=3)
    first, second, third = snapshot(client, pid)['vehicles']
    assert patch(client, pid, 'vehicles', second['id'], 'model', '', '旧型号').status_code == 200
    rev = snapshot(client, pid)['rev']
    url = f'/api/projects/{pid}/vehicles/batch-model'
    payload = {'model': ' 新型号 ', 'vehicles': [{'id': first['id'], 'from': ''}, {'id': second['id'], 'from': '旧型号'}]}

    assert employee_client.put(url, json=payload).json() == {'affected': 2, 'rev': rev + 1}
    assert employee_client.put(url, json=payload).json() == {'affected': 0, 'rev': rev + 1}
    snap = snapshot(client, pid)
    assert {v['id']: v['model'] for v in snap['vehicles']} == {first['id']: '新型号', second['id']: '新型号', third['id']: ''}
    logs = client.get('/api/history', params={'project_id': pid}).json()
    updates = [log for log in logs if log['kind'] == 'vehicles' and log['field'] == 'model' and log['new_value'] == '新型号']
    assert len(updates) == 2
    assert {(log['row_id'], log['old_value']) for log in updates} == {(first['id'], ''), (second['id'], '旧型号')}
    assert all(log['user_name'] == '测试员工' for log in updates)


def test_batch_vehicle_model_conflict_keeps_every_original_and_rev(client, employee_client):
    pid = project(client, vehicle_count=2)
    first, stale = snapshot(client, pid)['vehicles']
    assert patch(client, pid, 'vehicles', stale['id'], 'model', '', '同事已选').status_code == 200
    before = snapshot(client, pid)
    url = f'/api/projects/{pid}/vehicles/batch-model'
    response = employee_client.put(url, json={'model': '统一型号', 'vehicles': [
        {'id': first['id'], 'from': ''}, {'id': stale['id'], 'from': ''}]})
    assert response.status_code == 409
    conflict = response.json()['detail']
    assert (conflict['vehicle_id'], conflict['vehicle_no'], conflict['current']) == (stale['id'], stale['vehicle_no'], '同事已选')
    assert conflict['changed_by']
    assert snapshot(client, pid) == before
    assert not any(log['new_value'] == '统一型号' for log in client.get('/api/history', params={'project_id': pid}).json())


def test_batch_vehicle_model_validates_full_selection_before_writing(client):
    pid = project(client, vehicle_count=2)
    first, removed = snapshot(client, pid)['vehicles']
    foreign = create(client, project(client), 'vehicles', vehicle_no='同名车辆')
    assert client.delete(f"/api/projects/{pid}/vehicles/{removed['id']}").status_code == 200
    before = snapshot(client, pid)
    url = f'/api/projects/{pid}/vehicles/batch-model'
    selected = {'id': first['id'], 'from': ''}
    for invalid, status in [(removed['id'], 404), (foreign['id'], 404), (first['id'], 422)]:
        response = client.put(url, json={'vehicles': [selected, {'id': invalid, 'from': ''}], 'model': 'A'})
        assert response.status_code == status
    assert client.put(url, json={'vehicles': [], 'model': 'A'}).status_code == 422
    assert client.put(url, json={'vehicles': [selected], 'model': 'A' * 201}).status_code == 422
    assert snapshot(client, pid) == before


def test_five_gap_rules(client):
    pid = project(client, vehicle_count=2)
    step = create(client, pid, 'steps', name='交付')
    work = create(client, pid, 'work', name='培训')
    issue = create(client, pid, 'issues', description='待定位', responsible_party='客户')
    document = create(client, pid, 'documents', name='验收单')
    item = create(client, pid, 'items', name='工具箱')
    summary = next(p for p in client.get('/api/overview').json()['projects'] if p['id'] == pid)
    assert summary['gaps'] == {'vehicles': 2, 'work': 1, 'issues': 1, 'documents': 1, 'items': 1}
    assert summary['details']['vehicles'][0]['missing'] == ['交付']
    assert summary['details']['issues'] == [{'id': issue['id'], 'label': '待定位', 'responsible_party': '客户'}]
    client.put(f"/api/projects/{pid}/steps/{step['id']}/all", json={'done': True})
    assert patch(client, pid, 'work', work['id'], 'done', False, True).status_code == 200
    assert patch(client, pid, 'issues', issue['id'], 'is_closed', False, True).status_code == 200
    assert patch(client, pid, 'items', item['id'], 'arrived', False, True).status_code == 200
    upload = client.post(f'/api/projects/{pid}/files', data={'owner_kind': 'document', 'owner_id': document['id']}, files={'file': ('验收.txt', b'accepted', 'text/plain')})
    assert upload.status_code in (200, 201), upload.text
    summary = next(p for p in client.get('/api/overview').json()['projects'] if p['id'] == pid)
    assert all(value == 0 for value in summary['gaps'].values())


def test_snapshot_304_does_not_query_business_tables(client):
    pid = project(client, vehicle_count=20)
    response = client.get(f'/api/projects/{pid}')
    queries = []
    def capture(conn, cursor, statement, *args):
        queries.append(statement.lower())
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        result = client.get(f'/api/projects/{pid}', headers={'If-None-Match': response.headers['etag']})
        assert result.status_code == 304 and not result.content
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert not any('from vehicles' in query or 'from work_items' in query or 'from files' in query for query in queries)
    assert client.get(f'/api/projects/{pid}', params={'rev': response.json()['rev']}).status_code == 304


def test_overview_revision_tracks_delete_restore(client):
    pid = project(client)
    first = client.get('/api/overview')
    assert client.get('/api/overview', headers={'If-None-Match': first.headers['etag']}).status_code == 304
    assert client.delete(f'/api/projects/{pid}').status_code == 200
    second = client.get('/api/overview', headers={'If-None-Match': first.headers['etag']})
    assert second.status_code == 200 and second.json()['projects'] == []
    assert client.post(f'/api/projects/{pid}/restore').status_code == 200
    third = client.get('/api/overview', headers={'If-None-Match': second.headers['etag']})
    assert third.status_code == 200 and len(third.json()['projects']) == 1


def test_employee_can_delete_and_restore_shared_project_with_records_and_audit(client, employee_client, employee, db):
    pid = project(client)
    work = create(employee_client, pid, 'work', name='员工可编辑', done=True)
    vehicle = create(client, pid, 'vehicles', vehicle_no='AGV-001')
    deleted_work = create(client, pid, 'work', name='已单独删除的事务')
    assert client.delete(f'/api/projects/{pid}/work/{deleted_work["id"]}').status_code == 200
    assert employee_client.patch(f'/api/projects/{pid}', json={'is_closed': True}).status_code == 200
    before = snapshot(employee_client, pid)
    overview = employee_client.get('/api/overview')

    assert employee_client.delete(f'/api/projects/{pid}').status_code == 200
    deleted = next(row for row in employee_client.get('/api/trash/projects').json()['items'] if row['id'] == pid)
    assert deleted['rev'] == before['rev'] + 1
    assert deleted['created_at'] == before['project']['created_at']
    assert deleted['deleted_at'] == db.get(Project, pid).deleted_at.isoformat() + 'Z'
    assert employee_client.get(f'/api/projects/{pid}').status_code == 404
    hidden = employee_client.get('/api/overview', headers={'If-None-Match': overview.headers['etag']})
    assert hidden.status_code == 200 and hidden.json()['projects'] == []
    assert employee_client.delete(f'/api/projects/{pid}').status_code == 200
    repeated = next(row for row in employee_client.get('/api/trash/projects').json()['items'] if row['id'] == pid)
    assert (repeated['rev'], repeated['deleted_at']) == (deleted['rev'], deleted['deleted_at'])
    history = employee_client.get('/api/history', params={'project_id': pid}).json()
    deletion = next(log for log in history if log['kind'] == 'projects' and log['action'] == 'delete')
    assert deletion['can_restore'] and deletion['user_id'] == employee.id

    restored = employee_client.post(f'/api/projects/{pid}/restore')
    assert restored.status_code == 200 and restored.json()['rev'] == before['rev'] + 2
    after = snapshot(employee_client, pid)
    assert after['work'] == before['work'] and after['work'][0]['id'] == work['id']
    assert after['vehicles'] == before['vehicles'] and after['vehicles'][0]['id'] == vehicle['id']
    assert after['project']['is_closed']
    assert db.get(WorkItem, deleted_work['id']).deleted_at is not None
    assert not employee_client.get('/api/trash/projects').json()['items']
    visible = employee_client.get('/api/overview', headers={'If-None-Match': hidden.headers['etag']})
    assert visible.status_code == 200 and visible.json()['projects'][0]['id'] == pid
    assert employee_client.post(f'/api/projects/{pid}/restore').json()['rev'] == after['rev']
    history = employee_client.get('/api/history', params={'project_id': pid}).json()
    events = [log for log in history if log['kind'] == 'projects' and log['action'] in {'delete', 'restore'}]
    assert len(events) == 2 and {log['action'] for log in events} == {'delete', 'restore'}
    assert all(log['user_id'] == employee.id and not log['can_restore'] for log in events)


def test_project_trash_and_restore_respect_retention_for_employees(client, employee_client, db):
    recent, expired = project(client), project(client)
    for pid, days in ((recent, 29), (expired, 31)):
        assert employee_client.delete(f'/api/projects/{pid}').status_code == 200
        db.get(Project, pid).deleted_at = utcnow() - timedelta(days=days)
    db.commit()
    assert [row['id'] for row in employee_client.get('/api/trash/projects').json()['items']] == [recent]
    logs = employee_client.get('/api/history').json()
    assert next(log for log in logs if log['row_id'] == recent and log['action'] == 'delete')['can_restore']
    assert not next(log for log in logs if log['row_id'] == expired and log['action'] == 'delete')['can_restore']
    assert employee_client.post(f'/api/projects/{recent}/restore').status_code == 200
    expired_rev = db.get(Project, expired).rev
    assert employee_client.post(f'/api/projects/{expired}/restore').status_code == 410
    db.expire_all()
    assert db.get(Project, expired).deleted_at and db.get(Project, expired).rev == expired_rev


def test_project_delete_restore_and_trash_reject_missing_or_disabled_session(client, employee_client, employee, db):
    from fastapi.testclient import TestClient
    from app.main import app
    active, deleted = project(client), project(client)
    assert client.delete(f'/api/projects/{deleted}').status_code == 200
    initial_revs = {pid: db.get(Project, pid).rev for pid in (active, deleted)}
    requests = [('delete', f'/api/projects/{active}'), ('post', f'/api/projects/{deleted}/restore'), ('get', '/api/trash/projects')]
    with TestClient(app) as guest:
        for method, path in requests:
            assert getattr(guest, method)(path).status_code == 401
    assert client.patch(f'/api/users/{employee.id}', json={'is_active': False}).status_code == 200
    for method, path in requests:
        assert getattr(employee_client, method)(path).status_code == 401
    db.expire_all()
    assert db.get(Project, active).deleted_at is None and db.get(Project, deleted).deleted_at is not None
    assert {pid: db.get(Project, pid).rev for pid in (active, deleted)} == initial_revs


def test_restore_expires_after_30_days(client, db):
    pid = project(client)
    row = create(client, pid, 'work', name='保留期')
    client.delete(f"/api/projects/{pid}/work/{row['id']}")
    obj = db.get(WorkItem, row['id'])
    obj.deleted_at = utcnow() - timedelta(days=31)
    db.commit()
    assert client.post(f"/api/projects/{pid}/work/{row['id']}/restore").status_code == 410


def test_duplicate_vehicle_number_and_validation(client):
    pid = project(client)
    create(client, pid, 'vehicles', vehicle_no='不重复')
    assert client.post(f'/api/projects/{pid}/vehicles', json={'vehicle_no': '不重复'}).status_code == 409
    assert client.post(f'/api/projects/{pid}/items', json={'name': 'x', 'quantity': -1}).status_code == 422
    assert client.post(f'/api/projects/{pid}/work', json={'name': 'x', 'invented': 'no'}).status_code == 422


def test_project_template_copy_is_independent(client):
    template = client.get('/api/templates').json()[0]
    pid = project(client, template_id=template['id'])
    snap = snapshot(client, pid)
    assert snap['steps'] and snap['work'] and snap['documents'] and snap['items']
    work = snap['work'][0]
    assert patch(client, pid, 'work', work['id'], 'name', work['name'], '仅项目修改').status_code == 200
    template_after = client.get(f"/api/templates/{template['id']}").json()
    assert '仅项目修改' not in str(template_after)


def test_sorting_and_history_immutable(client):
    pid = project(client)
    first = create(client, pid, 'work', name='第一项')
    second = create(client, pid, 'work', name='第二项')
    assert client.put(f'/api/projects/{pid}/work/order', json={'ids': [second['id'], first['id']]}).status_code == 200
    assert [r['name'] for r in snapshot(client, pid)['work']] == ['第二项', '第一项']
    logs = client.get('/api/history', params={'project_id': pid}).json()
    assert client.patch(f"/api/history/{logs[0]['seq']}", json={'new_value': 'x'}).status_code in (404, 405)
    assert client.delete(f"/api/history/{logs[0]['seq']}").status_code in (404, 405)


def test_vehicle_type_create_edit_disable_restore(employee_client):
    response = employee_client.post('/api/vehicle-types', json={'name': '潜伏式 AGV'})
    assert response.status_code == 201
    row = response.json()
    path = f"/api/vehicle-types/{row['id']}"
    assert employee_client.patch(path, json={'is_enabled': False}).status_code == 200
    assert employee_client.delete(path).status_code == 200
    assert employee_client.post(path + '/restore').status_code == 200


def test_actual_concurrent_same_cell_has_one_conflict(client, employee_client):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    pid = project(client)
    row = create(client, pid, 'items', name='传感器', quantity=2)
    barrier = Barrier(2)
    def write(api, new):
        barrier.wait()
        return patch(api, pid, 'items', row['id'], 'quantity', 2, new)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda pair: write(*pair), [(client, 3), (employee_client, 4)]))
    assert sorted(result.status_code for result in results) == [200, 409]
    assert snapshot(client, pid)['items'][0]['quantity'] in (3, 4)


def test_actual_concurrent_different_cells_preserve_both_writes_and_revision(client, employee_client):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    pid = project(client)
    row = create(client, pid, 'items', name='设备', quantity=1, note='')
    rev = snapshot(client, pid)['rev']
    barrier = Barrier(2)
    def write(api, field, old, new):
        barrier.wait()
        return patch(api, pid, 'items', row['id'], field, old, new)
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [(client, 'quantity', 1, 2), (employee_client, 'note', '', '现场备件')]
        results = list(pool.map(lambda args: write(*args), requests))
    assert all(result.status_code == 200 for result in results)
    snap = snapshot(client, pid)
    assert snap['rev'] == rev + 2
    assert snap['items'][0]['quantity'] == 2 and snap['items'][0]['note'] == '现场备件'


def test_overview_304_does_not_query_business_tables(client):
    project(client, vehicle_count=20)
    first = client.get('/api/overview')
    queries = []
    def capture(conn, cursor, statement, *args):
        queries.append(statement.lower())
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        assert client.get('/api/overview', headers={'If-None-Match': first.headers['etag']}).status_code == 304
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert not any('from vehicles' in query or 'from work_items' in query or 'from files' in query for query in queries)


def test_snapshot_performance_at_expected_scale(client, db):
    from time import perf_counter
    from app.models import ProjectStep, Issue, Document, Item
    pid = project(client, vehicle_count=20)
    db.add(ProjectStep(project_id=pid, name='交付'))
    for index in range(100):
        db.add(WorkItem(project_id=pid, name=f'工作 {index}'))
        db.add(Issue(project_id=pid, description=f'问题 {index}'))
        db.add(Document(project_id=pid, name=f'资料 {index}'))
        db.add(Item(project_id=pid, name=f'物品 {index}'))
    db.commit()
    start = perf_counter()
    snap = snapshot(client, pid)
    snapshot_ms = (perf_counter() - start) * 1000
    start = perf_counter()
    overview = client.get('/api/overview')
    overview_ms = (perf_counter() - start) * 1000
    assert overview.status_code == 200
    assert len(snap['vehicles']) == 20 and len(snap['work']) == 100
    assert snapshot_ms < 3000 and overview_ms < 3000
    print(f'20 vehicles + 4 × 100 rows: snapshot={snapshot_ms:.1f}ms, overview={overview_ms:.1f}ms')


@pytest.mark.parametrize('kind,field,value', [
    ('items', 'quantity', True), ('items', 'quantity', '2'),
    ('work', 'done', 'true'), ('vehicles', 'vehicle_no', ''),
    ('vehicle-records', 'category', '不支持的分类'),
])
def test_validation_rejects_ambiguous_types(client, kind, field, value):
    pid = project(client)
    if kind == 'vehicle-records':
        vehicle = create(client, pid, 'vehicles', vehicle_no='VALIDATE-1')
        values = {'vehicle_id': vehicle['id'], 'content': '记录', field: value}
    elif kind == 'vehicles':
        values = {field: value}
    else:
        values = {'name': '数据', field: value}
    assert client.post(f'/api/projects/{pid}/{kind}', json=values).status_code == 422


def test_snapshot_includes_actor_names_for_every_visible_stamp(client):
    pid = project(client)
    work = create(client, pid, 'work', name='人名显示', done=True)
    snap = snapshot(client, pid)
    assert snap['work'][0]['created_by_name']
    assert snap['work'][0]['done_by_name'] == snap['work'][0]['created_by_name']
    assert snap['work'][0]['done_by_name'] != work['done_by']


def test_history_restore_eligibility_respects_parent_and_current_state(client, employee_client):
    pid = project(client)
    vehicle = create(client, pid, 'vehicles', vehicle_no='恢复检查')
    record = create(client, pid, 'vehicle-records', vehicle_id=vehicle['id'], content='记录')
    client.delete(f"/api/projects/{pid}/vehicle-records/{record['id']}")
    log = next(log for log in client.get('/api/history').json() if log['row_id'] == record['id'] and log['action'] == 'delete')
    assert log['can_restore']
    client.delete(f"/api/projects/{pid}/vehicles/{vehicle['id']}")
    log = next(log for log in client.get('/api/history').json() if log['row_id'] == record['id'] and log['action'] == 'delete')
    assert not log['can_restore']
    client.post(f"/api/projects/{pid}/vehicles/{vehicle['id']}/restore")
    client.post(f"/api/projects/{pid}/vehicle-records/{record['id']}/restore")
    log = next(log for log in client.get('/api/history').json() if log['row_id'] == record['id'] and log['action'] == 'delete')
    assert not log['can_restore']
    client.delete(f'/api/projects/{pid}')
    log = next(log for log in employee_client.get('/api/history').json() if log['row_id'] == pid and log['action'] == 'delete')
    assert log['can_restore'] and log['project_name'] == '苏州实施项目'


def test_cleanup_cascades_vehicle_records_marks_and_keeps_audit(client, db):
    from app.models import ProjectStep
    from app.services.cleanup import cleanup
    pid = project(client)
    vehicle = create(client, pid, 'vehicles', vehicle_no='过期车辆')
    step = create(client, pid, 'steps', name='交付')
    record = create(client, pid, 'vehicle-records', vehicle_id=vehicle['id'], content='保养记录')
    client.put(f"/api/projects/{pid}/vehicles/{vehicle['id']}/steps/{step['id']}", json={'done': True})
    client.delete(f"/api/projects/{pid}/vehicles/{vehicle['id']}")
    row = db.get(Vehicle, vehicle['id']); row.deleted_at = utcnow() - timedelta(days=31); db.commit()
    cleanup(db)
    db.expire_all()
    assert db.get(Vehicle, vehicle['id']) is None
    assert db.get(VehicleRecord, record['id']) is None
    assert db.query(VehicleMark).filter_by(vehicle_id=vehicle['id']).count() == 0
    assert db.get(ProjectStep, step['id']) is not None
    assert db.query(ChangeLog).filter_by(row_id=vehicle['id'], action='delete').count() == 1


def test_cleanup_cascades_expired_document_files(client, db):
    from app import config
    from app.models import Document, File
    from app.services.cleanup import cleanup
    pid = project(client)
    document = create(client, pid, 'documents', name='旧资料')
    response = client.post(f'/api/projects/{pid}/files', data={'owner_kind': 'document', 'owner_id': document['id']}, files={'file': ('附件.txt', b'evidence')})
    assert response.status_code == 200
    file = db.get(File, response.json()['id']); path = config.DATA_DIR / file.storage_path
    assert path.exists()
    client.delete(f"/api/projects/{pid}/documents/{document['id']}")
    row = db.get(Document, document['id']); row.deleted_at = utcnow() - timedelta(days=31); db.commit()
    cleanup(db)
    db.expire_all()
    assert db.get(Document, document['id']) is None
    assert db.get(File, response.json()['id']) is None and not path.exists()


def test_short_string_columns_validate_before_database_write(client):
    pid = project(client)
    response = client.post(f'/api/projects/{pid}/items', json={'name': '超长单位', 'unit': '字' * 51})
    assert response.status_code == 422
    vehicle = create(client, pid, 'vehicles', vehicle_no='VALIDATE-LENGTH')
    response = client.post(f'/api/projects/{pid}/vehicle-records', json={'vehicle_id': vehicle['id'], 'content': '记录', 'recorded_by_name': '字' * 101})
    assert response.status_code == 422


def test_stage_rename_is_atomic_merges_groups_and_increments_once(client, db):
    pid = project(client)
    first = create(client, pid, 'work', name='安装一', stage='安装')
    second = create(client, pid, 'work', name='安装二', stage='安装')
    third = create(client, pid, 'work', name='已有调试', stage='调试')
    deleted = create(client, pid, 'work', name='已删工作', stage='安装')
    client.delete(f"/api/projects/{pid}/work/{deleted['id']}")
    before = snapshot(client, pid)
    path = f'/api/projects/{pid}/work-stages/rename'
    assert client.post(path, json={'from': '安装', 'to': '   '}).status_code == 422
    assert snapshot(client, pid)['rev'] == before['rev']
    response = client.post(path, json={'from': '安装', 'to': '调试'})
    assert response.status_code == 200, response.text
    assert response.json() == {'affected': 2, 'merged': True, 'rev': before['rev'] + 1}
    snap = snapshot(client, pid)
    assert len(snap['work']) == 3 and {row['stage'] for row in snap['work']} == {'调试'}
    assert db.get(WorkItem, deleted['id']).stage == '安装'
    logs = [row for row in client.get('/api/history', params={'project_id': pid}).json() if row['field'] == 'stage']
    assert len(logs) == 2 and {log['row_id'] for log in logs} == {first['id'], second['id']}
    assert all(log['old_value'] == '安装' and log['new_value'] == '调试' for log in logs)
    assert client.post(path, json={'from': '调试', 'to': '调试'}).json()['affected'] == 0
    assert snapshot(client, pid)['rev'] == before['rev'] + 1


def test_overview_issues_move_between_open_and_closed_lists(client):
    pid = project(client)
    issue = create(client, pid, 'issues', description='确认接线', responsible_party='电气组')
    detail = {'id': issue['id'], 'label': issue['description'], 'responsible_party': '电气组'}
    for old, new in [(False, True), (True, False)]:
        assert patch(client, pid, 'issues', issue['id'], 'is_closed', old, new).status_code == 200
        row = next(row for row in client.get('/api/overview').json()['projects'] if row['id'] == pid)
        assert row['closed_issues'] == ([detail] if new else [])
        assert row['details']['issues'] == ([] if new else [detail])
        assert row['gaps']['issues'] == (0 if new else 1)
