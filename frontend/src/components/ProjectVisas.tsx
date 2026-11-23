import { useEffect, useId, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { EditOutlined, GlobalOutlined, PlusOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { ApiError, patch } from "../api/client";
import { visaStatuses, type Project, type VisaRecord } from "../api/types";
import { PersonBadge } from "./Person";
import "./project-visas.css";

type Props = { project: Project; onSaved: (project: Project) => void; compact?: boolean };
type EditSession = { base: VisaRecord[]; original?: VisaRecord };
type DisplayStatus = VisaRecord["status"] | "已过期";
const displayOrder: DisplayStatus[] = ["已过期", "未获签", "待办理", "办理中", "已出签", "免签"];
const emptyRecord: VisaRecord = {person: "", destination: "", status: "待办理", valid_until: null};

function statusOn(row: VisaRecord, today: string): DisplayStatus {
  return row.status === "已出签" && row.valid_until && row.valid_until < today ? "已过期" : row.status;
}

function useVisaToday(records: VisaRecord[]) {
  const today = dayjs().format("YYYY-MM-DD");
  const [, refresh] = useState(0);
  let nearest = "";
  for (const row of records) {
    const date = row.valid_until;
    if (row.status === "已出签" && date && date >= today && (!nearest || date < nearest)) nearest = date;
  }
  useEffect(() => {
    if (!nearest) return;
    let timer: number;
    function check() {
      window.clearTimeout(timer);
      const remaining = dayjs(nearest).add(1, "day").startOf("day").valueOf() - Date.now();
      if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
      else refresh(count => count + 1);
    }
    const onVisible = () => { if (!document.hidden) check(); };
    check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, [nearest]);
  return today;
}

function sameKey(a: VisaRecord, b: VisaRecord) {
  return a.person === b.person && a.destination === b.destination;
}

function StatusBadge({status, count}: {status: DisplayStatus; count?: number}) {
  return <span className="visa-status" data-status={status}>{status}{count !== undefined && ` ${count}`}</span>;
}

function VisaEditor({project, session, onSaved, onBack}: Props & {session: EditSession; onBack: () => void}) {
  const {original} = session;
  const [draft, setDraft] = useState(original ?? emptyRecord);
  const [conflict, setConflict] = useState<{current: VisaRecord[]; author: string}>();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [badDate, setBadDate] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const id = useId();
  const base = conflict?.current ?? session.base;
  const currentIndex = original ? base.findIndex(row => sameKey(row, original)) : -1;
  const current = base[currentIndex];
  const value = {...draft, person: draft.person.trim(), destination: draft.destination.trim()};
  const duplicate = base.some((row, index) => index !== currentIndex && sameKey(row, value));
  const unchanged = original && sameKey(original, value) && original.status === value.status && original.valid_until === value.valid_until;
  const full = currentIndex < 0 && base.length >= 100;
  const invalid = !value.person || !value.destination || badDate || duplicate || full;
  const names = [...new Set([...(project.personnel ?? []), ...base.map(row => row.person)])];
  const destinations = [...new Set(base.map(row => row.destination))];

  async function save(keepLatest = false) {
    if (busy.current || (!keepLatest && !removing && (invalid || (unchanged && !conflict)))) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续保存。"); return; }
    const next = [...base];
    if (!keepLatest) {
      if (removing) {
        if (currentIndex >= 0) next.splice(currentIndex, 1);
      } else if (currentIndex < 0) next.push(value);
      else next[currentIndex] = value;
    }
    setError("");
    busy.current = true;
    setSaving(true);
    try {
      const updated = await patch(`/projects/${project.id}`, {visa_records: {from: base, to: next}});
      onSaved(updated);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.detail?.field === "visa_records") {
        setConflict({current: e.detail.current, author: e.detail.changed_by || "同事"});
      } else setError((e as Error).message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const actionLabel = removing ? "确认移除" : conflict ? "保存我的修改" : "保存签证";
  const conflictDescription = current
    ? `${current.person} · ${current.destination}，${current.status}${current.valid_until ? `，有效期至 ${current.valid_until}` : ""}`
    : original ? "原记录已移除。" : "其他人登记的记录会保留。";
  return <Modal open title={`${original ? "编辑签证" : "登记签证"} · ${project.name}`} width={480}
    onCancel={() => { if (!busy.current) onBack(); }} footer={null}>
    <form className="visa-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      {removing && original ? <p className="visa-remove-prompt">移除{original.person}前往{original.destination}的签证记录？</p> :
        <div className="visa-fields">
          <label>出行人员
            <Input autoFocus list={id + "-people"} value={draft.person} maxLength={100} disabled={saving}
              placeholder="选择或输入姓名" onChange={e => setDraft({...draft, person: e.target.value})} />
          </label>
          <datalist id={id + "-people"}>{names.map(name => <option key={name} value={name} />)}</datalist>
          <label>目的地
            <Input list={id + "-places"} value={draft.destination} maxLength={100} disabled={saving}
              placeholder="国家或地区" onChange={e => setDraft({...draft, destination: e.target.value})} />
          </label>
          <datalist id={id + "-places"}>{destinations.map(place => <option key={place} value={place} />)}</datalist>
          <label>办理状态
            <select value={draft.status} disabled={saving} onChange={e => setDraft({...draft, status: e.target.value as VisaRecord["status"]})}>
              {visaStatuses.map(status => <option key={status}>{status}</option>)}
            </select>
          </label>
          <label>有效期至（选填）
            <Input type="date" value={draft.valid_until ?? ""} disabled={saving} min="0001-01-01" max="9999-12-31"
              onChange={e => { setBadDate(!e.target.validity.valid); setDraft({...draft, valid_until: e.target.value || null}); }} />
          </label>
        </div>}
      {!removing && duplicate && <small role="alert">该人员在此目的地已有签证记录，请编辑已有记录。</small>}
      {!removing && full && <small role="alert">每个项目最多登记 100 条签证记录。</small>}
      {error && <Alert type="error" message={error} />}
      {conflict && <Alert type="warning" message={`${conflict.author}刚更新了签证情况`} description={conflictDescription}
        action={<Button type="link" size="small" disabled={saving} onClick={() => void save(true)}>保留最新记录</Button>} />}
      <div className="visa-actions">
        {original && !removing && <Button className="visa-remove" danger type="text" disabled={saving}
          onClick={() => setRemoving(true)}>移除记录</Button>}
        <Button disabled={saving} onClick={() => removing ? setRemoving(false) : onBack()}>取消</Button>
        <Button htmlType="submit" type="primary" aria-label={actionLabel} loading={saving} danger={removing}
          disabled={!removing && (invalid || Boolean(unchanged && !conflict))}>
          {actionLabel}
        </Button>
      </div>
    </form>
  </Modal>;
}

export function ProjectVisaEditor({project, onSaved, onClose}: Props & {onClose: () => void}) {
  const records = project.visa_records ?? [];
  const [view, setView] = useState<"list" | EditSession>(() => records.length ? "list" : {base: records});
  const today = useVisaToday(records);
  return <>
    {view === "list" && <Modal open title={`签证情况 · ${project.name}`} width={520} onCancel={onClose}
      footer={<Button type="primary" icon={<PlusOutlined aria-hidden />} disabled={records.length >= 100}
        onClick={() => setView({base: records})}>登记签证</Button>}>
      <ul aria-label="签证记录" className="visa-records">
        {records.map(row => <li key={JSON.stringify([row.person, row.destination])}>
          <button type="button" onClick={() => setView({base: records, original: row})} aria-label={`编辑${row.person}前往${row.destination}的签证`}>
            <span className="visa-who"><PersonBadge name={row.person} /><span>{row.destination}</span></span>
            {row.valid_until && <time dateTime={row.valid_until}>有效期至 {row.valid_until}</time>}
            <StatusBadge status={statusOn(row, today)} /><EditOutlined aria-hidden />
          </button>
        </li>)}
      </ul>
    </Modal>}
    {view !== "list" && <VisaEditor project={project} session={view}
      onBack={() => { if (records.length) setView("list"); else onClose(); }}
      onSaved={updated => { onSaved(updated); if (updated.visa_records?.length) setView("list"); else onClose(); }} />}
  </>;
}

export function ProjectVisas({project, compact, onSaved, showEmpty = false}: Props & {showEmpty?: boolean}) {
  const [open, setOpen] = useState(false);
  const records = project.visa_records ?? [];
  const today = useVisaToday(records);
  if (compact && !records.length && !showEmpty && !open) return null;
  const destinations = [...new Set(records.map(row => row.destination))];
  const placeLabel = destinations.slice(0, 2).join("、") + (destinations.length > 2 ? `等 ${destinations.length} 地` : "");
  const counts = new Map<DisplayStatus, number>();
  for (const row of records) {
    const status = statusOn(row, today);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const statuses = displayOrder.filter(status => counts.has(status));
  return <>
    <button type="button" className={`project-visas${compact ? " is-compact" : ""}${records.length ? "" : " is-empty"}`}
      aria-label={records.length ? undefined : `${project.name}的签证情况，登记签证`}
      onClick={() => setOpen(true)}>
      {(!compact || records.length > 0) && <span className="visa-label"><GlobalOutlined aria-hidden />签证情况</span>}
      {!records.length ? <span className="visa-empty"><PlusOutlined aria-hidden />登记签证</span> : <>
        <span className="visa-destination">{placeLabel}{records.length === 1 && ` · ${records[0].person}`}</span>
        {statuses.map(status => <StatusBadge key={status} status={status} count={records.length > 1 ? counts.get(status) : undefined} />)}
      </>}
    </button>
    {open && <ProjectVisaEditor project={project} onSaved={onSaved} onClose={() => setOpen(false)} />}
  </>;
}
