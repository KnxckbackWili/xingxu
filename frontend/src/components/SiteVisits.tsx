import { useEffect, useRef, useState } from "react";
import { Link, useBlocker } from "react-router-dom";
import { Alert, Button, Checkbox, Input, Modal, Select, Tag, message } from "antd";
import { ArrowLeftOutlined, CheckOutlined, DownloadOutlined, PlusOutlined } from "@ant-design/icons";
import { ApiError, api, download, patch, post, put } from "../api/client";
import { dateText, uuid, type Row, type SiteVisit, type Snapshot, type VisitCheck, type VisitTask } from "../api/types";
import { FileArea } from "./Shared";
import { EditableCell } from "./EditableGrid";
import Person from "./Person";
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
  const visits = [...(snapshot.site_visits || [])].sort((a, b) => b.sequence - a.sequence);
  const tasks = snapshot.visit_tasks || [];
  const checks = snapshot.visit_checks || [];
  const files = snapshot.files.filter(file => !file.deleted_at);
  const [visitId, setVisitId] = useState(() => visits[0]?.id || "");
  const [taskId, setTaskId] = useState("");
  const [phase, setPhase] = useState<"entry" | "departure">("entry");
  const [vehicleId, setVehicleId] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);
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
  const visit = visits.find(row => row.id === visitId) || visits[0];
  useEffect(() => { if (!visitId && visits[0]) setVisitId(visits[0].id); }, [visitId, visits[0]?.id]);
  const current = visits.find(row => row.status !== "departed");
  const visitTasks = tasks.filter(task => task.visit_id === visit?.id).sort((a, b) => a.sort_order - b.sort_order);
  const selectedVehicle = visit?.vehicles.find(vehicle => vehicle.id === vehicleId);
  const filteredTasks = visitTasks.filter(task => task.phase === phase && (!vehicleId || (vehicleId === "project" ? !task.vehicle_id && !task.vehicle_no : task.vehicle_id === vehicleId || (!task.vehicle_id && !!task.vehicle_no && task.vehicle_no === selectedVehicle?.vehicle_no))));
  const task = filteredTasks.find(row => row.id === taskId) || filteredTasks[0];
  const readOnly = visit?.status === "departed";
  const taskReadOnly = readOnly || !!task?.done;
  const dirty = !!(checkDraft && (checkDraft.result !== checkDraft.original.result || checkDraft.note !== (checkDraft.original.note || "")))
    || !!(noteDraft && noteDraft.note !== (noteDraft.original.note || "")) || !!createDraft || !!departureDraft || !!taskDraft;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => (dirtyRef.current || busyRef.current) && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (busyRef.current) { blocker.reset(); message.info("正在保存，请稍候。"); return; }
    const modal = Modal.confirm({ title: "还有未保存的填写内容", content: "离开会放弃当前填写，已经上传的附件会保留。", okText: "放弃并离开", cancelText: "继续填写", onOk: () => blocker.proceed(), onCancel: () => blocker.reset() });
    return () => modal.destroy();
  }, [blocker]);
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
    try { await action(); done?.(); await onRefresh(); }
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

  return <div className="site-visits">
    <div className="visit-page-heading"><div><h2>进退场记录</h2><p>每次进场独立点检，撤场前上传参数备份并保存交接记录。</p></div><div className="visit-actions">
      {!current && <Button type="primary" icon={<PlusOutlined />} disabled={busy} onClick={openCreate}>{visits.length ? "再次进场" : "登记首次进场"}</Button>}
      {current && visit?.id !== current.id && <Button onClick={() => { setVisitId(current.id); setTaskId(""); setVehicleId(""); setPhase(current.status === "preparing_departure" ? "departure" : "entry"); setMobileDetail(false); }}>查看当前进场</Button>}
      {!!visits.length && <Button icon={<DownloadOutlined />} onClick={() => download(`${base}/site-visits/export.xlsx`)}>导出记录</Button>}
    </div></div>
    {actionError && !checkDraft && !noteDraft && !createDraft && !departureDraft && !taskDraft && <Alert type="error" showIcon message={actionError} />}
    {!visit ? <div className="visit-empty"><h3>还没有登记进场批次</h3><p>登记首次进场后，为选定车辆生成逐项检查和现场交接事务。</p><p>项目原有的事务和记录继续保留。</p></div> : <>
      <section className="visit-context" aria-label="本次进场信息"><div className="visit-context-main"><Select aria-label="选择进场批次" value={visit.id} onChange={value => { setVisitId(value); setTaskId(""); setVehicleId(""); setPhase("entry"); setMobileDetail(false); setActionError(""); }} options={visits.map(row => ({ value: row.id, label: `${visitName(row)} · ${row.entered_on}` }))} /><Tag className={`visit-status visit-status-${visit.status}`}>{statusNames[visit.status]}</Tag><span>{visit.vehicles.length} 台车辆</span></div>
        <div className="visit-context-dates"><div className="visit-context-field"><span>进场日期</span>{readOnly ? <span>{visit.entered_on}</span> : <EditableCell label="进场日期（YYYY-MM-DD）" value={visit.entered_on} onSave={(from, to) => saveVisit("entered_on", from, to)} />}</div>{visit.departure_on && <div className="visit-context-field"><span>{readOnly ? "撤场日期" : "计划撤场"}</span>{readOnly ? <span>{visit.departure_on}</span> : <EditableCell label="计划撤场日期（YYYY-MM-DD）" value={visit.departure_on} onSave={(from, to) => saveVisit("departure_on", from, to)} />}</div>}</div>
        <div className="visit-context-field"><span>进场说明</span>{readOnly ? <span>{visit.entry_note || "未填写"}</span> : <EditableCell label="进场说明" value={visit.entry_note || ""} onSave={(from, to) => saveVisit("entry_note", from, to)} />}</div>
        {visit.status !== "on_site" && <div className="visit-context-field"><span>撤场原因</span>{readOnly ? <span>{visit.departure_reason || "未填写"}</span> : <EditableCell label="撤场原因" value={visit.departure_reason || ""} onSave={(from, to) => saveVisit("departure_reason", from, to)} />}</div>}
        {!readOnly && <div className="visit-context-actions">{visit.status === "on_site" ? <Button onClick={() => { setError(""); setDepartureDraft({ visitId: visit.id, departure_on: today(), reason: "" }); }}>准备临时撤场</Button> : <><span>{pendingDeparture.length ? `还有 ${pendingDeparture.length} 项必做撤场事务待确认` : "必做撤场事务已确认，可完成撤场"}</span><Button type="primary" disabled={busy || !!pendingDeparture.length} onClick={() => Modal.confirm({ title: "完成本次临时撤场？", content: "本批次的点检、备份和附件将保留为只读记录。再次进场时会生成新的事务。", okText: "完成撤场并归档", cancelText: "继续检查", onOk: () => run(() => post(`${base}/site-visits/${visit.id}/complete-departure`)) })}>完成撤场</Button></>}</div>}
        {readOnly && <p className="visit-archive-note">本批次已归档，只能查看和下载。再次进场会生成新的点检与备份记录。</p>}
      </section>
      <div className="visit-phase-tabs" role="group" aria-label="进退场事务分组">{(["entry", "departure"] as const).map(value => <button key={value} aria-pressed={phase === value} onClick={() => { setPhase(value); setTaskId(""); setVehicleId(""); setMobileDetail(false); }}>{phaseNames[value]}<span>{visitTasks.filter(row => row.phase === value && row.done).length} / {visitTasks.filter(row => row.phase === value).length}</span></button>)}</div>
      {phase === "departure" && !visitTasks.some(row => row.phase === "departure") ? <div className="visit-empty"><h3>还没有开始撤场准备</h3><p>准备临时撤场时，会生成逐车状态检查、参数备份和现场交接事务。</p></div> : <div className={`visit-workspace ${mobileDetail ? "show-detail" : ""}`}>
        <aside className="visit-task-nav" aria-label="本批次事务"><div className="visit-task-tools"><Select aria-label="筛选事务车辆" value={vehicleId} onChange={value => { setVehicleId(value); setTaskId(""); }} options={[{ value: "", label: "全部车辆与项目事务" }, { value: "project", label: "仅项目事务" }, ...visit.vehicles.map(vehicle => ({ value: vehicle.id, label: vehicle.vehicle_no }))]} />{!readOnly && <Button icon={<PlusOutlined />} onClick={() => { setError(""); setTaskDraft({ visitId: visit.id, id: uuid(), name: "", phase, vehicle_id: vehicleId && vehicleId !== "project" ? vehicleId : undefined, required: true }); }}>添加本次事务</Button>}</div>
          <div className="visit-task-list">{filteredTasks.map(row => <button key={row.id} className={`visit-task-select ${task?.id === row.id ? "is-selected" : ""}`} aria-current={task?.id === row.id ? "true" : undefined} aria-label={`查看${row.vehicle_no ? row.vehicle_no + " " : ""}${row.name}`} onClick={() => { setTaskId(row.id); setMobileDetail(true); setActionError(""); }}><span className="visit-task-name">{row.vehicle_no && <small>{row.vehicle_no}</small>}<strong>{row.name}</strong></span><span className={`visit-task-state ${row.done ? "is-done" : ""}`}>{row.done ? "已确认" : "待确认"}{!row.required && " · 选做"}</span><span className="visit-task-summary">{taskSummary(row)}</span></button>)}</div>{!filteredTasks.length && <p className="muted">没有符合筛选条件的事务。</p>}
        </aside>
        <section className="visit-task-detail" aria-label="本次事务内容"><Button className="visit-back" type="text" icon={<ArrowLeftOutlined />} onClick={() => setMobileDetail(false)}>返回本批次事务</Button>{!task ? <p className="muted">选择事务查看内容。</p> : <>
          <div className="visit-task-title"><div><span className="visit-scope">{task.vehicle_no || "项目事务"} · {phaseNames[task.phase]}</span><h3>{task.name}</h3></div><Tag>{task.required ? "必做" : "选做"}</Tag></div>
          <div className="visit-task-completion"><span>{task.done ? <><CheckOutlined /> 已确认 · <Person name={nameOf(task, "done_by")} /> {dateText(task.done_at)}</> : "检查、备份和说明填写完毕后，确认完成本项事务。"}</span>{!readOnly && <Button type={task.done ? "default" : "primary"} loading={busy} onClick={() => run(() => put(`${base}/visit-tasks/${task.id}/done`, { done: !task.done }))}>{task.done ? "重新编辑" : "确认完成事务"}</Button>}</div>
          {task.kind === "inspection" && <div className="visit-check-list">{inspectionRows.map(check => { const previous = previousCheck(check); return <article className="visit-check-card" key={check.id} aria-label={check.name}><div className="visit-check-title"><strong>{check.name}</strong><span className={`visit-result result-${check.result}`}>{resultNames[check.result]}</span></div><div className="visit-check-tags">{check.required && <span>必检</span>}{check.safety && <Tag>安全要点</Tag>}</div>{check.description && <p className="muted">{check.description}</p>}{check.note && <p>{check.note}</p>}{check.checked_at && <p className="visit-byline"><Person name={nameOf(check, "checked_by")} /> · {dateText(check.checked_at)}</p>}
            {attached("visit-check", check.id).length > 0 && <FileArea compact readOnly projectId={projectId} ownerKind="visit-check" ownerId={check.id} files={attached("visit-check", check.id)} onRefresh={() => void onRefresh()} />}
            {previous && <details className="visit-previous"><summary>对照上次撤场 · {previous.visit.departure_on}</summary><p><span className={`visit-result result-${previous.check.result}`}>{resultNames[previous.check.result]}</span>{previous.check.note && ` · ${previous.check.note}`}</p><FileArea compact readOnly projectId={projectId} ownerKind="visit-check" ownerId={previous.check.id} files={attached("visit-check", previous.check.id)} onRefresh={() => {}} /></details>}
            {!taskReadOnly && <Button onClick={() => openCheck(check)} aria-label={`记录${check.name}结果`}>{check.result === "pending" ? "记录检查结果" : "修改结果 / 照片"}</Button>}
          </article>; })}</div>}
          {task.kind === "backup" && <div className="visit-backup-intro"><h4>本次撤场参数备份</h4><p>上传从车辆或现场系统导出的实际备份文件。上传后保留文件名、上传人和时间，可再次下载核对。</p><p className="muted">至少上传一个备份文件，再确认完成此事务。</p></div>}
          <section className="visit-task-note"><div className="visit-section-heading"><h4>{task.kind === "backup" ? "备份说明" : "事务说明 / 交接记录"}</h4>{!taskReadOnly && <Button type="text" onClick={() => { setError(""); setNoteConflict(undefined); setNoteDraft({ original: { ...task }, note: task.note || "" }); }}>填写说明</Button>}</div><p className={task.note ? "" : "muted"}>{task.note || (task.kind === "backup" ? "可记录设备版本、备份范围、存放位置与恢复注意事项。" : "可记录现场情况、交接对象、本次工作和需要跟进的事项。")}</p></section>
          <section className="visit-task-files"><h4>{task.kind === "backup" ? "备份文件" : "附件与交接照片"}</h4>{taskReadOnly && !attached("visit-task", task.id).length && <p className="muted">没有附件。</p>}<FileArea compact readOnly={taskReadOnly} projectId={projectId} ownerKind="visit-task" ownerId={task.id} files={attached("visit-task", task.id)} onRefresh={() => void onRefresh()} /></section>
          {task.kind === "inspection" && <Link className="visit-issues-link" to={`/projects/${projectId}/issues`}>到项目问题中跟进异常</Link>}
        </>}</section>
      </div>}
    </>}
    <Modal title={visits.length ? "登记再次进场" : "登记首次进场"} open={!!createDraft} onCancel={() => closeDraft(() => setCreateDraft(undefined))} okText="登记并生成进场事务" confirmLoading={busy} onOk={() => {
      if (!createDraft) return;
      if (!createDraft.entered_on) { setError("请选择进场日期。"); return; }
      void run(() => post(`${base}/site-visits`, createDraft), () => { setVisitId(createDraft.id); setPhase("entry"); setVehicleId(""); setTaskId(""); setMobileDetail(false); setCreateDraft(undefined); });
    }}><div className="visit-form">{createDraft && <><label>进场日期<Input type="date" aria-label="进场日期" value={createDraft.entered_on} onChange={event => setCreateDraft({ ...createDraft, entered_on: event.target.value })} /></label><label>本次进场说明<Input.TextArea aria-label="本次进场说明" value={createDraft.entry_note} onChange={event => setCreateDraft({ ...createDraft, entry_note: event.target.value })} autoSize={{ minRows: 2, maxRows: 5 }} placeholder="本次进场原因、计划工作与现场情况" /></label><fieldset><legend>本次需要检查的车辆</legend>{snapshot.vehicles.length ? <Checkbox.Group value={createDraft.vehicle_ids} onChange={values => setCreateDraft({ ...createDraft, vehicle_ids: values as string[] })} options={snapshot.vehicles.map(vehicle => ({ value: vehicle.id, label: vehicle.vehicle_no }))} /> : <p className="muted">项目还没有车辆，本次仅生成项目交接事务。</p>}</fieldset><p className="muted">为选定车辆生成独立检查项，保留每次进场的结果与照片。</p></>}{error && <Alert type="error" showIcon message={error} />}</div></Modal>
    <Modal title="准备临时撤场" open={!!departureDraft} onCancel={() => closeDraft(() => setDepartureDraft(undefined))} okText="生成撤场检查与备份事务" confirmLoading={busy} onOk={() => {
      if (!departureDraft || !visit) return;
      if (!departureDraft.departure_on || !departureDraft.reason.trim()) { setError("请填写撤场日期和原因。"); return; }
      void run(() => post(`${base}/site-visits/${departureDraft.visitId}/prepare-departure`, { departure_on: departureDraft.departure_on, reason: departureDraft.reason }), () => { setPhase("departure"); setVehicleId(""); setTaskId(""); setMobileDetail(false); setDepartureDraft(undefined); });
    }}><div className="visit-form">{departureDraft && <><label>计划撤场日期<Input type="date" aria-label="计划撤场日期" value={departureDraft.departure_on} onChange={event => setDepartureDraft({ ...departureDraft, departure_on: event.target.value })} /></label><label>撤场原因<Input.TextArea aria-label="撤场原因" value={departureDraft.reason} onChange={event => setDepartureDraft({ ...departureDraft, reason: event.target.value })} autoSize={{ minRows: 2, maxRows: 5 }} /></label><p>将生成车辆状态检查、每台车参数备份、项目调度备份、地图备份和现场交接事务。</p><p className="muted">先上传备份并确认必做事务，再完成撤场归档。</p></>}{error && <Alert type="error" showIcon message={error} />}</div></Modal>
    <Modal title="添加本次事务" open={!!taskDraft} onCancel={() => closeDraft(() => setTaskDraft(undefined))} okText="添加事务" confirmLoading={busy} onOk={() => {
      if (!taskDraft || !visit) return;
      if (!taskDraft.name.trim()) { setError("请填写事务名称。"); return; }
      void run(() => post(`${base}/site-visits/${taskDraft.visitId}/tasks`, { id: taskDraft.id, name: taskDraft.name, phase: taskDraft.phase, vehicle_id: taskDraft.vehicle_id, required: taskDraft.required }), () => { setTaskId(taskDraft.id); setVehicleId(""); setTaskDraft(undefined); setMobileDetail(true); });
    }}><div className="visit-form">{taskDraft && <><label>事务名称<Input aria-label="本次事务名称" value={taskDraft.name} onChange={event => setTaskDraft({ ...taskDraft, name: event.target.value })} /></label><label>关联车辆<Select aria-label="关联车辆" value={taskDraft.vehicle_id || ""} onChange={value => setTaskDraft({ ...taskDraft, vehicle_id: value || undefined })} options={[{ value: "", label: "整个项目" }, ...(visit?.vehicles || []).map(vehicle => ({ value: vehicle.id, label: vehicle.vehicle_no }))]} /></label><Checkbox checked={taskDraft.required} onChange={event => setTaskDraft({ ...taskDraft, required: event.target.checked })}>必做事务</Checkbox><p className="muted">只加入本批次的{phaseNames[taskDraft.phase]}。</p></>}{error && <Alert type="error" showIcon message={error} />}</div></Modal>
    <Modal title={checkDraft ? `${checkDraft.original.name} · ${activeCheckTask?.vehicle_no || "检查结果"}` : "检查结果"} open={!!checkDraft} onCancel={() => closeDraft(() => setCheckDraft(undefined))} okText="保存检查结果" confirmLoading={busy} okButtonProps={{ disabled: checkReadOnly || !!conflict }} onOk={() => void saveCheck()} width={640}>
      {checkDraft && <div className="visit-form">{checkReadOnly && <Alert type="info" message="此事务已确认或批次已归档，当前填写无法保存。" />}{checkDraft.original.description && <p>{checkDraft.original.description}</p>}<fieldset disabled={busy || checkReadOnly}><legend>本次检查结果</legend><div className="visit-result-options">{(["normal", "abnormal", "unable"] as const).map(value => <button type="button" key={value} aria-pressed={checkDraft.result === value} onClick={() => { setCheckDraft({ ...checkDraft, result: value }); setError(""); }}>{resultNames[value]}</button>)}</div></fieldset><label>检查说明<Input.TextArea aria-label="检查说明" value={checkDraft.note} disabled={busy || checkReadOnly} onChange={event => setCheckDraft({ ...checkDraft, note: event.target.value })} autoSize={{ minRows: 3, maxRows: 8 }} placeholder="记录所见状态；异常或无法检查时请说明具体情况" /></label><div><h4>现场照片与附件</h4><p className="muted">附件上传后立即保存。异常检查在确认事务完成前至少需要一张照片。</p><FileArea compact readOnly={checkReadOnly || busy} projectId={projectId} ownerKind="visit-check" ownerId={checkDraft.original.id} files={attached("visit-check", checkDraft.original.id)} onRefresh={() => void onRefresh()} /></div>{error && <Alert type="error" showIcon message={error} />}{conflict && <div className="visit-conflict"><p>{conflict.label}</p><Button onClick={() => void loadLatestCheck()}>用最新记录</Button><Button onClick={() => void saveCheck(conflict.original)}>用我的内容重试</Button></div>}</div>}
    </Modal>
    <Modal title="事务说明 / 交接记录" open={!!noteDraft} onCancel={() => closeDraft(() => setNoteDraft(undefined))} okText="保存说明" confirmLoading={busy} okButtonProps={{ disabled: noteConflict !== undefined }} onOk={() => void saveNote()}><div className="visit-form">{noteDraft && <Input.TextArea aria-label="事务说明" value={noteDraft.note} onChange={event => setNoteDraft({ ...noteDraft, note: event.target.value })} autoSize={{ minRows: 4, maxRows: 10 }} />}{error && <Alert type="error" showIcon message={error} />}{noteConflict !== undefined && noteDraft && <div className="visit-conflict"><p>最新说明：{noteConflict || "空"}</p><Button onClick={() => { setNoteDraft({ original: { ...noteDraft.original, note: noteConflict }, note: noteConflict }); setNoteConflict(undefined); setError(""); }}>用最新说明</Button><Button onClick={() => void saveNote(noteConflict)}>用我的说明重试</Button></div>}</div></Modal>
  </div>;
}
