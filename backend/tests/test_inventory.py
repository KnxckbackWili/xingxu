"""Inventory balances, linked returns, immutable history and retry safety."""
from io import BytesIO
from uuid import uuid4

import pytest
from openpyxl import load_workbook


def setup_item(client, **values):
    response = client.post('/api/projects', json={'name': '现场流转测试'})
    assert response.status_code == 201, response.text
    pid = response.json()['id']
    response = client.post(f'/api/projects/{pid}/items', json={'name': '工具箱', 'quantity': 10, 'location': '现场库房', **values})
    assert response.status_code == 201, response.text
    return pid, response.json()['id']


def record(client, pid, iid, kind, quantity=1, **values):
    return client.post(f'/api/projects/{pid}/items/{iid}/movements', json={
        'id': str(uuid4()), 'movement_type': kind, 'quantity': quantity, **values})


def snapshot(client, pid):
    response = client.get(f'/api/projects/{pid}')
    assert response.status_code == 200, response.text
    return response.json()


def stock(client, pid):
    row = snapshot(client, pid)['items'][0]
    return row['stock_quantity'], row['borrowed_quantity']


def test_receipt_borrow_partial_return_and_issue_preserve_demand(client):
    pid, iid = setup_item(client, ownership='client', custodian='现场保管员')
    assert record(client, pid, iid, 'receive', 10, handler='现场保管员').status_code == 201
    assert record(client, pid, iid, 'borrow', 4, handler='张工', to_location='二号线').status_code == 201
    snap = snapshot(client, pid)
    loan = next(row for row in snap['item_movements'] if row['movement_type'] == 'borrow')
    assert (loan['outstanding_quantity'], loan['returned_quantity']) == (4, 0)
    assert record(client, pid, iid, 'return', 1.5, loan_id=loan['id']).status_code == 201
    assert record(client, pid, iid, 'issue', 2, handler='李工', to_location='调试工位').status_code == 201
    row = snapshot(client, pid)['items'][0]
    assert row['quantity'] == 10 and row['arrived'] is False
    assert (row['stock_quantity'], row['borrowed_quantity']) == (5.5, 2.5)
    assert row['location'] == '现场库房' and row['custodian'] == '现场保管员'
    assert row['ownership'] == 'client'
    loans = [row for row in snapshot(client, pid)['item_movements'] if row['movement_type'] == 'borrow']
    assert loans[0]['outstanding_quantity'] == 2.5
    assert record(client, pid, iid, 'return', 2.5, loan_id=loan['id']).status_code == 201
    assert stock(client, pid) == (8, 0)
    histories = client.get('/api/history', params={'project_id': pid}).json()
    assert len([row for row in histories if row['kind'] == 'item-movements']) == 5
    assert all(row['row_label'] == '工具箱' for row in histories if row['kind'] == 'item-movements')


def test_return_cannot_exceed_specific_loan_or_use_another_item(client):
    pid, iid = setup_item(client)
    record(client, pid, iid, 'receive', 10)
    first = record(client, pid, iid, 'borrow', 2, handler='张工', to_location='A区').json()['movement']
    second = record(client, pid, iid, 'borrow', 5, handler='李工', to_location='B区').json()['movement']
    record(client, pid, iid, 'return', 1, loan_id=first['id'])
    before = snapshot(client, pid)
    assert record(client, pid, iid, 'return', 2, loan_id=first['id']).status_code == 422
    assert record(client, pid, iid, 'return', 1).status_code == 422
    other_pid, other_iid = setup_item(client)
    assert record(client, other_pid, other_iid, 'return', 1, loan_id=second['id']).status_code == 422
    assert snapshot(client, pid) == before


def test_stock_and_loan_write_are_atomic_and_cannot_overdraw(client):
    pid, iid = setup_item(client)
    assert record(client, pid, iid, 'borrow', 1, handler='张工', to_location='工位').status_code == 422
    assert snapshot(client, pid)['item_movements'] == []
    record(client, pid, iid, 'receive', 0.3)
    assert record(client, pid, iid, 'consume', 0.1).status_code == 201
    assert record(client, pid, iid, 'consume', 0.2).status_code == 201
    assert stock(client, pid) == (0, 0)
    before = snapshot(client, pid)
    assert record(client, pid, iid, 'issue', 0.1, handler='张工', to_location='工位').status_code == 422
    assert snapshot(client, pid) == before


def test_stock_initialization_adjustment_and_read_only_balances(client):
    pid, iid = setup_item(client)
    assert record(client, pid, iid, 'adjust', quantity_after=6).status_code == 422
    assert record(client, pid, iid, 'adjust', quantity_after=6, note='现场已有工具盘点').status_code == 201
    assert stock(client, pid) == (6, 0)
    assert record(client, pid, iid, 'adjust', quantity_after=0, note='修正初始盘点').status_code == 201
    for field in ['stock_quantity', 'borrowed_quantity']:
        assert client.patch(f'/api/projects/{pid}/items/{iid}', json={field: {'from': 0, 'to': 100}}).status_code == 422
        assert client.post(f'/api/projects/{pid}/items', json={'name': '非法库存', field: 100}).status_code == 422
    assert stock(client, pid) == (0, 0)


def test_edit_stock_from_ledger_detects_changes_and_preserves_loans(client, employee_client):
    pid, iid = setup_item(client)
    path = f'/api/projects/{pid}/items/{iid}/movements'
    assert record(client, pid, iid, 'receive', 10).status_code == 201
    edit = {'id': str(uuid4()), 'movement_type': 'adjust', 'expected_stock_quantity': 10,
            'quantity_after': 5.5, 'note': '物品台账修改现场库存'}
    assert record(employee_client, pid, iid, 'borrow', 3, handler='张工', to_location='A区').status_code == 201
    before = snapshot(client, pid)
    conflict = client.post(path, json=edit)
    assert conflict.status_code == 409
    detail = conflict.json()['detail']
    assert (detail['field'], detail['current'], detail['changed_by']) == ('stock_quantity', 7, '测试员工')
    assert snapshot(client, pid) == before

    edit['expected_stock_quantity'] = detail['current']
    saved = client.post(path, json=edit)
    assert saved.status_code == 201 and saved.json()['accepted'] is True
    assert stock(client, pid) == (5.5, 3)
    assert saved.json()['rev'] == before['rev'] + 1
    assert saved.json()['movement']['note'] == edit['note']
    assert record(employee_client, pid, iid, 'receive', 1).status_code == 201
    before_retry = snapshot(client, pid)
    retry = client.post(path, json=edit)
    assert retry.status_code == 201 and retry.json()['accepted'] is False
    assert snapshot(client, pid) == before_retry
    assert stock(client, pid) == (6.5, 3)
    cleared = client.post(path, json={**edit, 'id': str(uuid4()), 'expected_stock_quantity': 6.5, 'quantity_after': 0})
    assert cleared.status_code == 201
    row = cleared.json()['item']
    assert (row['stock_quantity'], row['borrowed_quantity'], row['quantity']) == (0, 3, 10)
    logs = client.get('/api/history', params={'project_id': pid}).json()
    adjustment = next(log['new_value'] for log in logs if log['row_id'] == edit['id'])
    assert (adjustment['balance_before'], adjustment['balance_after']) == (7, 5.5)


def test_transfers_preserve_borrower_destination_and_require_full_stock(client):
    pid, iid = setup_item(client)
    record(client, pid, iid, 'receive', 10)
    loan = record(client, pid, iid, 'borrow', 3, handler='张工', to_location='A工位').json()['movement']
    assert record(client, pid, iid, 'transfer', 2, to_location='B库房').status_code == 422
    assert record(client, pid, iid, 'transfer', 7, to_location='B库房', handler='王工').status_code == 201
    row = snapshot(client, pid)['items'][0]
    assert row['location'] == 'B库房' and row['custodian'] == '王工'
    assert record(client, pid, iid, 'receive', 1, to_location='C库房').status_code == 422
    assert record(client, pid, iid, 'return', 3, loan_id=loan['id']).status_code == 201
    history = snapshot(client, pid)['item_movements']
    assert next(row for row in history if row['id'] == loan['id'])['to_location'] == 'A工位'
    returned = next(row for row in history if row['movement_type'] == 'return')
    assert (returned['from_location'], returned['to_location'], returned['handler']) == ('A工位', 'B库房', '张工')
    assert stock(client, pid) == (10, 0)


def test_identical_retry_does_not_duplicate_ledger_and_changed_retry_conflicts(client):
    pid, iid = setup_item(client)
    identifier = str(uuid4())
    body = {'id': identifier, 'movement_type': 'receive', 'quantity': 5, 'to_location': '', 'handler': '', 'note': ''}
    path = f'/api/projects/{pid}/items/{iid}/movements'
    first = client.post(path, json=body)
    assert first.status_code == 201 and first.json()['accepted'] is True
    before = snapshot(client, pid)
    repeated = client.post(path, json=body)
    assert repeated.status_code == 201 and repeated.json()['accepted'] is False
    assert snapshot(client, pid) == before
    assert client.post(path, json={**body, 'quantity': 4}).status_code == 409
    assert client.post(path, json={**body, 'note': '不同备注'}).status_code == 409
    other_pid, other_iid = setup_item(client)
    assert client.post(f'/api/projects/{other_pid}/items/{other_iid}/movements', json=body).status_code == 409
    assert stock(client, pid) == (5, 0)


def test_immutable_history_follows_item_soft_delete_restore(client):
    pid, iid = setup_item(client)
    movement = record(client, pid, iid, 'receive', 2).json()['movement']
    path = f'/api/projects/{pid}/items/{iid}/movements/{movement["id"]}'
    assert client.patch(path, json={'quantity': 8}).status_code in (404, 405)
    assert client.delete(path).status_code in (404, 405)
    assert client.delete(f'/api/projects/{pid}/items/{iid}').status_code == 200
    assert snapshot(client, pid)['item_movements'] == []
    assert record(client, pid, iid, 'receive', 2).status_code == 404
    assert client.post(f'/api/projects/{pid}/items/{iid}/restore').status_code == 200
    assert len(snapshot(client, pid)['item_movements']) == 1
    assert stock(client, pid) == (2, 0)


@pytest.mark.parametrize('kind', ['borrow', 'issue', 'return_owner'])
def test_outgoing_people_and_destination_are_required(client, kind):
    pid, iid = setup_item(client)
    record(client, pid, iid, 'receive', 2)
    assert record(client, pid, iid, kind, 1, handler='张工').status_code == 422
    assert record(client, pid, iid, kind, 1, to_location='工位').status_code == 422
    assert record(client, pid, iid, kind, 1, handler='张工', to_location='工位').status_code == 201


@pytest.mark.parametrize('values', [
    {'quantity': True}, {'quantity': '2'}, {'quantity': -1}, {'quantity': 0},
    {'quantity': 1_000_000_001}, {'quantity': 1, 'loan_id': str(uuid4())},
    {'quantity': 1, 'quantity_after': 2}, {'quantity': 1, 'occurred_on': 'invalid'},
    {'quantity': 1, 'expected_stock_quantity': 0},
    {'movement_type': 'adjust', 'quantity_after': 2, 'note': '盘点', 'expected_stock_quantity': True},
])
def test_invalid_movement_does_not_change_revision(client, values):
    pid, iid = setup_item(client)
    before = snapshot(client, pid)
    response = record(client, pid, iid, 'receive', **values)
    assert response.status_code == 422, response.text
    assert snapshot(client, pid) == before


def test_employee_permissions_scope_and_safe_excel_export(client, employee_client):
    pid, iid = setup_item(client, name='=2+3')
    assert record(employee_client, pid, iid, 'receive', 3, note='=SUM(A1:A9)').status_code == 201
    other_pid, _ = setup_item(client)
    assert record(employee_client, other_pid, iid, 'receive', 1).status_code == 404
    history = employee_client.get(f'/api/projects/{pid}/items/{iid}/movements')
    assert history.status_code == 200
    assert history.json()[0]['created_by_name'] == '测试员工'
    response = employee_client.get(f'/api/projects/{pid}/item-movements/export.xlsx')
    assert response.status_code == 200
    workbook = load_workbook(BytesIO(response.content))
    sheet = workbook['物品流转记录']
    assert sheet.max_row == 2
    assert all(cell.data_type != 'f' for row in sheet for cell in row)
    assert '=2+3' in str(sheet.cell(2, 1).value)
    assert float(sheet.cell(2, 5).value) == 3


def test_concurrent_withdrawals_and_returns_cannot_spend_the_same_balance(client, employee_client):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    pid, iid = setup_item(client)
    record(client, pid, iid, 'receive', 1)
    barrier = Barrier(2)
    def borrow(api):
        barrier.wait()
        return record(api, pid, iid, 'borrow', 1, handler='借用人', to_location='工位')
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(borrow, [client, employee_client]))
    assert sorted(response.status_code for response in results) == [201, 422]
    assert stock(client, pid) == (0, 1)
    loan = next(row for row in snapshot(client, pid)['item_movements'] if row['movement_type'] == 'borrow')
    barrier = Barrier(2)
    def give_back(api):
        barrier.wait()
        return record(api, pid, iid, 'return', 1, loan_id=loan['id'])
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(give_back, [client, employee_client]))
    assert sorted(response.status_code for response in results) == [201, 422]
    assert stock(client, pid) == (1, 0)


def test_bulk_delete_validates_every_item_before_writing(client):
    pid, first = setup_item(client)
    other = client.post(f'/api/projects/{pid}/items', json={'name': '电池'}).json()
    def selection(item):
        return {'id': item['id'], 'updated_at': item['updated_at']}
    first_row = next(row for row in snapshot(client, pid)['items'] if row['id'] == first)
    selected = [selection(first_row), selection(other)]
    url = f'/api/projects/{pid}/items/batch-delete'
    assert client.post(url, json={'items': []}).status_code == 422
    assert client.post(url, json={'items': selected + selected}).status_code == 422
    foreign_project, _ = setup_item(client)
    foreign = selection(snapshot(client, foreign_project)['items'][0])
    assert client.post(url, json={'items': selected + [foreign]}).status_code == 404
    patch = {'note': {'from': '', 'to': '已核对型号'}}
    assert client.patch(f'/api/projects/{pid}/items/{other["id"]}', json=patch).status_code == 200
    before = snapshot(client, pid)
    assert client.post(url, json={'items': selected}).status_code == 409
    assert record(client, pid, other['id'], 'receive', 2).status_code == 201
    with_stock = snapshot(client, pid)
    response = client.post(url, json={'items': [selection(row) for row in with_stock['items']]})
    assert response.status_code == 409 and '流转' in response.json()['detail']
    assert snapshot(client, pid)['rev'] == with_stock['rev'] == before['rev'] + 1
    assert len(snapshot(client, pid)['items']) == 2
