#!/usr/bin/env python3
"""Back up and extend an existing unreleased v4 SQLite database; stop the app first."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import sqlite3
from uuid import uuid4

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS site_visits (
	project_id VARCHAR(36) NOT NULL,
	sequence INTEGER NOT NULL,
	entered_on VARCHAR(10) NOT NULL,
	entry_note TEXT NOT NULL,
	departure_on VARCHAR(10) NOT NULL,
	departure_reason TEXT NOT NULL,
	status VARCHAR(30) NOT NULL,
	vehicles JSON NOT NULL,
	id VARCHAR(36) NOT NULL,
	created_at DATETIME NOT NULL,
	created_by VARCHAR(36),
	updated_at DATETIME NOT NULL,
	deleted_at DATETIME,
	PRIMARY KEY (id),
	UNIQUE (project_id, sequence),
	FOREIGN KEY(project_id) REFERENCES projects (id) ON DELETE CASCADE
)""",
    """CREATE INDEX IF NOT EXISTS ix_site_visits_deleted_at ON site_visits (deleted_at)""",
    """CREATE INDEX IF NOT EXISTS ix_site_visits_project_id ON site_visits (project_id)""",
    """CREATE TABLE IF NOT EXISTS visit_tasks (
	project_id VARCHAR(36) NOT NULL,
	visit_id VARCHAR(36) NOT NULL,
	phase VARCHAR(20) NOT NULL,
	kind VARCHAR(20) NOT NULL,
	name VARCHAR(200) NOT NULL,
	vehicle_id VARCHAR(36),
	vehicle_no VARCHAR(200) NOT NULL,
	required BOOLEAN NOT NULL,
	done BOOLEAN NOT NULL,
	done_by VARCHAR(36),
	done_at DATETIME,
	note TEXT NOT NULL,
	sort_order INTEGER NOT NULL,
	id VARCHAR(36) NOT NULL,
	created_at DATETIME NOT NULL,
	created_by VARCHAR(36),
	updated_at DATETIME NOT NULL,
	deleted_at DATETIME,
	PRIMARY KEY (id),
	FOREIGN KEY(project_id) REFERENCES projects (id) ON DELETE CASCADE,
	FOREIGN KEY(visit_id) REFERENCES site_visits (id) ON DELETE CASCADE,
	FOREIGN KEY(vehicle_id) REFERENCES vehicles (id) ON DELETE SET NULL
)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_tasks_deleted_at ON visit_tasks (deleted_at)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_tasks_project_id ON visit_tasks (project_id)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_tasks_vehicle_id ON visit_tasks (vehicle_id)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_tasks_visit_id ON visit_tasks (visit_id)""",
    """CREATE TABLE IF NOT EXISTS visit_checks (
	project_id VARCHAR(36) NOT NULL,
	task_id VARCHAR(36) NOT NULL,
	check_key VARCHAR(50) NOT NULL,
	name VARCHAR(200) NOT NULL,
	description TEXT NOT NULL,
	required BOOLEAN NOT NULL,
	safety BOOLEAN NOT NULL,
	result VARCHAR(20) NOT NULL,
	note TEXT NOT NULL,
	checked_by VARCHAR(36),
	checked_at DATETIME,
	sort_order INTEGER NOT NULL,
	id VARCHAR(36) NOT NULL,
	created_at DATETIME NOT NULL,
	created_by VARCHAR(36),
	updated_at DATETIME NOT NULL,
	deleted_at DATETIME,
	PRIMARY KEY (id),
	UNIQUE (task_id, check_key),
	FOREIGN KEY(project_id) REFERENCES projects (id) ON DELETE CASCADE,
	FOREIGN KEY(task_id) REFERENCES visit_tasks (id) ON DELETE CASCADE
)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_checks_deleted_at ON visit_checks (deleted_at)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_checks_project_id ON visit_checks (project_id)""",
    """CREATE INDEX IF NOT EXISTS ix_visit_checks_task_id ON visit_checks (task_id)""",
)


def upgrade(database):
    path = Path(database).expanduser().resolve(strict=True)
    source = sqlite3.connect(path, timeout=10)
    backup = path.with_name(path.name + '.before-site-visits-' + datetime.now().strftime('%Y%m%d-%H%M%S') + '-' + uuid4().hex[:8])
    try:
        versions = source.execute('SELECT version_num FROM alembic_version').fetchall()
        if versions != [('i0c0000000001',)]:
            raise RuntimeError('仅支持当前未发布的 v4 基线，不会重置或替换数据库')
        descriptor = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(descriptor)
        with sqlite3.connect(backup) as target:
            source.backup(target)
        source.execute('PRAGMA foreign_keys=ON')
        source.execute('BEGIN IMMEDIATE')
        existing = {row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for statement in SCHEMA:
            source.execute(statement)
        violations = source.execute('PRAGMA foreign_key_check').fetchall()
        if violations:
            raise RuntimeError('外键检查失败，升级已回滚：' + repr(violations))
        source.commit()
        return {'database': str(path), 'backup': str(backup), 'created_tables': [name for name in ('site_visits', 'visit_tasks', 'visit_checks') if name not in existing]}
    except BaseException:
        source.rollback()
        raise
    finally:
        source.close()

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='停止服务后运行；自动备份并原地扩展未发布的 v4 SQLite 库')
    parser.add_argument('--database', required=True)
    print(json.dumps(upgrade(parser.parse_args().database), ensure_ascii=False, indent=2))
