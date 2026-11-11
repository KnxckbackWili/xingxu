"""章节、工作/资料/车辆统一编排的完整复制与并发契约。"""
from io import BytesIO

from openpyxl import load_workbook

from app.services.excel_io import workbook_bytes
from app.routers.templates import TREE_COLUMNS


def checked(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def template(client, name='章节模板'):
    return checked(client.post('/api/templates', json={'name': name}))


def add(client, tid, kind, name, **fields):
    return checked(client.post(f'/api/templates/{tid}/rows', json={'kind': kind, 'name': name, **fields}))


def update(client, tid, row, **fields):
    return client.patch(f'/api/templates/{tid}/rows/{row["id"]}', json={
        key: {'from': row[key], 'to': value} for key, value in fields.items()})


def tree(client, tid):
    return checked(client.get(f'/api/templates/{tid}'))['rows']


def test_chapters_compile_work_vehicle_documents_and_item_as_independent_project(client):
    tid = template(client)['id']
    root = add(client, tid, 'chapter', '实施', stage='现场实施')
    sub = add(client, tid, 'chapter', '到场准备', parent_id=root['id'])
    check = {'name': '安全激光检查', 'description': '现场验证停车距离', 'required': True, 'safety': True}
    normal = add(client, tid, 'work', '网络部署', parent_id=sub['id'], note='备份配置', checks=[check],
                 files=[{'name': '网络拓扑图', 'code': 'NET-1', 'template_no': 'F-01', 'note': '现场签字'}])
    vehicle = add(client, tid, 'work', '到场点检', parent_id=sub['id'], per_vehicle=True, checks=[check],
                  files=[{'name': '车辆点检表', 'scope': 'vehicle', 'required': False}])
    add(client, tid, 'item', '工具箱', parent_id=root['id'], quantity=0, spec='移动式', note='班组保管')
    project = checked(client.post('/api/projects', json={'name': '联动项目', 'template_id': tid, 'vehicle_count': 2}), 201)
    snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
    assert [row['name'] for row in snapshot['work']] == ['网络部署']
    assert [row['name'] for row in snapshot['steps']] == ['到场点检']
    work, step = snapshot['work'][0], snapshot['steps'][0]
    assert work['stage'] == '现场实施'
    assert work['chapter'] == '1 实施 / 1.1 到场准备'
    assert work['number'] == '1.1.1' and step['number'] == '1.1.2'
    assert work['checks'][0]['safety'] is True and step['checks'][0]['name'] == check['name']
    assert snapshot['items'][0]['quantity'] == 0 and snapshot['items'][0]['note'] == '班组保管'
    docs = snapshot['documents']
    assert len(docs) == 3
    project_doc = next(row for row in docs if row['scope'] == 'project')
    assert project_doc['work_id'] == work['id'] and project_doc['code'] == 'NET-1'
    assert project_doc['template_no'] == 'F-01' and project_doc['note'] == '现场签字'
    vehicle_docs = [row for row in docs if row['scope'] == 'vehicle']
    assert {row['vehicle_id'] for row in vehicle_docs} == {row['id'] for row in snapshot['vehicles']}
    assert all(row['step_id'] == step['id'] and not row['required'] for row in vehicle_docs)
    checked(update(client, tid, normal, name='模板已经修改', checks=[]))
    checked(update(client, tid, vehicle, files=[]))
    after = checked(client.get(f'/api/projects/{project["id"]}'))
    assert after['work'][0]['name'] == '网络部署' and len(after['documents']) == 3


def test_optional_selection_is_applied_and_invalid_selection_is_atomic(client):
    tid = template(client)['id']
    add(client, tid, 'work', '必选工作')
    optional = add(client, tid, 'work', '可选对接', optional=True, per_vehicle=True,
                   files=[{'name': '对接说明'}])
    for selection, step_count in [(None, 1), ([], 0), ([optional['id']], 1)]:
        payload = {'name': '选择模板项目', 'template_id': tid}
        if selection is not None:
            payload['optional_row_ids'] = selection
        project = checked(client.post('/api/projects', json=payload), 201)
        snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
        assert len(snapshot['steps']) == step_count
        assert len(snapshot['documents']) == step_count
        assert len(snapshot['work']) == 1
    for selection in [['missing'], [optional['id'], optional['id']], 'bad']:
        result = client.post('/api/projects', json={'name': '不应写入的项目', 'template_id': tid, 'optional_row_ids': selection})
        assert result.status_code == 422
    assert not any(row['name'] == '不应写入的项目' for row in client.get('/api/overview').json()['projects'])


def test_tree_rejects_cycles_and_cross_template_parent_but_accepts_work_parent(client):
    tid = template(client)['id']
    a = add(client, tid, 'chapter', '父章')
    b = add(client, tid, 'chapter', '子章', parent_id=a['id'])
    work = add(client, tid, 'work', '工作')
    foreign = add(client, template(client, '另一个模板')['id'], 'chapter', '外部章')
    assert update(client, tid, a, parent_id=b['id']).status_code == 422
    assert update(client, tid, a, parent_id=a['id']).status_code == 422
    assert update(client, tid, b, parent_id=foreign['id']).status_code == 422
    assert update(client, tid, a, kind='work').status_code == 200
    assert next(row for row in tree(client, tid) if row['id'] == b['id'])['parent_id'] == a['id']
    assert update(client, tid, b, parent_id=work['id']).status_code == 200
    assert next(row for row in tree(client, tid) if row['id'] == a['id'])['parent_id'] is None


def test_copy_remaps_tree_and_nested_ids_and_is_independent(client):
    tid = template(client)['id']
    chapter = add(client, tid, 'chapter', '准备')
    work = add(client, tid, 'work', '清点', parent_id=chapter['id'], checks=[{'name': '数量正确'}],
               files=[{'name': '清单'}])
    copy = checked(client.post(f'/api/templates/{tid}/copy'))
    a, b = copy['rows']
    assert a['id'] != chapter['id'] and b['parent_id'] == a['id']
    assert b['checks'][0]['id'] != work['checks'][0]['id']
    assert b['files'][0]['id'] != work['files'][0]['id']
    checked(update(client, copy['id'], b, name='副本修改'))
    assert tree(client, tid)[1]['name'] == '清点'


def test_delete_restore_chapter_does_not_restore_previously_deleted_child(client):
    tid = template(client)['id']
    a = add(client, tid, 'chapter', '实施')
    b = add(client, tid, 'chapter', '子章', parent_id=a['id'])
    old = add(client, tid, 'work', '此前已删', parent_id=b['id'])
    live = add(client, tid, 'work', '仍保留', parent_id=b['id'])
    checked(client.delete(f'/api/templates/{tid}/rows/{old["id"]}'))
    checked(client.delete(f'/api/templates/{tid}/rows/{a["id"]}'))
    assert tree(client, tid) == []
    assert client.post(f'/api/templates/{tid}/rows/{live["id"]}/restore').status_code == 409
    checked(client.post(f'/api/templates/{tid}/rows/{a["id"]}/restore'))
    assert {row['id'] for row in tree(client, tid)} == {a['id'], b['id'], live['id']}


def test_sibling_reorder_and_reparent_recalculate_numbers(client):
    tid = template(client)['id']
    a = add(client, tid, 'chapter', '甲')
    b = add(client, tid, 'chapter', '乙')
    a1 = add(client, tid, 'work', '甲一', parent_id=a['id'])
    a2 = add(client, tid, 'work', '甲二', parent_id=a['id'])
    assert client.put(f'/api/templates/{tid}/rows/order', json={'ids': [a1['id']]}).status_code == 409
    reordered = checked(client.put(f'/api/templates/{tid}/rows/order', json={'ids': [b['id'], a['id'], a2['id'], a1['id']]}))['rows']
    numbered = {row['name']: row['number'] for row in reordered}
    assert numbered == {'乙': '1', '甲': '2', '甲二': '2.1', '甲一': '2.2'}
    moved = checked(update(client, tid, a1, parent_id=b['id']))
    assert moved['number'] == '1.1' and moved['chapter'] == '1 乙'


def test_nested_edits_enforce_conflicts_and_validation(client):
    tid = template(client)['id']
    work = add(client, tid, 'work', '检查', checks=[{'name': '原检查'}])
    first = checked(update(client, tid, work, checks=[{'name': '新检查', 'required': False}]))
    assert first['checks'][0]['name'] == '新检查'
    assert update(client, tid, work, checks=[]).status_code == 409
    for fields in [{'checks': [{'name': ''}]}, {'files': [{'name': '文件', 'scope': 'invalid'}]},
                   {'per_vehicle': 'yes'}, {'files': [{'name': '文件', 'unknown': 1}]}]:
        assert client.post(f'/api/templates/{tid}/rows', json={'kind': 'work', 'name': '无效', **fields}).status_code == 422
    assert client.post(f'/api/templates/{tid}/rows', json={'kind': 'chapter', 'name': '无效章', 'optional': True}).status_code == 422


def test_chapter_excel_roundtrip_preserves_structure_checks_and_files(client):
    tid = template(client)['id']
    a = add(client, tid, 'chapter', '准备', note='章节说明')
    b = add(client, tid, 'chapter', '车辆', parent_id=a['id'], stage='实施')
    original = add(client, tid, 'work', '点检', parent_id=b['id'], optional=True, per_vehicle=True,
                   checks=[{'name': '停车检查', 'safety': True}], files=[{'name': '报告', 'scope': 'vehicle', 'code': 'A.1'}])
    data = client.get(f'/api/templates/{tid}/export.xlsx').content
    wb = load_workbook(BytesIO(data))
    assert '事项内容' in wb.sheetnames
    assert all(cell.data_type != 'f' for row in wb['事项内容'] for cell in row)
    preview = checked(client.post('/api/templates/import?preview=1', files={'file': ('章节.xlsx', data)}))
    assert preview['creates'] == 3 and not preview['errors']
    imported = checked(client.post('/api/templates/import?preview=0', files={'file': ('章节.xlsx', data)}))['rows']
    assert [row['number'] for row in imported] == ['1', '1.1', '1.1.1']
    assert imported[2]['parent_id'] == imported[1]['id']
    assert imported[2]['checks'] == original['checks'] and imported[2]['files'] == original['files']
    assert imported[2]['optional'] and imported[2]['per_vehicle']


def test_invalid_excel_hierarchy_fails_without_partial_template(client):
    data = workbook_bytes([('章节内容', TREE_COLUMNS, [
        {'number': '1', 'parent_number': '1.1', 'kind': 'chapter', 'name': '父章'},
        {'number': '1.1', 'parent_number': '1', 'kind': 'chapter', 'name': '子章'},
    ])])
    before = len(client.get('/api/templates').json())
    preview = checked(client.post('/api/templates/import?preview=1', files={'file': ('无效.xlsx', data)}))
    assert preview['errors']
    assert client.post('/api/templates/import?preview=0', files={'file': ('无效.xlsx', data)}).status_code == 422
    assert len(client.get('/api/templates').json()) == before


def test_vehicle_documents_follow_later_vehicle_creation_and_preserve_deleted_copies(client, db, admin):
    from app.models import Project, Vehicle, Document
    from app.services.template_tree import sync_vehicle_documents

    tid = template(client)['id']
    source = add(client, tid, 'work', '车辆验收', per_vehicle=True,
                 files=[{'name': '验收表', 'scope': 'vehicle', 'code': 'AC-1'}])
    project = checked(client.post('/api/projects', json={'name': '后补车辆', 'template_id': tid}), 201)
    assert checked(client.get(f'/api/projects/{project["id"]}'))['documents'] == []
    # Subsequent project copies use the stored rule, even after the source template changes.
    checked(update(client, tid, source, files=[]))
    vehicle = checked(client.post(f'/api/projects/{project["id"]}/vehicles', json={'vehicle_no': 'CAR-1'}), 201)
    snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
    document = snapshot['documents'][0]
    assert document['vehicle_id'] == vehicle['id'] and document['code'] == 'AC-1'
    assert document['name'] == '验收表 · CAR-1'
    checked(client.delete(f'/api/projects/{project["id"]}/documents/{document["id"]}'))
    db.expire_all()
    sync_vehicle_documents(db, db.get(Project, project['id']), db.get(Vehicle, vehicle['id']), admin)
    db.commit()
    assert db.query(Document).filter_by(vehicle_id=vehicle['id']).count() == 1
    assert checked(client.get(f'/api/projects/{project["id"]}'))['documents'] == []


def test_document_bundle_compiles_only_its_files(client):
    tid = template(client)['id']
    add(client, tid, 'document', '发车资料包', files=[{'name': '发货清单'}, {'name': '装箱单'}])
    add(client, tid, 'document', '旧版独立资料')
    project = checked(client.post('/api/projects', json={'name': '资料包项目', 'template_id': tid}), 201)
    documents = checked(client.get(f'/api/projects/{project["id"]}'))['documents']
    assert [row['name'] for row in documents] == ['发货清单', '装箱单', '旧版独立资料']


def test_per_vehicle_files_hide_restore_and_expire_with_the_vehicle(client, db):
    from datetime import timedelta
    from app import config
    from app.models import Document, File, Vehicle
    from app.services.cleanup import cleanup
    from app.time_utils import utcnow

    tid = template(client)['id']
    add(client, tid, 'work', '单车检查', per_vehicle=True,
        files=[{'name': '单车检查报告', 'scope': 'vehicle'}])
    project = checked(client.post('/api/projects', json={'name': '车辆资料回收', 'template_id': tid, 'vehicle_count': 1}), 201)
    pid = project['id']
    snapshot = checked(client.get(f'/api/projects/{pid}'))
    vehicle, document = snapshot['vehicles'][0], snapshot['documents'][0]
    uploaded = checked(client.post(f'/api/projects/{pid}/files',
                                   data={'owner_kind': 'document', 'owner_id': document['id']},
                                   files={'file': ('检查报告.pdf', b'%PDF-1.4\n%%EOF', 'application/pdf')}))
    file_path = config.DATA_DIR / db.get(File, uploaded['id']).storage_path
    assert file_path.exists()
    checked(client.delete(f'/api/projects/{pid}/vehicles/{vehicle["id"]}'))
    deleted = checked(client.get(f'/api/projects/{pid}'))
    assert deleted['documents'] == [] and deleted['files'] == []
    workbook = load_workbook(BytesIO(client.get(f'/api/projects/{pid}/export.xlsx?kind=documents').content))
    assert workbook['资料'].max_row == 1
    assert client.get(f'/api/files/{uploaded["id"]}').status_code == 404
    checked(client.post(f'/api/projects/{pid}/vehicles/{vehicle["id"]}/restore'))
    restored = checked(client.get(f'/api/projects/{pid}'))
    assert [row['id'] for row in restored['documents']] == [document['id']]
    assert [row['id'] for row in restored['files']] == [uploaded['id']]
    assert client.get(f'/api/files/{uploaded["id"]}').status_code == 200
    checked(client.delete(f'/api/projects/{pid}/vehicles/{vehicle["id"]}'))
    db.expire_all()
    db.get(Vehicle, vehicle['id']).deleted_at = utcnow() - timedelta(days=31)
    db.commit()
    cleanup(db)
    db.expire_all()
    assert db.get(Vehicle, vehicle['id']) is None
    assert db.get(Document, document['id']) is None and db.get(File, uploaded['id']) is None
    assert not file_path.exists()
    assert checked(client.get(f'/api/projects/{pid}'))['documents'] == []
    assert client.get(f'/api/files/{uploaded["id"]}').status_code == 404


def test_optional_documents_do_not_count_as_overview_gaps(client):
    tid = template(client)['id']
    add(client, tid, 'document', '资料包', files=[
        {'name': '项目选交资料', 'required': False},
        {'name': '单车选交资料', 'required': False, 'scope': 'vehicle'},
        {'name': '必交资料', 'required': True},
    ])
    project = checked(client.post('/api/projects', json={'name': '选交资料缺口', 'template_id': tid, 'vehicle_count': 2}), 201)
    summary = next(row for row in checked(client.get('/api/overview'))['projects'] if row['id'] == project['id'])
    assert summary['totals']['documents'] == 4
    assert summary['gaps']['documents'] == 1
    assert [row['label'] for row in summary['details']['documents']] == ['必交资料']


def test_excel_vehicle_and_lifecycle_imports_apply_copied_vehicle_document_rules(client):
    from app.services.excel_io import SCHEMAS, LIFECYCLE

    tid = template(client)['id']
    add(client, tid, 'work', '调试', per_vehicle=True, files=[{'name': '调试记录', 'scope': 'vehicle'}])
    project = checked(client.post('/api/projects', json={'name': '导入车辆资料', 'template_id': tid}), 201)
    pid = project['id']
    for kind, columns, number in [('vehicles', SCHEMAS['vehicles'], 'EXCEL-1'), ('lifecycle', LIFECYCLE, 'EXCEL-2')]:
        rows = [{'vehicle_no': number, 'content': '首次调试'}]
        content = workbook_bytes([('数据', columns, rows)])
        url = f'/api/projects/{pid}/import/{kind}?preview=0'
        checked(client.post(url, files={'file': ('车辆.xlsx', content)}))
        checked(client.post(url, files={'file': ('车辆.xlsx', content)}))
    snapshot = checked(client.get(f'/api/projects/{pid}'))
    assert len(snapshot['vehicles']) == 2 and len(snapshot['documents']) == 2
    assert {row['vehicle_id'] for row in snapshot['documents']} == {row['id'] for row in snapshot['vehicles']}
    assert len({row['rule_key'] for row in snapshot['documents']}) == 1


def test_any_item_can_contain_children_and_documents_bind_to_nearest_execution_item(client):
    tid = template(client, '自由拆分事项')['id']
    root = add(client, tid, 'work', '系统部署', stage='部署', files=[{'name': '部署方案'}])
    step = add(client, tid, 'step', '单车调试', parent_id=root['id'], checks=[{'name': '急停有效'}])
    document = add(client, tid, 'document', '参数资料', parent_id=step['id'],
                   files=[{'name': '每车参数包', 'scope': 'vehicle'}])
    item = add(client, tid, 'item', '调试线缆', parent_id=document['id'], files=[{'name': '线缆说明'}])
    child_work = add(client, tid, 'work', '线缆检查', parent_id=item['id'], files=[{'name': '线缆报告'}])
    add(client, tid, 'document', '检查记录', parent_id=child_work['id'])
    add(client, tid, 'document', '整体报告', parent_id=root['id'])
    vehicle_work = add(client, tid, 'work', '逐车点检', per_vehicle=True)
    add(client, tid, 'document', '点检资料', parent_id=vehicle_work['id'])
    rows = tree(client, tid)
    assert [row['number'] for row in rows] == [
        '1', '1.1', '1.1.1', '1.1.1.1', '1.1.1.1.1', '1.1.1.1.1.1', '1.2', '2', '2.1']
    project = checked(client.post('/api/projects', json={'name': '拆分执行', 'template_id': tid, 'vehicle_count': 2}), 201)
    snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
    work_ids = {row['name']: row['id'] for row in snapshot['work']}
    step_ids = {row['name']: row['id'] for row in snapshot['steps']}
    assert set(work_ids) == {'系统部署', '线缆检查'} and set(step_ids) == {'单车调试', '逐车点检'}
    assert snapshot['items'][0]['name'] == '调试线缆'
    docs = snapshot['documents']
    assert len(docs) == 8
    for doc in docs:
        if doc['name'] in {'部署方案', '整体报告'}:
            assert doc['work_id'] == work_ids['系统部署'] and doc['step_id'] is None
        elif doc['name'] in {'线缆报告', '检查记录'}:
            assert doc['work_id'] == work_ids['线缆检查'] and doc['step_id'] is None
        elif doc['name'] == '点检资料':
            assert doc['step_id'] == step_ids['逐车点检'] and doc['work_id'] is None
        else:
            assert doc['step_id'] == step_ids['单车调试'] and doc['work_id'] is None
    assert len([doc for doc in docs if doc['vehicle_id']]) == 2


def test_non_group_subtree_copy_excel_and_delete_restore_preserve_relationships(client):
    tid = template(client, '任意事项树')['id']
    root = add(client, tid, 'work', '部署调度系统', note='整体部署')
    step = add(client, tid, 'step', '车辆联调', parent_id=root['id'], checks=[{'name': '联调通过'}])
    document = add(client, tid, 'document', '调试资料', parent_id=step['id'], files=[{'name': '日志'}])
    item = add(client, tid, 'item', '备用模块', parent_id=document['id'], quantity=2.5)
    copied = checked(client.post(f'/api/templates/{tid}/copy'))
    data = client.get(f'/api/templates/{tid}/export.xlsx').content
    imported = checked(client.post('/api/templates/import?preview=0', files={'file': ('事项.xlsx', data)}))
    original_rows = tree(client, tid)
    for duplicate in (copied, imported):
        assert [row['number'] for row in duplicate['rows']] == ['1', '1.1', '1.1.1', '1.1.1.1']
        assert [row['kind'] for row in duplicate['rows']] == ['work', 'step', 'document', 'item']
        for index, row in enumerate(duplicate['rows']):
            assert row['id'] != original_rows[index]['id']
            assert row['parent_id'] == (duplicate['rows'][index - 1]['id'] if index else None)
        assert duplicate['rows'][-1]['quantity'] == 2.5
    checked(client.delete(f'/api/templates/{tid}/rows/{root["id"]}'))
    assert tree(client, tid) == []
    assert client.post(f'/api/templates/{tid}/rows/{document["id"]}/restore').status_code == 409
    checked(client.post(f'/api/templates/{tid}/rows/{root["id"]}/restore'))
    assert [row['id'] for row in tree(client, tid)] == [root['id'], step['id'], document['id'], item['id']]


def test_optional_parent_excludes_all_descendants_even_when_child_is_selected(client):
    tid = template(client)['id']
    root = add(client, tid, 'work', '可选系统部署', optional=True, files=[{'name': '总说明'}])
    step = add(client, tid, 'step', '车辆联调', parent_id=root['id'], files=[{'name': '联调报告'}])
    child = add(client, tid, 'work', '可选附加检查', parent_id=step['id'], optional=True)
    add(client, tid, 'document', '附加检查报告', parent_id=child['id'])
    add(client, tid, 'item', '现场常备工具', parent_id=step['id'])
    add(client, tid, 'work', '独立必做事项')
    for selected, expected_work, expected_steps, expected_docs, expected_items in [
        (None, 3, 1, 3, 1), ([], 1, 0, 0, 0), ([child['id']], 1, 0, 0, 0),
        ([root['id']], 2, 1, 2, 1), ([root['id'], child['id']], 3, 1, 3, 1),
    ]:
        values = {'name': '可选子树', 'template_id': tid}
        if selected is not None:
            values['optional_row_ids'] = selected
        project = checked(client.post('/api/projects', json=values), 201)
        snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
        assert [len(snapshot[kind]) for kind in ('work', 'steps', 'documents', 'items')] == [
            expected_work, expected_steps, expected_docs, expected_items]


def test_legacy_chapter_excel_sheet_and_labels_remain_importable(client):
    data = workbook_bytes([('章节内容', TREE_COLUMNS, [
        {'number': '1', 'kind': '章节', 'name': '原分组'},
        {'number': '1.1', 'parent_number': '1', 'kind': '工作', 'name': '原工作'},
    ])])
    imported = checked(client.post('/api/templates/import?preview=0', files={'file': ('旧模板.xlsx', data)}))
    assert [row['kind'] for row in imported['rows']] == ['chapter', 'work']
    assert imported['rows'][1]['parent_id'] == imported['rows'][0]['id']
    exported = load_workbook(BytesIO(client.get(f'/api/templates/{imported["id"]}/export.xlsx').content))
    assert exported.sheetnames[0] == '事项内容'
    assert exported['事项内容'].cell(2, 3).value == '分组'


def test_mixed_item_tree_rejects_cycles_missing_parents_and_excessive_depth_atomically(client):
    tid = template(client)['id']
    root = add(client, tid, 'work', '最外层事项')
    tail = root
    for depth in range(8):
        tail = add(client, tid, ['step', 'document', 'item', 'work'][depth % 4], f'子事项{depth + 1}', parent_id=tail['id'])
    before = tree(client, tid)
    assert len(before) == 9
    assert update(client, tid, root, parent_id=tail['id']).status_code == 422
    assert client.post(f'/api/templates/{tid}/rows', json={
        'kind': 'work', 'name': '过深不保存', 'parent_id': tail['id']}).status_code == 422
    assert update(client, tid, tail, parent_id='missing-parent').status_code == 422
    foreign = add(client, template(client)['id'], 'item', '另一个模板的物品')
    assert update(client, tid, tail, parent_id=foreign['id']).status_code == 422
    assert [row['id'] for row in tree(client, tid)] == [row['id'] for row in before]


def test_new_document_list_has_explicit_first_file_and_appending_preserves_it(client):
    from uuid import uuid4

    tid = template(client)['id']
    payload = {'id': str(uuid4()), 'kind': 'document', 'name': '调试报告', 'note': '现场签字', 'files': []}
    source = checked(client.post(f'/api/templates/{tid}/rows', json=payload))
    assert len(source['files']) == 1
    first = source['files'][0]
    assert first['name'] == '调试报告' and first['note'] == '现场签字'
    assert first['scope'] == 'project' and first['required'] is True
    assert first['id'] and first['code'] == '' and first['template_no'] == ''
    retry = checked(client.post(f'/api/templates/{tid}/rows', json=payload))
    assert retry['files'] == source['files']
    saved = checked(update(client, tid, source, files=[first, {'name': '标定报告'}]))
    assert [file['name'] for file in saved['files']] == ['调试报告', '标定报告']
    project = checked(client.post('/api/projects', json={'name': '资料清单项目', 'template_id': tid}), 201)
    documents = checked(client.get(f'/api/projects/{project["id"]}'))['documents']
    assert [row['name'] for row in documents] == ['调试报告', '标定报告']


def test_document_list_cannot_be_saved_empty_and_resurrect_a_hidden_file(client):
    tid = template(client)['id']
    source = add(client, tid, 'document', '报告清单')
    response = update(client, tid, source, name='不应保存', files=[])
    assert response.status_code == 422
    assert '至少保留一份' in response.json()['detail']
    current = tree(client, tid)[0]
    assert current['name'] == source['name'] and current['files'] == source['files']


def test_legacy_empty_document_uses_real_empty_cas_and_keeps_effective_first_file(client, db):
    from app.models import TemplateRow

    tid = template(client)['id']
    source = add(client, tid, 'document', '旧调试报告')
    old = db.get(TemplateRow, source['id'])
    old.files = []
    db.commit()
    source = tree(client, tid)[0]
    assert source['files'] == []  # Reading never invents a value that breaks CAS.
    project = checked(client.post('/api/projects', json={'name': '兼容旧资料', 'template_id': tid}), 201)
    assert [r['name'] for r in checked(client.get(f'/api/projects/{project["id"]}'))['documents']] == ['旧调试报告']
    effective_first = {'id': source['id'], 'name': source['name'], 'scope': 'project', 'required': True}
    saved = checked(update(client, tid, source, files=[effective_first, {'name': '第二份报告'}]))
    assert saved['files'][0]['id'] == source['id']
    after = checked(client.post('/api/projects', json={'name': '扩充旧资料', 'template_id': tid}), 201)
    assert [r['name'] for r in checked(client.get(f'/api/projects/{after["id"]}'))['documents']] == ['旧调试报告', '第二份报告']
    assert update(client, tid, source, files=[effective_first]).status_code == 409


def test_moving_subtree_clears_copied_stages_and_project_follows_new_location(client, db):
    from app.models import ChangeLog

    tid = template(client)['id']
    old_parent = add(client, tid, 'chapter', '发车前', stage='发车前')
    new_parent = add(client, tid, 'chapter', '启动准备')
    work = add(client, tid, 'work', '场地勘测', parent_id=old_parent['id'], stage='发车前')
    child = add(client, tid, 'work', '网络检查', parent_id=work['id'], stage='发车前')
    custom = add(client, tid, 'work', '专项安全检查', parent_id=work['id'], stage='专项验收')
    checked(update(client, tid, work, parent_id=new_parent['id']))
    current = {row['id']: row for row in tree(client, tid)}
    assert current[work['id']]['stage'] == '' and current[child['id']]['stage'] == ''
    assert current[custom['id']]['stage'] == '专项验收'
    project = checked(client.post('/api/projects', json={'name': '移动后的项目', 'template_id': tid}), 201)
    works = {row['name']: row for row in checked(client.get(f'/api/projects/{project["id"]}'))['work']}
    assert works['场地勘测']['stage'] == works['网络检查']['stage'] == '启动准备'
    assert works['专项安全检查']['stage'] == '专项验收'
    assert works['网络检查']['chapter'] == '2 启动准备 / 2.1 场地勘测'
    db.expire_all()
    resets = db.query(ChangeLog).filter(ChangeLog.row_id.in_([work['id'], child['id']]), ChangeLog.field == 'stage').all()
    assert len(resets) == 2 and all(row.old_value == '发车前' and row.new_value == '' for row in resets)


def test_renaming_parent_updates_inherited_stage_without_requiring_hidden_stage_edit(client):
    tid = template(client)['id']
    parent = add(client, tid, 'chapter', '旧分组', stage='旧分组')
    child = add(client, tid, 'work', '实施工作', parent_id=parent['id'], stage='旧分组')
    checked(update(client, tid, parent, name='新的实施分组'))
    current = {row['id']: row for row in tree(client, tid)}
    assert current[parent['id']]['stage'] == current[child['id']]['stage'] == ''
    project = checked(client.post('/api/projects', json={'name': '重命名后的项目', 'template_id': tid}), 201)
    work = checked(client.get(f'/api/projects/{project["id"]}'))['work'][0]
    assert work['stage'] == '新的实施分组'


def test_work_parent_name_groups_its_project_subtasks_without_extra_stage_setting(client):
    tid = template(client)['id']
    parent = add(client, tid, 'work', '系统部署')
    add(client, tid, 'work', '网络检查', parent_id=parent['id'])
    project = checked(client.post('/api/projects', json={'name': '工作父项', 'template_id': tid}), 201)
    works = checked(client.get(f'/api/projects/{project["id"]}'))['work']
    assert [row['name'] for row in works] == ['系统部署', '网络检查']
    assert {row['stage'] for row in works} == {'系统部署'}


def test_whole_item_save_changes_execution_checks_and_files_atomically(client):
    tid = template(client)['id']
    source = add(client, tid, 'step', '调试')
    saved = checked(update(client, tid, source, kind='work', per_vehicle=True, name='激光标定',
                           checks=[{'name': '复测停止距离', 'safety': True}],
                           files=[{'name': '标定报告', 'scope': 'vehicle'}]))
    stale = update(client, tid, source, name='错误覆盖', kind='work', per_vehicle=False, files=[])
    assert stale.status_code == 409
    current = tree(client, tid)[0]
    assert current == saved
    project = checked(client.post('/api/projects', json={'name': '两台车的标定', 'template_id': tid, 'vehicle_count': 2}), 201)
    snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
    assert not snapshot['work'] and snapshot['steps'][0]['name'] == '激光标定'
    assert snapshot['steps'][0]['checks'][0]['safety'] is True
    assert len(snapshot['documents']) == 2
    assert {row['vehicle_id'] for row in snapshot['documents']} == {row['id'] for row in snapshot['vehicles']}
    assert {row['step_id'] for row in snapshot['documents']} == {snapshot['steps'][0]['id']}


def test_document_list_copies_its_own_name_in_project_paths_independently(client):
    tid = template(client)['id']
    parent = add(client, tid, 'work', '到货检查', per_vehicle=True)
    source = add(client, tid, 'document', '发车与进场资料', parent_id=parent['id'], files=[
        {'name': '装箱单'}, {'name': '机械图纸', 'scope': 'vehicle'},
    ])
    project = checked(client.post('/api/projects', json={'name': '保留资料清单名', 'template_id': tid, 'vehicle_count': 2}), 201)
    snapshot = checked(client.get(f'/api/projects/{project["id"]}'))
    assert len(snapshot['documents']) == 3
    assert {row['chapter'] for row in snapshot['documents']} == {'1 到货检查 / 1.1 发车与进场资料'}
    assert {row['number'] for row in snapshot['documents']} == {'1.1'}
    assert {row['step_id'] for row in snapshot['documents']} == {snapshot['steps'][0]['id']}
    checked(update(client, tid, source, name='模板里的新清单名'))
    checked(client.post(f'/api/projects/{project["id"]}/vehicles', json={'vehicle_no': '后增车辆'}), 201)
    later = checked(client.get(f'/api/projects/{project["id"]}'))
    assert len(later['documents']) == 4
    assert {row['chapter'] for row in later['documents']} == {'1 到货检查 / 1.1 发车与进场资料'}
