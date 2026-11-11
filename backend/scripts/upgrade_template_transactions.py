#!/usr/bin/env python3
"""Offline, backed-up upgrade of an unreleased v4 SQLite database in place."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
from uuid import uuid4


def upgrade(database):
    path = Path(database).expanduser().resolve(strict=True)
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    backup = path.with_name(path.name + '.before-transactions-' + stamp + '-' + uuid4().hex[:8])
    source = sqlite3.connect(path, timeout=5)
    source.row_factory = sqlite3.Row
    if source.execute('SELECT version_num FROM alembic_version').fetchall()[0][0] != 'i0c0000000001':
        source.close()
        raise RuntimeError('只支持当前未发布的 v4 基线；不会重置或替换数据库')
    descriptor = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(descriptor)
    with sqlite3.connect(backup) as target:
        source.backup(target)
    backup.chmod(0o600)
    source.execute('PRAGMA foreign_keys=ON')
    source.execute('BEGIN IMMEDIATE')
    changed, linked, warnings = 0, 0, []
    try:
        for table, fields in {
            'template_rows': {'reference_docs': "JSON NOT NULL DEFAULT '[]'", 'purchases': "JSON NOT NULL DEFAULT '[]'"},
            'work_items': {'reference_docs': "JSON NOT NULL DEFAULT '[]'"},
            'project_steps': {'reference_docs': "JSON NOT NULL DEFAULT '[]'"},
            'items': {'work_id': 'VARCHAR(36) REFERENCES work_items(id) ON DELETE SET NULL',
                      'step_id': 'VARCHAR(36) REFERENCES project_steps(id) ON DELETE SET NULL'},
            'documents': {'blank_file_id': 'VARCHAR(36) REFERENCES files(id) ON DELETE SET NULL'},
        }.items():
            existing = {row['name'] for row in source.execute('PRAGMA table_info(' + table + ')')}
            for name, definition in fields.items():
                if name not in existing:
                    source.execute(f'ALTER TABLE {table} ADD COLUMN {name} {definition}')
        for field in ('work_id', 'step_id'):
            source.execute(f'CREATE INDEX IF NOT EXISTS ix_items_{field} ON items ({field})')
        source.execute('''CREATE TABLE IF NOT EXISTS template_assets (
            template_id VARCHAR(36) NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
            filename VARCHAR(500) NOT NULL, size INTEGER NOT NULL, mime VARCHAR(200) NOT NULL,
            sha256 VARCHAR(64) NOT NULL, storage_path TEXT NOT NULL,
            id VARCHAR(36) PRIMARY KEY NOT NULL, created_at DATETIME NOT NULL, created_by VARCHAR(36),
            updated_at DATETIME NOT NULL, deleted_at DATETIME)''')
        source.execute('CREATE INDEX IF NOT EXISTS ix_template_assets_template_id ON template_assets(template_id)')
        source.execute('CREATE INDEX IF NOT EXISTS ix_template_assets_deleted_at ON template_assets(deleted_at)')
        now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat(' ')
        for template in source.execute('SELECT * FROM templates WHERE deleted_at IS NULL').fetchall():
            rows = [dict(row) for row in source.execute('SELECT * FROM template_rows WHERE template_id=? AND deleted_at IS NULL ORDER BY sort_order,created_at,id', (template['id'],))]
            original = {row['id']: dict(row) for row in rows}
            def ancestors(row):
                result, seen = [], {row['id']}
                while row.get('parent_id'):
                    if row['parent_id'] in seen or row['parent_id'] not in original:
                        raise RuntimeError('模板存在循环或无效父级，已回滚：' + template['name'])
                    row = original[row['parent_id']]
                    seen.add(row['id']); result.append(row)
                return result
            categories = {}
            for row in rows:
                if row['kind'] == 'chapter':
                    parents = ancestors(row)
                    if parents:
                        row['name'] = ' / '.join([a['name'] for a in reversed(parents) if a['kind'] == 'chapter'] + [row['name']])[:500]
                        row['parent_id'] = None
                    categories.setdefault(row['name'], row['id'])
            for row in list(rows):
                if row['kind'] == 'chapter':
                    continue
                parents = ancestors(original[row['id']])
                chapter = next((p for p in parents if p['kind'] == 'chapter'), None)
                if chapter:
                    row['parent_id'] = chapter['id']
                else:
                    stage = row['stage'] or next((p['stage'] for p in parents if p['stage']), '') or '未分类'
                    if stage not in categories:
                        rid = str(uuid4())
                        category = dict(id=rid, template_id=template['id'], parent_id=None, kind='chapter', stage='', name=stage,
                                        note='', optional=0, per_vehicle=0, checks='[]', files='[]', reference_docs='[]', purchases='[]',
                                        spec='', quantity=1, unit='件', sort_order=len(categories), created_at=now, created_by=template['created_by'], updated_at=now, deleted_at=None)
                        source.execute('INSERT INTO template_rows (' + ','.join(category) + ') VALUES (' + ','.join('?' for _ in category) + ')', tuple(category.values()))
                        categories[stage] = rid
                    row['parent_id'] = categories[stage]
                if any(p['kind'] != 'chapter' and p['optional'] for p in parents):
                    warnings.append({'row_id': row['id'], 'message': '原可选父事务已展平，子事务保留其原可选设置'})
                if original[row['id']]['parent_id'] != row['parent_id'] and any(p['kind'] != 'chapter' for p in parents):
                    context = ' / '.join(p['name'] for p in reversed(parents) if p['kind'] != 'chapter')
                    row['note'] = (row['note'] + '\n原上级事务：' + context).strip()
                if row['kind'] == 'document' and not json.loads(row['files'] or '[]'):
                    row['files'] = json.dumps([dict(id=str(uuid4()), name=row['name'], note=row['note'], code='', template_no='', required=True, scope='project')], ensure_ascii=False)
                if row['kind'] == 'item':
                    purchases = json.loads(row['purchases'] or '[]')
                    purchases.append(dict(id=str(uuid4()), name=row['name'], spec=row['spec'], quantity=row['quantity'], unit=row['unit'], note=row['note']))
                    row['purchases'] = json.dumps(purchases, ensure_ascii=False)
                if row['kind'] == 'step':
                    row['per_vehicle'] = 1
                row['kind'] = 'work'
            updates = 0
            for row in rows:
                old = original[row['id']]
                fields = {key: value for key, value in row.items() if value != old[key]}
                if fields:
                    fields['updated_at'] = now
                    source.execute('UPDATE template_rows SET ' + ','.join(key + '=?' for key in fields) + ' WHERE id=?', (*fields.values(), row['id']))
                    source.execute('''INSERT INTO change_logs (project_id,user_id,user_name,kind,row_id,row_label,action,field,old_value,new_value,created_at)
                        VALUES (NULL,NULL,?,?,?,?,?,?,?, ?,?)''', ('系统升级', 'template-rows', row['id'], row['name'], 'update', 'transaction_structure', json.dumps(old, ensure_ascii=False), json.dumps(row, ensure_ascii=False), now))
                    updates += 1
            if updates:
                source.execute('UPDATE templates SET rev=rev+1,updated_at=? WHERE id=?', (now, template['id']))
                changed += 1
        scopes = [dict(row) for row in source.execute("SELECT id,project_id,number,'work_id' AS field FROM work_items WHERE deleted_at IS NULL UNION ALL SELECT id,project_id,number,'step_id' AS field FROM project_steps WHERE deleted_at IS NULL")]
        for item in source.execute('SELECT id,project_id,number FROM items WHERE work_id IS NULL AND step_id IS NULL AND deleted_at IS NULL').fetchall():
            matches = [r for r in scopes if r['project_id'] == item['project_id'] and r['number'] and item['number'].startswith(r['number'] + '.')]
            if matches:
                length = max(len(r['number']) for r in matches)
                matches = [r for r in matches if len(r['number']) == length]
                if len(matches) == 1:
                    row = matches[0]
                    source.execute('UPDATE items SET ' + row['field'] + '=? WHERE id=?', (row['id'], item['id']))
                    linked += 1
        violations = source.execute('PRAGMA foreign_key_check').fetchall()
        if violations:
            raise RuntimeError('外键检查失败，已回滚：' + repr([tuple(v) for v in violations]))
        source.commit()
    except BaseException:
        source.rollback()
        raise
    finally:
        source.close()
    return {'database': str(path), 'backup': str(backup), 'changed_templates': changed, 'linked_items': linked, 'warnings': warnings}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='停止服务后运行；自动备份并原地升级未发布的 v4 SQLite 库')
    parser.add_argument('--database', required=True)
    args = parser.parse_args()
    print(json.dumps(upgrade(args.database), ensure_ascii=False, indent=2))
