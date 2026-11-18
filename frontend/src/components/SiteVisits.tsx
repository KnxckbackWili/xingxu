import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useSearchParams } from "react-router-dom";
import { Alert, Button, Checkbox, Drawer, Input, Modal, Select, Tag, message } from "antd";
import { CheckOutlined, DownloadOutlined, PlusOutlined } from "@ant-design/icons";
import { ApiError, api, download, patch, post, put } from "../api/client";
import { dateText, uuid, type Row, type SiteVisit, type Snapshot, type VisitCheck, type VisitTask } from "../api/types";
import { FileArea } from "./Shared";
import { EditableCell } from "./EditableGrid";
import Person from "./Person";
import { selectedVisitContext } from "./vehicleVisitModel";
import "../styles/site-visits.css";

const statusNames = { on_site: "在场", preparing_departure: "撤场准备中", departed: "已撤场 · 只读" };
const resultNames = { pending: "未检查", normal: "正常", abnormal: "异常", unable: "暂无法检查" };
const phaseNames = { entry: "进场事务", departure: "撤场事务" };
const visitName = (visit: SiteVisit) => visit.sequence === 1 ? "首次进场" : `第 ${visit.sequence} 次进场`;
const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
type CheckDraft = { original: VisitCheck; result: VisitCheck["result"]; note: string };
type CreateDraft = { id: string; entered_on: string; entry_note: string; vehicle_ids: string[] };
type DepartureDraft = { visitId: string; departure_on: string; reason: string };
type TaskDraft = { visitId: string; id: string; name: string; phase: "entry" | "departure"; vehicle_id?: string; required: boolean };
type Props = { snapshot: Snapshot; projectId: string; onRefresh: () => Promise<unknown> };

export default function SiteVisits({ snapshot, projectId, onRefresh }: Props) {
  const tasks = snapshot.visit_tasks || [];
  const checks = snapshot.visit_checks || [];
  const files = snapshot.files.filter(file => !file.deleted_at);
  const [params, setParams] = useSearchParams();
  const { visits, visit, phase } = selectedVisitContext(snapshot, params);
  const vehicleId = params.get("vehicle") || "";
  const taskId = params.get("task");
  const savedNavigation = useRef(false);
  const [checkDraft, setCheckDraft] = useState<CheckDraft>();
  const [createDraft, setCreateDraft] = useState<CreateDraft>();
  const [departureDraft, setDepartureDraft] = useState<DepartureDraft>();
  const [taskDraft, setTaskDraft] = useState<TaskDraft>();
  const [noteDraft, setNoteDraft] = useState<{ original: VisitTask; note: string }>();
  const [noteConflict, setNoteConflict] = useState<string>();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<{ original: VisitCheck; label: string }>();
  const [actionError, setActionError] = useState("");
  const base = `/projects/${projectId}`;
  const current = visits.find(row => row.status !== "departed");
  const visitTasks = tasks.filter(task => task.visit_id === visit?.id).sort((a, b) => a.sort_order - b.sort_order);
  const phases = (["entry", "departure"] as const).filter(value => visitTasks.some(row => row.phase === value));
  const selectedVehicle = visit?.vehicles.find(vehicle => vehicle.id === vehicleId);
  const projectTasks = visitTasks.filter(row => !row.vehicle_id && !row.vehicle_no && row.phase === phase);
  const projectLabel = phase === "entry" ? "项目交接" : "项目交接与备份";
  const projectProgress = projectTasks.length === 1
    ? (projectTasks[0].done ? "已确认" : visit?.status === "departed" ? "未确认" : "待确认")
    : `${projectTasks.filter(row => row.done).length}/${projectTasks.length} 已确认`;
  const scopedTasks = vehicleId === "project" ? projectTasks : visitTasks.filter(row =>
    row.phase === phase && (row.vehicle_id === vehicleId || (!row.vehicle_id && !!row.vehicle_no && row.vehicle_no === selectedVehicle?.vehicle_no)));
  const task = scopedTasks.find(row => row.id === taskId) || scopedTasks.find(row => !row.done) || scopedTasks[0];
  const inspectionTasks = visitTasks.filter(row => row.kind === "inspection" && row.phase === phase);
  const liveVehicleIds = new Set(snapshot.vehicles.map(row => row.id));
  const removedVehicles = visit?.vehicles.filter(row => !liveVehicleIds.has(row.id)) || [];
  const navigateVisit = (nextVisit: string, nextPhase?: VisitTask["phase"], vehicle?: string, nextTask?: string, replace = false) => {
    const next = new URLSearchParams(params);
    next.set("visit", nextVisit);
    for (const [key, value] of [["phase", nextPhase], ["vehicle", vehicle], ["task", nextTask]] as const) {
      if (value) next.set(key, value); else next.delete(key);
    }
    setActionError("");
    setParams(next, { replace, preventScrollReset: true });
  };
  const readOnly = visit?.status === "departed";
  const taskReadOnly = readOnly || !!task?.done;
  const dirty = !!(checkDraft && (checkDraft.result !== checkDraft.original.result || checkDraft.note !== (checkDraft.original.note || "")))
    || !!(noteDraft && noteDraft.note !== (noteDraft.original.note || "")) || !!createDraft || !!departureDraft || !!taskDraft;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !savedNavigation.current && (dirtyRef.current || busyRef.current)
    && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (busyRef.current) { blocker.reset(); message.info("正在保存，请稍候。"); return; }
    const modal = Modal.confirm({ title: "还有未保存的填写内容", content: "离开会放弃当前填写，已经上传的附件会保留。", okText: "放弃并离开", cancelText: "继续填写", onOk: () => blocker.proceed(), onCancel: () => blocker.reset() });
    return () => modal.destroy();
  }, [blocker]);
  // A different vehicle or batch uses the same page component, including after browser Back.
  useEffect(() => {
    setCheckDraft(undefined); setNoteDraft(undefined); setCreateDraft(undefined); setDepartureDraft(undefined); setTaskDraft(undefined);
    setError(""); setConflict(undefined); setNoteConflict(undefined); setActionError("");
  }, [params]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty, busy]);
  const closeDraft = (close: () => void) => {
    if (busyRef.current) return;
    if (!dirty) { close(); setError(""); setConflict(undefined); return; }
    Modal.confirm({ title: "放弃未保存的填写？", content: "已经上传的附件会保留。", okText: "放弃填写", cancelText: "继续填写", onOk: () => { close(); setError(""); setConflict(undefined); } });
  };
  const run = async (action: () => Promise<unknown>, done?: () => void) => {
    if (busyRef.current) return;
    if (!navigator.onLine) { setError("没有网络，填写内容已保留，联网后可以重试。"); setActionError("没有网络，暂时不能保存。"); return; }
    busyRef.current = true; setBusy(true); setError(""); setActionError("");
    try {
      await action();
      savedNavigation.current = true;
      try { done?.(); } finally { savedNavigation.current = false; }
      await onRefresh();
    }
    catch (failure) { setError((failure as Error).message); setActionError((failure as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const attached = (ownerKind: string, ownerId: string) => files.filter(file => file.owner_kind === ownerKind && file.owner_id === ownerId);
  const nameOf = (row: Row, field: string) => row[`${field}_name`] || snapshot.users?.find(user => user.id === row[field])?.display_name || "同事";
  const taskChecks = (selected: VisitTask) => checks.filter(check => check.task_id === selected.id);
  const taskSummary = (selected: VisitTask) => {
    if (selected.kind === "inspection") {
      const rows = taskChecks(selected);
      const abnormal = rows.filter(row => row.result === "abnormal").length;
      const unable = rows.filter(row => row.result === "unable").length;
      return `已检查 ${rows.filter(row => row.result !== "pending").length}/${rows.length}${abnormal ? ` · 异常 ${abnormal}` : ""}${unable ? ` · 无法检查 ${unable}` : ""}`;
    }
    if (selected.kind === "backup") return attached("visit-task", selected.id).length ? `已上传 ${attached("visit-task", selected.id).length} 个文件` : "待上传备份";
    return selected.note ? "已有说明" : "待填写交接或工作说明";
  };
  const openCheck = (check: VisitCheck) => { setCheckDraft({ original: { ...check }, result: check.result, note: check.note || "" }); setError(""); setConflict(undefined); };
  const saveCheck = async (original = checkDraft?.original) => {
    if (!checkDraft || !original || busyRef.current) return;
    if (checkDraft.result === "pending") { setError("请选择本次检查结果。"); return; }
    if (["abnormal", "unable"].includes(checkDraft.result) && !checkDraft.note.trim()) { setError("异常或暂无法检查时，请填写具体说明。"); return; }
    if (!navigator.onLine) { setError("没有网络，填写内容已保留，联网后可以重试。"); return; }
    busyRef.current = true; setBusy(true); setError("");
    try {
      await patch(`${base}/visit-checks/${original.id}`, { result: { from: original.result, to: checkDraft.result }, note: { from: original.note || "", to: checkDraft.note } });
      setCheckDraft(undefined); setConflict(undefined); await onRefresh();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && ["result", "note"].includes(failure.detail?.field)) {
        const detail = failure.detail;
        const updated = { ...original, [detail.field]: detail.current };
        setConflict({ original: updated, label: detail.field === "result" ? `最新结果：${resultNames[detail.current as VisitCheck["result"]] || detail.current}` : `最新说明：${detail.current || "空"}` });
        setError("这项检查被同事修改了。你的填写已保留，请选择如何处理。");
      } else setError((failure as Error).message);
    } finally { busyRef.current = false; setBusy(false); }
  };
  const previousCheck = (check: VisitCheck) => {
    if ((!task?.vehicle_id && !task?.vehicle_no) || task.phase !== "entry") return undefined;
    const previousVisit = visits.find(row => row.sequence < visit.sequence && row.status === "departed" && row.vehicles.some(vehicle => task.vehicle_id ? vehicle.id === task.vehicle_id : vehicle.vehicle_no === task.vehicle_no));
    const previousTask = tasks.find(row => row.visit_id === previousVisit?.id && row.phase === "departure" && row.kind === "inspection" && (task.vehicle_id && row.vehicle_id === task.vehicle_id || !row.vehicle_id && !!row.vehicle_no && row.vehicle_no === task.vehicle_no));
    const previous = checks.find(row => row.task_id === previousTask?.id && row.check_key === check.check_key);
    return previous && previousVisit ? { visit: previousVisit, check: previous } : undefined;
  };
  const loadLatestCheck = async () => {
    if (!checkDraft || busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const latest = await api<Snapshot>(base);
      const check = latest.visit_checks?.find(row => row.id === checkDraft.original.id);
      if (!check) throw new Error("这项检查已不可用，当前填写仍保留。");
      setCheckDraft({ original: { ...check }, result: check.result, note: check.note || "" }); setConflict(undefined); setError(""); await onRefresh();
    } catch (failure) { setError((failure as Error).message); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const openCreate = () => { setError(""); setCreateDraft({ id: uuid(), entered_on: today(), entry_note: "", vehicle_ids: snapshot.vehicles.map(vehicle => vehicle.id) }); };
  const saveVisit = async (field: string, from: string, to: string) => { await patch(`${base}/site-visits/${visit.id}`, { [field]: { from, to } }); await onRefresh(); };
  const saveNote = async (from = noteDraft?.original.note || "") => {
    if (!noteDraft || busyRef.current) return;
    if (!navigator.onLine) { setError("没有网络，填写内容已保留，联网后可以重试。"); return; }
    busyRef.current = true; setBusy(true); setError("");
    try { await patch(`${base}/visit-tasks/${noteDraft.original.id}`, { note: { from, to: noteDraft.note } }); setNoteDraft(undefined); setNoteConflict(undefined); await onRefresh(); }
    catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && failure.detail?.field === "note") { setNoteConflict(failure.detail.current || ""); setError("说明被同事修改了。你的填写已保留。"); }
      else setError((failure as Error).message);
    } finally { busyRef.current = false; setBusy(false); }
  };
  const pendingDeparture = visitTasks.filter(row => row.phase === "departure" && row.required && !row.done);
  const inspectionRows = task ? taskChecks(task) : [];
  const activeCheckTask = checkDraft && tasks.find(row => row.id === checkDraft.original.task_id);
  const activeCheckVisit = activeCheckTask && visits.find(row => row.id === activeCheckTask.visit_id);
  const checkReadOnly = !activeCheckTask || !activeCheckVisit || activeCheckVisit.status === "departed" || activeCheckTask.done;

  const addTask = (owner?: string) => {
    setError("");
    setTaskDraft({ visitId: visit.id, id: uuid(), name: "", phase, vehicle_id: owner, required: true });
  };
  const phaseSwitch = (scope?: string) => phases.length > 1 && <div className="visit-phase-switch" role="group" aria-label="办理阶段">
    {phases.map(value => <button type="button" key={value} aria-pressed={phase === value}
      onClick={() => navigateVisit(visit.id, value, scope, undefined, Boolean(scope))}>{value === "entry" ? "进场" : "撤场"}</button>)}
  </div>;
  const showError = actionError && !checkDraft && !noteDraft && !createDraft && !departureDraft && !taskDraft;
  return <section className="site-visits" aria-label="车辆进退场">
    {!visit ? <div className="visit-batch-bar">
      <div className="visit-batch-summary"><strong>尚未登记进场</strong><span>登记后可逐车点检、记录现场交接。</span></div>
      <Button onClick={openCreate} icon={<PlusOutlined />}>登记首次进场</Button>
    </div> : <>
      <div className="visit-batch-bar">
        <div className="visit-batch-info">
          <div className="visit-batch-title">{visits.length > 1
            ? <select aria-label="选择进场批次" value={visit.id} onChange={event => navigateVisit(event.target.value)}>
                {visits.map(row => <option key={row.id} value={row.id}>{visitName(row)} · {row.entered_on}</option>)}
              </select>
            : <strong>{visitName(visit)}</strong>}
            <span className={`visit-status visit-status-${visit.status}`}>{statusNames[visit.status]}</span>
          </div>
          <div className="visit-batch-summary">{visits.length === 1 && <span>{visit.entered_on}</span>}
            <span>{visit.vehicles.length} 台进场</span>
            {inspectionTasks.length > 0 && <span>{phase === "entry" ? "进场" : "撤场"}点检已确认 {inspectionTasks.filter(row => row.done).length}/{inspectionTasks.length} 台</span>}
          </div>
        </div>
        <div className="visit-actions">
          {phaseSwitch()}
          <Button aria-label={projectLabel} aria-describedby={projectTasks.length ? "visit-project-progress" : undefined}
            onClick={() => navigateVisit(visit.id, phase, "project")}>
            {projectLabel}{projectTasks.length > 0 && <small id="visit-project-progress">{projectProgress}</small>}
          </Button>
          {!current && <Button type="primary" onClick={openCreate} disabled={busy}>再次进场</Button>}
          {current && current.id !== visit.id && <Button onClick={() => navigateVisit(current.id)}>查看当前进场</Button>}
          {visit.status === "on_site" && <Button onClick={() => { setError(""); setDepartureDraft({ visitId: visit.id, departure_on: today(), reason: "" }); }}>准备临时撤场</Button>}
          {visit.status === "preparing_departure" && <Button type="primary" disabled={busy || !!pendingDeparture.length}
            onClick={() => Modal.confirm({ title: "完成本次临时撤场？", content: "本批次的点检、备份和附件将保留为只读记录。再次进场时会生成新的事务。", okText: "完成撤场并归档", cancelText: "继续检查", onOk: () => run(() => post(`${base}/site-visits/${visit.id}/complete-departure`)) })}>完成撤场</Button>}
        </div>
      </div>
      <div className="visit-batch-meta">
        <details className="visit-batch-details" key={visit.id}><summary>批次信息与操作</summary>
          <div className="visit-batch-fields"><div className="visit-context-field"><span>进场日期</span>{readOnly ? <span>{visit.entered_on}</span> : <EditableCell label="进场日期（YYYY-MM-DD）" value={visit.entered_on} onSave={(from, to) => saveVisit("entered_on", from, to)} />}</div>
            {visit.departure_on && <div className="visit-context-field"><span>{readOnly ? "撤场日期" : "计划撤场"}</span>{readOnly ? <span>{visit.departure_on}</span> : <EditableCell label="计划撤场日期（YYYY-MM-DD）" value={visit.departure_on} onSave={(from, to) => saveVisit("departure_on", from, to)} />}</div>}
            <div className="visit-context-field"><span>进场说明</span>{readOnly ? <span>{visit.entry_note || "未填写"}</span> : <EditableCell label="进场说明" value={visit.entry_note || ""} onSave={(from, to) => saveVisit("entry_note", from, to)} />}</div>
            {visit.status !== "on_site" && <div className="visit-context-field"><span>撤场原因</span>{readOnly ? <span>{visit.departure_reason || "未填写"}</span> : <EditableCell label="撤场原因" value={visit.departure_reason || ""} onSave={(from, to) => saveVisit("departure_reason", from, to)} />}</div>}
          </div>
          <div className="visit-secondary-actions">
            {!readOnly && <Button icon={<PlusOutlined />} onClick={() => addTask()}>添加本次事务</Button>}
            <Button icon={<DownloadOutlined />} onClick={() => download(`${base}/site-visits/export.xlsx`)}>导出记录</Button>
            {!!removedVehicles.length && <select aria-label="查看已移除车辆记录" value="" onChange={event => navigateVisit(visit.id, phase, event.target.value)}>
              <option value="" disabled>已移除车辆的记录</option>{removedVehicles.map(row => <option key={row.id} value={row.id}>{row.vehicle_no}</option>)}
            </select>}
          </div>
        </details>
        {visit.status === "preparing_departure" && <span className="visit-required-left">{pendingDeparture.length ? `待确认 ${pendingDeparture.length} 项必做撤场事务` : "必做撤场事务已确认"}</span>}
      </div>
      <Drawer open={Boolean(vehicleId)} title={vehicleId === "project" ? projectLabel : selectedVehicle?.vehicle_no || "车辆现场记录"}
        width={620} rootClassName="visit-task-drawer" destroyOnClose onClose={() => navigateVisit(visit.id, phase, undefined, undefined, true)}>
        <div className="visit-drawer-context"><span>{visitName(visit)} · {visit.entered_on}</span><span>{statusNames[visit.status]}</span></div>
        <div className="visit-drawer-tools">{phaseSwitch(vehicleId)}
          {scopedTasks.length > 1 && <select aria-label="选择办理事项" value={task?.id || ""} onChange={event => navigateVisit(visit.id, phase, vehicleId, event.target.value, true)}>
            {scopedTasks.map(row => <option key={row.id} value={row.id}>{row.name} · {row.done ? "已确认" : "待确认"}</option>)}
          </select>}
          {!readOnly && (vehicleId === "project" || selectedVehicle) && <Button type="text" icon={<PlusOutlined />} onClick={() => addTask(selectedVehicle?.id)}>添加事务</Button>}
        </div>
        {showError && <Alert type="error" showIcon message={actionError} />}
        <section className="visit-task-detail" aria-label="本次事务内容">{!task ? <p className="muted">此批次暂无对应的{phaseNames[phase]}。</p> : <>
          <div className="visit-task-title"><h3>{task.name}</h3><Tag>{task.required ? "必做" : "选做"}</Tag></div>
          <div className="visit-task-completion"><span>{task.done ? <><CheckOutlined /> 已确认 · <Person name={nameOf(task, "done_by")} /> {dateText(task.done_at)}</> : taskSummary(task)}</span>
            {!readOnly && <Button type={task.done ? "default" : "primary"} loading={busy} onClick={() => run(() => put(`${base}/visit-tasks/${task.id}/done`, { done: !task.done }))}>{task.done ? "重新编辑" : "确认完成事务"}</Button>}
          </div>
          {task.kind === "inspection" && <div className="visit-check-list">{inspectionRows.map(check => { const previous = previousCheck(check); return <article className="visit-check-card" key={check.id} aria-label={check.name}><div className="visit-check-title"><strong>{check.name}</strong><span className={`visit-result result-${check.result}`}>{resultNames[check.result]}</span></div><div className="visit-check-tags">{check.required && <span>必检</span>}{check.safety && <Tag>安全要点</Tag>}</div>{check.description && <p className="muted">{check.description}</p>}{check.note && <p>{check.note}</p>}{check.checked_at && <p className="visit-byline"><Person name={nameOf(check, "checked_by")} /> · {dateText(check.checked_at)}</p>}
            {attached("visit-check", check.id).length > 0 && <FileArea compact readOnly projectId={projectId} ownerKind="visit-check" ownerId={check.id} files={attached("visit-check", check.id)} onRefresh={() => void onRefresh()} />}
            {previous && <details className="visit-previous"><summary>对照上次撤场 · {previous.visit.departure_on}</summary><p><span className={`visit-result result-${previous.check.result}`}>{resultNames[previous.check.result]}</span>{previous.check.note && ` · ${previous.check.note}`}</p><FileArea compact readOnly projectId={projectId} ownerKind="visit-check" ownerId={previous.check.id} files={attached("visit-check", previous.check.id)} onRefresh={() => {}} /></details>}
            {!taskReadOnly && <Button onClick={() => openCheck(check)} aria-label={`记录${check.name}结果`}>{check.result === "pending" ? "记录检查结果" : "修改结果 / 照片"}</Button>}
          </article>; })}</div>}
          {task.kind === "backup" && <p className="muted">上传本次从{task.vehicle_no ? "车辆" : "现场系统"}导出的备份文件后，可确认完成。</p>}
          <section className="visit-task-note"><div className="visit-section-heading"><h4>{task.kind === "backup" ? "备份说明" : "事务说明 / 交接记录"}</h4>{!taskReadOnly && <Button type="text" onClick={() => { setError(""); setNoteConflict(undefined); setNoteDraft({ original: { ...task }, note: task.note || "" }); }}>填写说明</Button>}</div><p className={task.note ? "" : "muted"}>{task.note || (task.kind === "backup" ? "可记录设备版本、备份范围、存放位置与恢复注意事项。" : "可记录现场情况、交接对象、本次工作和需要跟进的事项。")}</p></section>
          <section className="visit-task-files"><h4>{task.kind === "backup" ? "备份文件" : "附件与交接照片"}</h4>{taskReadOnly && !attached("visit-task", task.id).length && <p className="muted">没有附件。</p>}<FileArea compact readOnly={taskReadOnly} projectId={projectId} ownerKind="visit-task" ownerId={task.id} files={attached("visit-task", task.id)} onRefresh={() => void onRefresh()} /></section>
          {task.kind === "inspection" && <Link className="visit-issues-link" to={`/projects/${projectId}/issues`}>到项目问题中跟进异常</Link>}
        </>}</section>
      </Drawer>
    </>}
    {showError && (!visit || !vehicleId) && <Alert type="error" showIcon message={actionError} />}
    <Modal title={visits.length ? "登记再次进场" : "登记首次进场"} open={!!createDraft} onCancel={() => closeDraft(() => setCreateDraft(undefined))} okText="登记并生成进场事务" confirmLoading={busy} onOk={() => {
      if (!createDraft) return;
      if (!createDraft.entered_on) { setError("请选择进场日期。"); return; }
      void run(() => post(`${base}/site-visits`, createDraft), () => { navigateVisit(createDraft.id, "entry"); setCreateDraft(undefined); });
    }}><div className="visit-form">{createDraft && <><label>进场日期<Input type="date" aria-label="进场日期" value={createDraft.entered_on} onChange={event => setCreateDraft({ ...createDraft, entered_on: event.target.value })} /></label><label>本次进场说明<Input.TextArea aria-label="本次进场说明" value={createDraft.entry_note} onChange={event => setCreateDraft({ ...createDraft, entry_note: event.target.value })} autoSize={{ minRows: 2, maxRows: 5 }} placeholder="本次进场原因、计划工作与现场情况" /></label><fieldset><legend>本次需要检查的车辆</legend>{snapshot.vehicles.length ? <Checkbox.Group value={createDraft.vehicle_ids} onChange={values => setCreateDraft({ ...createDraft, vehicle_ids: values as string[] })} options={snapshot.vehicles.map(vehicle => ({ value: vehicle.id, label: vehicle.vehicle_no }))} /> : <p className="muted">项目还没有车辆，本次仅生成项目交接事务。</p>}</fieldset><p className="muted">为选定车辆生成独立检查项，保留每次进场的结果与照片。</p></>}{error && <Alert type="error" showIcon message={error} />}</div></Modal>
    <Modal title="准备临时撤场" open={!!departureDraft} onCancel={() => closeDraft(() => setDepartureDraft(undefined))} okText="生成撤场检查与备份事务" confirmLoading={busy} onOk={() => {
      if (!departureDraft || !visit) return;
      if (!departureDraft.departure_on || !departureDraft.reason.trim()) { setError("请填写撤场日期和原因。"); return; }
      void run(() => post(`${base}/site-visits/${departureDraft.visitId}/prepare-departure`, { departure_on: departureDraft.departure_on, reason: departureDraft.reason }), () => { navigateVisit(departureDraft.visitId, "departure"); setDepartureDraft(undefined); });
    }}><div className="visit-form">{departureDraft && <><label>计划撤场日期<Input type="date" aria-label="计划撤场日期" value={departureDraft.departure_on} onChange={event => setDepartureDraft({ ...departureDraft, departure_on: event.target.value })} /></label><label>撤场原因<Input.TextArea aria-label="撤场原因" value={departureDraft.reason} onChange={event => setDepartureDraft({ ...departureDraft, reason: event.target.value })} autoSize={{ minRows: 2, maxRows: 5 }} /></label><p>将生成车辆状态检查、每台车参数备份、项目调度备份、地图备份和现场交接事务。</p><p className="muted">先上传备份并确认必做事务，再完成撤场归档。</p></>}{error && <Alert type="error" showIcon message={error} />}</div></Modal>
    <Modal title="添加本次事务" open={!!taskDraft} onCancel={() => closeDraft(() => setTaskDraft(undefined))} okText="添加事务" confirmLoading={busy} onOk={() => {
      if (!taskDraft || !visit) return;
      if (!taskDraft.name.trim()) { setError("请填写事务名称。"); return; }
      void run(() => post(`${base}/site-visits/${taskDraft.visitId}/tasks`, { id: taskDraft.id, name: taskDraft.name, phase: taskDraft.phase, vehicle_id: taskDraft.vehicle_id, required: taskDraft.required }), () => { navigateVisit(taskDraft.visitId, taskDraft.phase, taskDraft.vehicle_id || "project", taskDraft.id); setTaskDraft(undefined); });
    }}><div className="visit-form">{taskDraft && <><label>事务名称<Input aria-label="本次事务名称" value={taskDraft.name} onChange={event => setTaskDraft({ ...taskDraft, name: event.target.value })} /></label><label>关联车辆<Select aria-label="关联车辆" value={taskDraft.vehicle_id || ""} onChange={value => setTaskDraft({ ...taskDraft, vehicle_id: value || undefined })} options={[{ value: "", label: "整个项目" }, ...(visits.find(row => row.id === taskDraft.visitId)?.vehicles || []).map(vehicle => ({ value: vehicle.id, label: vehicle.vehicle_no }))]} /></label><Checkbox checked={taskDraft.required} onChange={event => setTaskDraft({ ...taskDraft, required: event.target.checked })}>必做事务</Checkbox><p className="muted">只加入本批次的{phaseNames[taskDraft.phase]}。</p></>}{error && <Alert type="error" showIcon message={error} />}</div></Modal>
    <Modal title={checkDraft ? `${checkDraft.original.name} · ${activeCheckTask?.vehicle_no || "检查结果"}` : "检查结果"} open={!!checkDraft} onCancel={() => closeDraft(() => setCheckDraft(undefined))} okText="保存检查结果" confirmLoading={busy} okButtonProps={{ disabled: checkReadOnly || !!conflict }} onOk={() => void saveCheck()} width={640}>
      {checkDraft && <div className="visit-form">{checkReadOnly && <Alert type="info" message="此事务已确认或批次已归档，当前填写无法保存。" />}{checkDraft.original.description && <p>{checkDraft.original.description}</p>}<fieldset disabled={busy || checkReadOnly}><legend>本次检查结果</legend><div className="visit-result-options">{(["normal", "abnormal", "unable"] as const).map(value => <button type="button" key={value} aria-pressed={checkDraft.result === value} onClick={() => { setCheckDraft({ ...checkDraft, result: value }); setError(""); }}>{resultNames[value]}</button>)}</div></fieldset><label>检查说明<Input.TextArea aria-label="检查说明" value={checkDraft.note} disabled={busy || checkReadOnly} onChange={event => setCheckDraft({ ...checkDraft, note: event.target.value })} autoSize={{ minRows: 3, maxRows: 8 }} placeholder="记录所见状态；异常或无法检查时请说明具体情况" /></label><div><h4>现场照片与附件</h4><p className="muted">附件上传后立即保存。异常检查在确认事务完成前至少需要一张照片。</p><FileArea compact readOnly={checkReadOnly || busy} projectId={projectId} ownerKind="visit-check" ownerId={checkDraft.original.id} files={attached("visit-check", checkDraft.original.id)} onRefresh={() => void onRefresh()} /></div>{error && <Alert type="error" showIcon message={error} />}{conflict && <div className="visit-conflict"><p>{conflict.label}</p><Button onClick={() => void loadLatestCheck()}>用最新记录</Button><Button onClick={() => void saveCheck(conflict.original)}>用我的内容重试</Button></div>}</div>}
    </Modal>
    <Modal title="事务说明 / 交接记录" open={!!noteDraft} onCancel={() => closeDraft(() => setNoteDraft(undefined))} okText="保存说明" confirmLoading={busy} okButtonProps={{ disabled: noteConflict !== undefined }} onOk={() => void saveNote()}><div className="visit-form">{noteDraft && <Input.TextArea aria-label="事务说明" value={noteDraft.note} onChange={event => setNoteDraft({ ...noteDraft, note: event.target.value })} autoSize={{ minRows: 4, maxRows: 10 }} />}{error && <Alert type="error" showIcon message={error} />}{noteConflict !== undefined && noteDraft && <div className="visit-conflict"><p>最新说明：{noteConflict || "空"}</p><Button onClick={() => { setNoteDraft({ original: { ...noteDraft.original, note: noteConflict }, note: noteConflict }); setNoteConflict(undefined); setError(""); }}>用最新说明</Button><Button onClick={() => void saveNote(noteConflict)}>用我的说明重试</Button></div>}</div></Modal>
  </section>;
}
