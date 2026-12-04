from io import BytesIO
from uuid import uuid4
from datetime import timedelta

import pytest
from openpyxl import load_workbook

from app.services.excel_io import workbook_bytes, SCHEMAS, LIFECYCLE
from app.models import File, Template, TemplateRow, Vehicle, VehicleRecord, ChangeLog
from app.time_utils import utcnow


def checked(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


@pytest.fixture
def pid(client):
    return checked(client.post('/api/projects', json={'name': '导入测试项目'}), 201)['id']


def excel(client, pid, kind, rows, preview=True, **params):
    columns = LIFECYCLE if kind == 'lifecycle' else SCHEMAS[kind]
    data = workbook_bytes([('数据', columns, rows)])
    return client.post(f'/api/projects/{pid}/import/{kind}', params={'preview': int(preview), **params}, files={'file': ('测试.xlsx', data)})


def add(client, pid, kind, **values):
    return checked(client.post(f'/api/projects/{pid}/{kind}', json={'id': str(uuid4()), **values}), 201)


def test_six_sheets_and_formula_as_literal(client, pid):
    add(client, pid, 'items', name='=HYPERLINK("https://example.com")', quantity=2)
    add(client, pid, 'issues', description='现场电源', responsible_party='现场电气施工组')
    result = client.get(f'/api/projects/{pid}/export.xlsx')
    assert result.status_code == 200
    wb = load_workbook(BytesIO(result.content))
    assert wb.sheetnames == ['车辆', '车辆记录', '工作', '问题', '资料', '物品']
    header, issue = wb['问题'].values
    assert issue[header.index('责任方')] == '现场电气施工组'
    assert wb['物品']['A2'].data_type == 's'
    assert wb['物品']['A2'].value.startswith('=HYPERLINK')


@pytest.mark.parametrize('kind,rows', [
    ('vehicles', [{'vehicle_no': 'A001', 'model': '自定义车型', 'fleet_no': '一号'}]),
    ('work', [{'stage': '安装', 'name': '充电', 'done': True}]),
    ('documents', [{'name': '验收单', 'note': '扫描件'}]),
    ('items', [{'name': '扳手', 'quantity': 2.5, 'unit': '套', 'arrived': True}]),
])
def test_import_preview_then_confirm_and_roundtrip(client, pid, kind, rows):
    before = client.get(f'/api/projects/{pid}').json()
    preview = checked(excel(client, pid, kind, rows))
    assert preview['creates'] == 1 and not preview['errors']
    assert client.get(f'/api/projects/{pid}').json() == before
    checked(excel(client, pid, kind, rows, preview=False, expected_rev=preview['rev']))
    snapshot = checked(client.get(f'/api/projects/{pid}'))
    assert len(snapshot[kind]) == 1
    output = client.get(f'/api/projects/{pid}/export.xlsx?kind={kind}')
    result = checked(client.post(f'/api/projects/{pid}/import/{kind}?preview=1', files={'file': ('再导入.xlsx', output.content)}))
    assert result['creates'] == 0 and result['updates'] == 0


def test_lifecycle_dedup_blank_updates_and_export(client, pid, db):
    vehicle = add(client, pid, 'vehicles', vehicle_no='A001', model='已设型号')
    rows = [{'vehicle_no': 'A001', 'model': '不能覆盖', 'fleet_no': '01', 'category': '维修', 'content': '更换轮组', 'recorded_by_name': '张师傅', 'recorded_on': '2026.5.23'},
            {'vehicle_no': 'B002', 'model': '新车型', 'category': '保养', 'content': '润滑', 'recorded_by_name': '李师傅', 'recorded_on': '2026-06-01'}]
    preview = checked(excel(client, pid, 'lifecycle', rows))
    assert (preview['creates'], preview['updates'], preview['records']) == (1, 1, 2)
    checked(excel(client, pid, 'lifecycle', rows, preview=False, add_models=True))
    snapshot = checked(client.get(f'/api/projects/{pid}'))
    first = next(v for v in snapshot['vehicles'] if v['id'] == vehicle['id'])
    assert first['model'] == '已设型号' and first['fleet_no'] == '01'
    assert len(snapshot['vehicle_records']) == 2
    again = checked(excel(client, pid, 'lifecycle', rows))
    assert (again['creates'], again['updates'], again['records']) == (0, 0, 0)
    response = client.get(f'/api/projects/{pid}/lifecycle.xlsx')
    wb = load_workbook(BytesIO(response.content))
    assert wb.active.max_column == 12
    exported = {r[5].value: [c.value for c in r] for r in list(wb.active.rows)[1:]}
    assert exported['A001'][11] == '2026.5.23'
    assert exported['A001'][10] == '张师傅'
    result = checked(client.post(f'/api/projects/{pid}/import/lifecycle?preview=1', files={'file': ('生命周期.xlsx', response.content)}))
    assert result['records'] == 0 and result['creates'] == 0


def test_import_all_or_nothing_errors_and_revision(client, pid):
    rows = [{'name': '正常', 'quantity': 2}, {'name': '错误', 'quantity': -3}]
    result = checked(excel(client, pid, 'items', rows))
    assert len(result['errors']) == 1
    assert excel(client, pid, 'items', rows, preview=False).status_code == 422
    assert checked(client.get(f'/api/projects/{pid}'))['items'] == []
    preview = checked(excel(client, pid, 'items', rows[:1]))
    add(client, pid, 'work', name='并发修改')
    assert excel(client, pid, 'items', rows[:1], preview=False, expected_rev=preview['rev']).status_code == 409


def test_reject_excel_formula_corrupt_file_and_limit(client, pid):
    from openpyxl import Workbook
    wb = Workbook()
    wb.active.append(['名称', '数量'])
    wb.active.append(['公式行', '=1+1'])
    out = BytesIO(); wb.save(out)
    result = checked(client.post(f'/api/projects/{pid}/import/items?preview=1', files={'file': ('危险.xlsx', out.getvalue())}))
    assert result['errors']
    assert client.post(f'/api/projects/{pid}/import/items', files={'file': ('不是真表.xlsx', b'garbage')}).status_code == 422
    from zipfile import ZipFile
    malformed = BytesIO()
    with ZipFile(malformed, 'w') as archive:
        archive.writestr('[Content_Types].xml', '<bad')
    assert client.post(f'/api/projects/{pid}/import/items', files={'file': ('损坏.xlsx', malformed.getvalue())}).status_code == 422


def upload(client, pid, data=b'%PDF-1.4\n%%EOF', name='记录.pdf', kind='other', owner=''):
    return client.post(f'/api/projects/{pid}/files', data={'owner_kind': kind, 'owner_id': owner}, files={'file': (name, data, 'application/pdf')})


def test_file_upload_download_preview_delete_restore_and_gap(client, pid):
    document = add(client, pid, 'documents', name='验收单')
    row = checked(upload(client, pid, kind='document', owner=document['id']))
    assert row['mime'] == 'application/pdf' and 'storage_path' not in row
    assert client.get(f'/api/files/{row["id"]}').headers['content-disposition'].startswith('attachment')
    assert client.get(f'/api/files/{row["id"]}?preview=1').headers['content-disposition'].startswith('inline')
    project = next(p for p in client.get('/api/overview').json()['projects'] if p['id'] == pid)
    assert project['gaps']['documents'] == 0
    checked(client.delete(f'/api/files/{row["id"]}'))
    assert client.get(f'/api/files/{row["id"]}').status_code == 404
    checked(client.post(f'/api/files/{row["id"]}/restore'))
    assert client.get(f'/api/files/{row["id"]}').status_code == 200


def test_file_scope_safety_size_and_no_partial(client, pid, monkeypatch, db):
    from app import config
    other = checked(client.post('/api/projects', json={'name': '别的项目'}), 201)['id']
    document = add(client, other, 'documents', name='其他资料')
    assert upload(client, pid, kind='document', owner=document['id']).status_code == 404
    assert upload(client, pid, name='unsafe.html').status_code == 400
    assert upload(client, pid, data=b'').status_code == 400
    monkeypatch.setattr(config, 'MAX_UPLOAD_MB', 1)
    assert upload(client, pid, data=b'x' * (1024 * 1024 + 1)).status_code == 413
    assert db.query(File).count() == 0
    row = checked(upload(client, pid, data=b'<html>bad</html>', name='fake.jpg'))
    assert row['mime'] == 'application/octet-stream'
    assert client.get(f'/api/files/{row["id"]}?preview=1').headers['content-disposition'].startswith('attachment')


def test_file_deleted_owner_project_and_expiry(client, pid, db):
    doc = add(client, pid, 'documents', name='资料')
    row = checked(upload(client, pid, kind='document', owner=doc['id']))
    checked(client.delete(f'/api/projects/{pid}/documents/{doc["id"]}'))
    assert client.get(f'/api/files/{row["id"]}').status_code == 404
    checked(client.post(f'/api/projects/{pid}/documents/{doc["id"]}/restore'))
    assert client.get(f'/api/files/{row["id"]}').status_code == 200
    file = db.get(File, row['id']); file.deleted_at = utcnow() - timedelta(days=31); db.commit()
    assert client.post(f'/api/files/{row["id"]}/restore').status_code == 410


def test_template_crud_copy_independence_excel_and_history(client, employee_client, pid):
    t = checked(employee_client.post('/api/templates', json={'name': '员工创建模板'}))
    for kind, name in [('step', '调试'), ('work', '现场安装'), ('document', '验收报告'), ('item', '工具')]:
        checked(employee_client.post(f'/api/templates/{t["id"]}/rows', json={'kind': kind, 'name': name, 'stage': '实施'}))
    project = checked(client.post('/api/projects', json={'name': '从模板创建', 'template_id': t['id'], 'vehicle_count': 2}), 201)
    copy = checked(client.post(f'/api/templates/{t["id"]}/copy'))
    assert len(copy['rows']) == 4 and copy['id'] != t['id']
    row = copy['rows'][0]
    checked(client.patch(f'/api/templates/{copy["id"]}/rows/{row["id"]}', json={'name': {'from': row['name'], 'to': '修改副本'}}))
    assert checked(client.get(f'/api/templates/{t["id"]}'))['rows'][0]['name'] != '修改副本'
    source = checked(client.get(f'/api/templates/{t["id"]}'))['rows'][0]
    checked(client.delete(f'/api/templates/{t["id"]}/rows/{source["id"]}'))
    snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
    assert len(snapshot['steps']) == 1 and len(snapshot['work']) == 1 and len(snapshot['vehicles']) == 2
    checked(client.post(f'/api/templates/{t["id"]}/rows/{source["id"]}/restore'))
    data = client.get(f'/api/templates/{t["id"]}/export.xlsx').content
    preview = checked(client.post('/api/templates/import?preview=1', files={'file': ('模板.xlsx', data)}))
    assert preview['creates'] == 4 and not preview['errors']
    imported = checked(client.post('/api/templates/import?preview=0', files={'file': ('模板.xlsx', data)}))
    assert len(imported['rows']) == 4
    checked(client.delete(f'/api/templates/{t["id"]}'))
    assert client.get(f'/api/templates/{t["id"]}').status_code == 404
    checked(client.post(f'/api/templates/{t["id"]}/restore'))


def test_template_cell_conflict_and_row_ownership(client):
    t = checked(client.post('/api/templates', json={'name': '并发模板'}))
    url = f'/api/templates/{t["id"]}'
    checked(client.patch(url, json={'name': {'from': '并发模板', 'to': '甲修改'}}))
    assert client.patch(url, json={'name': {'from': '并发模板', 'to': '乙修改'}}).status_code == 409
    t2 = checked(client.post('/api/templates', json={'name': '其他模板'}))
    row = checked(client.post(f'/api/templates/{t2["id"]}/rows', json={'name': '不属于此模板', 'kind': 'work'}))
    assert client.delete(f'{url}/rows/{row["id"]}').status_code == 404
    assert client.put(f'{url}/rows/order', json={'ids': [{}]}).status_code == 422


def test_template_zero_quantity_roundtrip(client):
    from app.routers.templates import KINDS, COLS
    data = workbook_bytes([(title, COLS[kind], [{'name': '零数量物品', 'quantity': 0}] if kind == 'item' else []) for kind, title in KINDS.items()])
    imported = checked(client.post('/api/templates/import?preview=0', files={'file': ('零数量模板.xlsx', data)}))
    assert imported['rows'][0]['quantity'] == 0


def test_export_includes_vehicle_progress_and_operator(client, pid):
    vehicle = add(client, pid, 'vehicles', vehicle_no='A-1')
    step = add(client, pid, 'steps', name='安装')
    checked(client.put(f'/api/projects/{pid}/vehicles/{vehicle["id"]}/steps/{step["id"]}', json={'done': True}))
    wb = load_workbook(BytesIO(client.get(f'/api/projects/{pid}/export.xlsx?kind=vehicles').content))
    cells = dict(zip([c.value for c in wb.active[1]], [c.value for c in wb.active[2]]))
    assert cells['安装 · 已做'] == '是'
    assert cells['安装 · 操作者'] == '管理员'
    assert cells['安装 · 操作时间'].endswith('Z')


def test_delete_items_created_by_one_excel_import(client, employee_client, pid):
    existing = add(client, pid, 'items', name='已有工具', quantity=1)
    rows = [{'name': '已有工具', 'quantity': 3}, {'name': '螺丝', 'quantity': 2},
            {'name': '螺丝', 'quantity': 4}, {'name': '手套', 'quantity': 1}]
    preview = checked(excel(employee_client, pid, 'items', rows))
    assert preview['creates'] == 2 and 'created_items' not in preview
    result = checked(excel(employee_client, pid, 'items', rows, preview=False, expected_rev=preview['rev']))
    snap = checked(client.get(f'/api/projects/{pid}'))
    created = result['created_items']
    assert {item['id']: item['updated_at'] for item in created} == {
        item['id']: item['updated_at'] for item in snap['items'] if item['id'] != existing['id']}
    url = f'/api/projects/{pid}/items/batch-delete'
    response = checked(employee_client.post(url, json={'items': created}))
    assert response == {'affected': 2, 'rev': snap['rev'] + 1}
    assert checked(employee_client.post(url, json={'items': created})) == {'affected': 0, 'rev': response['rev']}
    remaining = checked(client.get(f'/api/projects/{pid}'))['items']
    assert [(item['id'], item['quantity']) for item in remaining] == [(existing['id'], 3)]
    history = checked(client.get('/api/history', params={'project_id': pid}))
    assert {entry['row_id'] for entry in history if entry['action'] == 'delete' and entry['kind'] == 'items'} == {
        item['id'] for item in created}
    restored = checked(employee_client.post(f'/api/projects/{pid}/items/{created[0]["id"]}/restore'))
    assert restored['name'] == '螺丝' and restored['quantity'] == 4
    assert employee_client.post(url, json={'items': created}).status_code == 409


def test_items_excel_final_arrival_and_undo(client, pid):
    existing = add(client, pid, 'items', name='原有物品', quantity=2)
    rows = [
        {'name': '原有物品', 'quantity': 2, 'arrived': True},
        {'name': '米尺', 'quantity': 8, 'arrived': True},
        {'name': '米尺', 'quantity': 3.5, 'arrived': True},
        {'name': '螺丝', 'quantity': 10, 'arrived': True},
        {'name': '螺丝', 'quantity': 10, 'arrived': False},
    ]
    url = f'/api/projects/{pid}'
    original = checked(client.get(url))
    preview = checked(excel(client, pid, 'items', rows))
    assert checked(client.get(url)) == original
    result = checked(excel(client, pid, 'items', rows, preview=False, expected_rev=preview['rev']))
    snap = checked(client.get(url))
    assert {r['name']: r['stock_quantity'] for r in snap['items']} == {'原有物品': 2, '米尺': 3.5, '螺丝': 0}
    assert {r['item_id']: r['quantity'] for r in snap['item_movements']} == {
        r['id']: r['quantity'] for r in snap['items'] if r['arrived']}
    verified = [{'name': row['name'], 'quantity': row['quantity'], 'arrived': row['arrived']} for row in snap['items']]
    checked(excel(client, pid, 'items', verified, preview=False))
    repeated = checked(client.get(url))
    for field in ('items', 'item_movements', 'rev'):
        assert repeated[field] == snap[field]

    assert checked(client.post(url + '/items/batch-delete', json={'items': result['created_items']}))['affected'] == 2
    remaining = checked(client.get(url))
    assert [r['id'] for r in remaining['items']] == [existing['id']]
    tape = next(r for r in snap['items'] if r['name'] == '米尺')
    checked(client.post(url + f'/items/{tape["id"]}/restore'))
    restored = checked(client.get(url))
    assert [r['id'] for r in restored['item_movements']] == [r['id'] for r in snap['item_movements']]
    checked(client.post(url + f'/items/{tape["id"]}/movements', json={
        'movement_type': 'borrow', 'quantity': 1, 'handler': '现场同事', 'to_location': '一号工位',
    }), 201)
    current = next(r for r in checked(client.get(url))['items'] if r['id'] == tape['id'])
    assert client.post(url + '/items/batch-delete', json={
        'items': [{'id': current['id'], 'updated_at': current['updated_at']}],
    }).status_code == 409
