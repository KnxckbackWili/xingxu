"""Reference, delivery and procurement requirements share one executable transaction."""
from pathlib import Path
from datetime import timedelta
from uuid import uuid4
import importlib.util
import json
import sqlite3
import pytest
from app import config
from app.models import File, Template, TemplateAsset, Project, now
from app.db import engine


def make_template(client, name='事务模板'):
    response = client.post('/api/templates', json={'name': name})
    assert response.status_code == 200, response.text
    return response.json()['id']


def upload(client, tid, name='说明.pdf', content=b'%PDF-1.4\nreference'):
    response = client.post(f'/api/templates/{tid}/assets', files={'file': (name, content, 'application/pdf')})
    assert response.status_code == 200, response.text
    return response.json()


def add_work(client, tid, asset, **extra):
    response = client.post(f'/api/templates/{tid}/rows', json={
        'kind': 'work', 'name': '现场调试',
        'reference_docs': [{'id': str(uuid4()), 'name': '安装手册', 'asset_id': asset['id'], 'note': '先阅读'}],
        'files': [{'id': str(uuid4()), 'name': '调试报告', 'required': True, 'scope': 'vehicle', 'blank_asset_id': asset['id']}],
        'purchases': [{'id': str(uuid4()), 'name': '工具', 'spec': 'M8', 'quantity': 2, 'unit': '把', 'note': '准备'}], **extra})
    assert response.status_code == 200, response.text
    return response.json()


def test_reference_submission_and_purchase_snapshot_are_independent(client, db):
    tid = make_template(client)
    asset = upload(client, tid)
    work = add_work(client, tid, asset, per_vehicle=True)
    assert client.get(f'/api/templates/{tid}/assets').json()[0]['id'] == asset['id']
    assert 'storage_path' not in asset
    assert client.get('/api/template-assets/' + asset['id'] + '?preview=true').headers['content-disposition'].startswith('inline')
    created = client.post('/api/projects', json={'name': '实施项目', 'template_id': tid, 'vehicle_count': 1})
    assert created.status_code == 201, created.text
    pid = created.json()['id']
    snap = client.get('/api/projects/' + pid).json()
    step = snap['steps'][0]
    fid = step['reference_docs'][0]['file_id']
    assert 'asset_id' not in step['reference_docs'][0]
    assert snap['documents'][0]['blank_file_id'] == fid
    assert snap['documents'][0]['step_id'] == step['id']
    assert snap['items'][0]['step_id'] == step['id'] and snap['items'][0]['work_id'] is None
    assert snap['items'][0]['quantity'] == 2 and snap['items'][0]['stock_quantity'] == 0
    assert snap['item_movements'] == []
    assert all(f['owner_kind'] == 'other' for f in snap['files'])
    overview = client.get('/api/overview').json()['projects']
    assert next(p for p in overview if p['id'] == pid)['gaps']['documents'] == 1
    assert client.delete('/api/templates/' + tid).status_code == 200
    assert client.get('/api/template-assets/' + asset['id']).status_code == 404
    assert client.get('/api/files/' + fid).content == b'%PDF-1.4\nreference'
    later = client.post(f'/api/projects/{pid}/vehicles', json={'vehicle_no': 'AGV-002'})
    assert later.status_code == 201, later.text
    documents = client.get('/api/projects/' + pid).json()['documents']
    assert len(documents) == 2 and all(d['blank_file_id'] == fid for d in documents)


def test_template_copy_owns_its_asset_bytes_and_cleanup_preserves_project(client, db):
    tid = make_template(client)
    asset = upload(client, tid)
    add_work(client, tid, asset)
    copy = client.post(f'/api/templates/{tid}/copy')
    assert copy.status_code == 200, copy.text
    target = copy.json()
    new_aid = target['rows'][0]['reference_docs'][0]['asset_id']
    assert new_aid != asset['id']
    assert target['rows'][0]['files'][0]['blank_asset_id'] == new_aid
    original_path = config.DATA_DIR / db.get(TemplateAsset, asset['id']).storage_path
    copied_path = config.DATA_DIR / db.get(TemplateAsset, new_aid).storage_path
    assert original_path != copied_path and copied_path.read_bytes() == original_path.read_bytes()
    source = db.get(Template, tid)
    source.deleted_at = now() - timedelta(days=31)
    db.commit()
    from app.services.cleanup import cleanup
    cleanup(db)
    assert not original_path.exists() and copied_path.exists()
    assert client.get('/api/template-assets/' + new_aid).status_code == 200


def test_assets_require_same_template_and_valid_configuration(client):
    tid, other = make_template(client), make_template(client, '另一个')
    asset = upload(client, other)
    response = client.post(f'/api/templates/{tid}/rows', json={'kind': 'work', 'name': '错误引用', 'reference_docs': [{'name': '手册', 'asset_id': asset['id']}]})
    assert response.status_code == 422
    response = client.post(f'/api/templates/{tid}/rows', json={'kind': 'work', 'name': '错误空白模板', 'files': [{'name': '报告', 'blank_asset_id': asset['id']}]})
    assert response.status_code == 422
    own = upload(client, tid)
    response = client.post(f'/api/templates/{tid}/rows', json={'kind': 'chapter', 'name': '错误分类', 'reference_docs': [{'name': '手册', 'asset_id': own['id']}]})
    assert response.status_code == 422
    for value in (-1, True):
        response = client.post(f'/api/templates/{tid}/rows', json={'kind': 'work', 'name': '错误数量', 'purchases': [{'name': '工具', 'quantity': value}]})
        assert response.status_code == 422
    assert client.post(f'/api/templates/{tid}/assets', files={'file': ('bad.html', b'<html>', 'text/html')}).status_code == 400


def test_project_copy_failure_removes_all_uncommitted_bytes(client, db):
    tid = make_template(client)
    first, missing = upload(client, tid), upload(client, tid, 'missing.pdf')
    add_work(client, tid, first)
    add_work(client, tid, missing, name='后续事务')
    (config.DATA_DIR / db.get(TemplateAsset, missing['id']).storage_path).unlink()
    pid = str(uuid4())
    response = client.post('/api/projects', json={'id': pid, 'name': '复制失败', 'template_id': tid})
    assert response.status_code == 409, response.text
    assert not list((config.UPLOAD_DIR / pid).glob('*'))
    db.expire_all()
    assert db.get(Project, pid) is None
    assert not db.query(File).filter_by(project_id=pid).all()


def test_backup_inventory_includes_template_library(client, db):
    tid = make_template(client)
    asset = upload(client, tid)
    from app.services import backup_crypto
    raw = engine.raw_connection()
    try:
        inventory, _ = backup_crypto._module._storage_inventory(raw.driver_connection)
    finally:
        raw.close()
    entry = db.get(TemplateAsset, asset['id'])
    assert inventory[entry.storage_path] == {'size': entry.size, 'sha256': entry.sha256}


def test_offline_upgrade_preserves_rows_and_is_repeatable(client, tmp_path):
    tid = make_template(client)
    chapter = client.post(f'/api/templates/{tid}/rows', json={'kind': 'chapter', 'name': '准备'}).json()
    doc = client.post(f'/api/templates/{tid}/rows', json={'kind': 'document', 'name': '交付资料', 'parent_id': chapter['id']}).json()
    item = client.post(f'/api/templates/{tid}/rows', json={'kind': 'item', 'name': '网络设备', 'parent_id': chapter['id'], 'quantity': 3, 'optional': True}).json()
    target = tmp_path / 'old.db'
    raw = engine.raw_connection()
    try:
        with sqlite3.connect(target) as snapshot:
            raw.driver_connection.backup(snapshot)
    finally:
        raw.close()
    spec = importlib.util.spec_from_file_location('transaction_upgrade', Path(__file__).parents[1] / 'scripts' / 'upgrade_template_transactions.py')
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    result = module.upgrade(target)
    assert Path(result['backup']).is_file()
    with sqlite3.connect(target) as connection:
        migrated_doc = connection.execute('SELECT kind,files FROM template_rows WHERE id=?', (doc['id'],)).fetchone()
        migrated_item = connection.execute('SELECT kind,purchases,optional FROM template_rows WHERE id=?', (item['id'],)).fetchone()
        assert migrated_doc[0] == 'work' and json.loads(migrated_doc[1])[0]['name'] == '交付资料'
        assert migrated_item[0] == 'work' and json.loads(migrated_item[1])[0]['quantity'] == 3 and migrated_item[2] == 1
        assert connection.execute('PRAGMA foreign_key_check').fetchall() == []
    assert module.upgrade(target)['changed_templates'] == 0


def test_excel_roundtrip_copies_references_and_blank_assets(client, db):
    tid = make_template(client)
    asset = upload(client, tid)
    add_work(client, tid, asset)
    workbook = client.get(f'/api/templates/{tid}/export.xlsx')
    assert workbook.status_code == 200
    files = {'file': ('事务.xlsx', workbook.content, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}
    preview = client.post('/api/templates/import?preview=true', files=files)
    assert preview.status_code == 200 and preview.json()['errors'] == [], preview.text
    imported = client.post('/api/templates/import?preview=false', files=files)
    assert imported.status_code == 200, imported.text
    template = imported.json()
    reference = template['rows'][0]['reference_docs'][0]
    assert reference['asset_id'] != asset['id']
    assert template['rows'][0]['files'][0]['blank_asset_id'] == reference['asset_id']
    assert db.get(TemplateAsset, reference['asset_id']).template_id == template['id']
    assert client.delete('/api/templates/' + tid).status_code == 200
    assert client.get('/api/template-assets/' + reference['asset_id']).content == b'%PDF-1.4\nreference'
    unavailable = client.post('/api/templates/import?preview=true', files=files)
    assert unavailable.json()['errors'][0]['asset_id'] == asset['id']


def test_template_upload_limits_stream_and_removes_partial(client, monkeypatch, db):
    tid = make_template(client)
    monkeypatch.setattr(config, 'MAX_UPLOAD_MB', 1)
    for data in (b'', b'x' * (1024 * 1024 + 1), b'x' * (1024 * 1024 + 65537)):
        response = client.post(f'/api/templates/{tid}/assets', files={'file': ('large.pdf', data, 'application/pdf')})
        assert response.status_code == (400 if not data else 413), response.text
    assert not db.query(TemplateAsset).filter_by(template_id=tid).all()
    assert not list((config.UPLOAD_DIR / 'templates' / tid).glob('*'))
