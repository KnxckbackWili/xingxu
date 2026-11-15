"""Visit evidence rules shared by snapshots, lifecycle operations and file writes."""
from fastapi import HTTPException
from app import config
from app.models import SiteVisit, VisitTask, VisitCheck, File, User
from app.records import serialize

CHECKS = (
    ('appearance', '车体外观与碰撞痕迹', '检查外壳、护罩和可见碰撞痕迹；记录现场状态及已有损伤。', False),
    ('mechanical', '机械与轮组', '检查轮组、紧固件、机械结构和地面接触部位。', True),
    ('wiring', '线束与接口', '检查线束、接插件是否松动、破损或受到挤压。', True),
    ('battery', '电池状态', '检查电池外观、连接与电量，记录异常状态。', True),
    ('charging', '充电功能', '在现场条件允许时检查充电连接和充电功能；无法测试时说明原因。', True),
    ('power_alarm', '通电与报警', '在安全条件允许时通电，检查报警与基础运行状态；无法测试时说明原因。', True),
)

def visit_or_404(db, pid, vid, *, writable=False):
    row = db.get(SiteVisit, vid, populate_existing=True)
    if not row or row.project_id != pid or row.deleted_at:
        raise HTTPException(404, '进场批次不存在或不属于本项目')
    if writable and row.status == 'departed':
        raise HTTPException(409, '该批次已撤场归档，记录只读；再次进场请新建批次')
    return row

def task_or_404(db, pid, tid, *, writable=False, allow_done=False):
    row = db.get(VisitTask, tid, populate_existing=True)
    if not row or row.project_id != pid or row.deleted_at:
        raise HTTPException(404, '进退场事务不存在或不属于本项目')
    visit_or_404(db, pid, row.visit_id, writable=writable)
    if writable and row.done and not allow_done:
        raise HTTPException(409, '此事务已完成，请先设为未完成再编辑')
    return row

def check_or_404(db, pid, cid, *, writable=False):
    row = db.get(VisitCheck, cid, populate_existing=True)
    if not row or row.project_id != pid or row.deleted_at:
        raise HTTPException(404, '检查项不存在或不属于本项目')
    task_or_404(db, pid, row.task_id, writable=writable)
    return row

def validate_attachment_owner(db, pid, kind, oid, *, writable=False):
    if kind == 'visit-task':
        return task_or_404(db, pid, oid, writable=writable)
    if kind == 'visit-check':
        return check_or_404(db, pid, oid, writable=writable)
    raise HTTPException(422, '不支持的进退场附件归属')

def task_missing(db, task):
    """Completion is derived from active evidence, never from a client claim."""
    missing = []
    if task.kind == 'backup':
        files = db.query(File).filter_by(project_id=task.project_id, owner_kind='visit-task', owner_id=task.id, deleted_at=None).all()
        if not any(_evidence_exists(file) for file in files):
            missing.append('请上传本次备份文件')
    if task.kind == 'inspection':
        for check in db.query(VisitCheck).filter_by(task_id=task.id, deleted_at=None).order_by(VisitCheck.sort_order):
            if check.required and check.result == 'pending':
                missing.append(f'{check.name}：尚未检查')
            if check.result in {'abnormal', 'unable'} and not check.note.strip():
                missing.append(f'{check.name}：请填写异常或无法检查的原因')
            if check.result == 'abnormal':
                images = db.query(File).filter(File.project_id == task.project_id, File.owner_kind == 'visit-check', File.owner_id == check.id, File.deleted_at.is_(None), File.mime.like('image/%')).all()
                if not any(_evidence_exists(image) for image in images):
                    missing.append(f'{check.name}：请上传异常照片')
    return missing

def _evidence_exists(file):
    """An active DB row alone cannot prove that the uploaded bytes are retained."""
    try:
        path = (config.DATA_DIR / file.storage_path).resolve()
        return path.is_relative_to(config.UPLOAD_DIR.resolve()) and path.is_file() and file.size > 0 and path.stat().st_size == file.size
    except (OSError, ValueError):
        return False

def visit_snapshot(db, pid):
    visits = db.query(SiteVisit).filter_by(project_id=pid, deleted_at=None).order_by(SiteVisit.sequence).all()
    vids = [v.id for v in visits]
    tasks = db.query(VisitTask).filter(VisitTask.project_id == pid, VisitTask.visit_id.in_(vids), VisitTask.deleted_at.is_(None)).order_by(VisitTask.sort_order, VisitTask.created_at, VisitTask.id).all() if vids else []
    tids = [t.id for t in tasks]
    checks = db.query(VisitCheck).filter(VisitCheck.project_id == pid, VisitCheck.task_id.in_(tids), VisitCheck.deleted_at.is_(None)).order_by(VisitCheck.sort_order, VisitCheck.id).all() if tids else []
    return {'site_visits': [serialize(v) for v in visits], 'visit_tasks': [serialize(t) for t in tasks], 'visit_checks': [serialize(c) for c in checks]}

def export_visit_sheets(db, pid):
    snap = visit_snapshot(db, pid)
    visits = {r['id']: r for r in snap['site_visits']}
    tasks = {r['id']: r for r in snap['visit_tasks']}
    checks = {r['id']: r for r in snap['visit_checks']}
    names = {u.id: u.display_name for u in db.query(User).all()}
    phases = {'entry': '进场', 'departure': '撤场'}
    results = {'pending': '未检查', 'normal': '正常', 'abnormal': '异常', 'unable': '暂无法检查'}
    states = {'on_site': '在场', 'preparing_departure': '准备撤场', 'departed': '已撤场'}
    attachments = []
    by_owner = {}
    for f in db.query(File).filter(File.project_id == pid, File.deleted_at.is_(None), File.owner_kind.in_(['visit-task', 'visit-check'])).all():
        check = checks.get(f.owner_id) if f.owner_kind == 'visit-check' else None
        task = tasks.get(check['task_id'] if check else f.owner_id)
        if not task or (f.owner_kind == 'visit-check' and not check):
            continue
        by_owner.setdefault((f.owner_kind, f.owner_id), []).append(f.filename)
        attachments.append({'sequence': visits[task['visit_id']]['sequence'], 'phase': phases[task['phase']], 'task': task['name'], 'vehicle_no': task['vehicle_no'], 'check': check['name'] if check else '', 'filename': f.filename, 'size': f.size, 'sha256': f.sha256, 'created_at': serialize(f)['created_at'], 'uploaded_by': names.get(f.created_by, '历史成员'), 'file_id': f.id})
    task_rows = [{**t, 'sequence': visits[t['visit_id']]['sequence'], 'phase': phases[t['phase']], 'done_by_name': names.get(t['done_by'], ''), 'filenames': '、'.join(by_owner.get(('visit-task', t['id']), []))} for t in tasks.values()]
    check_rows = [{**c, 'sequence': visits[tasks[c['task_id']]['visit_id']]['sequence'], 'phase': phases[tasks[c['task_id']]['phase']], 'task': tasks[c['task_id']]['name'], 'vehicle_no': tasks[c['task_id']]['vehicle_no'], 'result': results[c['result']], 'checked_by_name': names.get(c['checked_by'], ''), 'filenames': '、'.join(by_owner.get(('visit-check', c['id']), []))} for c in checks.values()]
    return [
        ('进退场批次', [('sequence','批次'),('entered_on','进场日期'),('entry_note','进场说明'),('departure_on','撤场日期'),('departure_reason','撤场原因'),('status','状态'),('vehicle_names','车辆')], [{**v,'status':states[v['status']],'vehicle_names':'、'.join(x['vehicle_no'] for x in v['vehicles'])} for v in visits.values()]),
        ('进退场事务', [('sequence','批次'),('phase','阶段'),('name','事务'),('vehicle_no','车辆'),('required','必做'),('done','已完成'),('done_by_name','完成人'),('done_at','完成时间'),('note','说明'),('filenames','附件')], task_rows),
        ('逐项点检', [('sequence','批次'),('phase','阶段'),('task','事务'),('vehicle_no','车辆'),('name','检查项'),('description','验收要求'),('result','检查结果'),('note','说明'),('checked_by_name','检查人'),('checked_at','检查时间'),('filenames','照片及附件')], check_rows),
        ('备份与附件索引', [('sequence','批次'),('phase','阶段'),('task','事务'),('vehicle_no','车辆'),('check','检查项'),('filename','文件名'),('size','字节数'),('sha256','SHA256'),('uploaded_by','上传人'),('created_at','上传时间'),('file_id','文件编号')], attachments),
    ]
