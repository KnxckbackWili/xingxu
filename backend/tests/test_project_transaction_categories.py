"""Project transaction categories preserve CAS, record ownership and permissions."""
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app


def checked(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def project(client, **values):
    return checked(client.post('/api/projects', json={'name': '分类测试', **values}), 201)['id']


def snapshot(client, pid):
    return checked(client.get(f'/api/projects/{pid}'))


def create(client, pid, kind, **values):
    return checked(client.post(f'/api/projects/{pid}/{kind}', json={
        'id': str(uuid4()), 'name': '现场事务', **values}), 201)


def category_patch(kind, before, after):
    fields = ['stage', 'chapter'] if kind == 'work' else ['chapter']
    return {field: {'from': before, 'to': after} for field in fields}


@pytest.mark.parametrize('kind', ['work', 'steps'])
def test_employee_can_create_and_move_transaction_category(client, employee_client, employee, kind):
    pid = project(client)
    values = {'chapter': ' 准备 '}
    if kind == 'work':
        values['stage'] = ' 准备 '
    row = create(employee_client, pid, kind, **values)
    assert row['chapter'] == '准备' and row['number'] == ''
    assert row['created_by'] == employee.id
    before = snapshot(client, pid)
    path = f'/api/projects/{pid}/{kind}/{row["id"]}'
    result = checked(employee_client.patch(path, json=category_patch(kind, '准备', '现场实施')))
    assert result['chapter'] == '现场实施'
    if kind == 'work':
        assert result['stage'] == '现场实施'
    after = snapshot(client, pid)
    assert after['rev'] == before['rev'] + 1
    assert len(after[kind]) == 1 and after[kind][0]['id'] == row['id']
    logs = checked(client.get('/api/history', params={'project_id': pid}))
    updates = [log for log in logs if log['row_id'] == row['id'] and log['action'] == 'update']
    assert {log['field'] for log in updates} == set(category_patch(kind, '准备', '现场实施'))
    assert all(log['old_value'] == '准备' and log['new_value'] == '现场实施' for log in updates)
    assert all(log['user_id'] == employee.id for log in updates)
    checked(employee_client.patch(path, json=category_patch(kind, '现场实施', '现场实施')))
    assert snapshot(client, pid)['rev'] == after['rev']
    assert checked(client.get('/api/history', params={'project_id': pid})) == logs


@pytest.mark.parametrize('kind', ['work', 'steps'])
def test_category_conflict_rejects_entire_transaction_without_audit_or_revision(client, employee_client, kind):
    pid = project(client)
    row = create(client, pid, kind, chapter='准备', **({'stage': '准备'} if kind == 'work' else {}))
    path = f'/api/projects/{pid}/{kind}/{row["id"]}'
    checked(employee_client.patch(path, json={'chapter': {'from': '准备', 'to': '同事分类'}}))
    before = snapshot(client, pid)
    logs = checked(client.get('/api/history', params={'project_id': pid}))
    payload = {'name': {'from': row['name'], 'to': '不得部分保存'}, **category_patch(kind, '准备', '我的分类')}
    response = client.patch(path, json=payload)
    assert response.status_code == 409, response.text
    assert response.json()['detail']['field'] == 'chapter'
    assert response.json()['detail']['current'] == '同事分类'
    assert response.json()['detail']['changed_by'] == '测试员工'
    after = snapshot(client, pid)
    assert after == before
    assert checked(client.get('/api/history', params={'project_id': pid})) == logs


@pytest.mark.parametrize('kind', ['work', 'steps'])
def test_category_limits_and_protected_fields(client, kind):
    pid = project(client)
    row = create(client, pid, kind, chapter='分' * 500)
    path = f'/api/projects/{pid}/{kind}/{row["id"]}'
    assert len(row['chapter']) == 500
    before = snapshot(client, pid)
    invalid = [{'chapter': '分' * 501}, {'chapter': None}, {'chapter': 1},
               {'number': '1.2'}, {'work_id': str(uuid4())}, {'step_id': str(uuid4())}]
    if kind == 'steps':
        invalid.append({'stage': '禁止新增字段'})
    else:
        invalid.append({'stage': '分' * 201})
    for values in invalid:
        response = client.post(f'/api/projects/{pid}/{kind}', json={'name': '不能新建', **values})
        assert response.status_code == 422, response.text
        response = client.patch(path, json={
            'name': {'from': row['name'], 'to': '不能部分保存'},
            **{field: {'from': row.get(field), 'to': value} for field, value in values.items()},
        })
        assert response.status_code == 422, response.text
    assert snapshot(client, pid) == before
    changed = checked(client.patch(path, json={'chapter': {'from': row['chapter'], 'to': '  '}}))
    assert changed['chapter'] == ''
    changed = checked(client.patch(path, json={'chapter': {'from': '', 'to': '新' * 500}}))
    assert changed['chapter'] == '新' * 500


@pytest.mark.parametrize('kind', ['work', 'steps'])
def test_reclassification_keeps_template_documents_purchases_and_files_with_original_owner(client, kind):
    tid = checked(client.post('/api/templates', json={'name': '关联测试模板'}))['id']
    asset = checked(client.post(f'/api/templates/{tid}/assets', files={
        'file': ('手册.pdf', b'%PDF-1.4\nmanual', 'application/pdf')}))
    group = checked(client.post(f'/api/templates/{tid}/rows', json={'kind': 'chapter', 'name': '准备'}))
    checked(client.post(f'/api/templates/{tid}/rows', json={
        'kind': 'work', 'name': '调试', 'parent_id': group['id'], 'per_vehicle': kind == 'steps',
        'reference_docs': [{'name': '手册', 'asset_id': asset['id']}],
        'files': [{'name': '验收记录', 'scope': 'project', 'required': True}],
        'purchases': [{'name': '工具', 'quantity': 2}],
    }))
    pid = project(client, template_id=tid, vehicle_count=1)
    template_before = checked(client.get(f'/api/templates/{tid}'))
    before = snapshot(client, pid)
    row = before[kind][0]
    owner_field = 'work_id' if kind == 'work' else 'step_id'
    assert before['documents'] and before['items']
    assert all(record[owner_field] == row['id'] for record in before['documents'] + before['items'])
    values = {'chapter': {'from': row['chapter'], 'to': '现场调试'}}
    if kind == 'work':
        values['stage'] = {'from': row['stage'], 'to': '现场调试'}
    checked(client.patch(f'/api/projects/{pid}/{kind}/{row["id"]}', json=values))
    after = snapshot(client, pid)
    assert after[kind][0]['number'] == row['number']
    assert after[kind][0]['reference_docs'] == row['reference_docs']
    for records in ['documents', 'items', 'files', 'marks']:
        assert after[records] == before[records]
    fid = row['reference_docs'][0]['file_id']
    downloaded = client.get(f'/api/files/{fid}')
    assert downloaded.status_code == 200 and downloaded.content == b'%PDF-1.4\nmanual'
    assert checked(client.get(f'/api/templates/{tid}')) == template_before


@pytest.mark.parametrize('kind', ['work', 'steps'])
def test_category_uses_existing_authentication_and_project_scope(client, employee_client, employee, kind):
    pid, other_pid = project(client), project(client)
    row = create(client, pid, kind, chapter='准备')
    path = f'/api/projects/{pid}/{kind}/{row["id"]}'
    payload = {'chapter': {'from': '准备', 'to': '现场'}}
    assert employee_client.patch(f'/api/projects/{other_pid}/{kind}/{row["id"]}', json=payload).status_code == 404
    with TestClient(app) as anonymous:
        assert anonymous.post(f'/api/projects/{pid}/{kind}', json={'name': '禁止', 'chapter': '现场'}).status_code == 401
        assert anonymous.patch(path, json=payload).status_code == 401
    checked(client.patch(f'/api/users/{employee.id}', json={'is_active': False}))
    assert employee_client.patch(path, json=payload).status_code == 401
    assert employee_client.post(f'/api/projects/{pid}/{kind}', json={'name': '禁止', 'chapter': '现场'}).status_code == 401
    assert snapshot(client, pid)[kind][0]['chapter'] == '准备'
