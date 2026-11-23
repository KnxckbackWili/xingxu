import { useEffect, useId, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { CalendarOutlined } from "@ant-design/icons";
import { ApiError, patch } from "../api/client";
import type { Project } from "../api/types";
import "./project-acceptance-date.css";

type Props = { project: Project; onSaved: (project: Project) => void };
type CalendarDate = string | null;

const dayMs = 24 * 60 * 60 * 1000;
const shanghaiOffsetMs = 8 * 60 * 60 * 1000;
const postAcceptanceStatuses = new Set(["验收盖章", "售后"]);

function shanghaiDay(now: number) {
  return Math.floor((now + shanghaiOffsetMs) / dayMs);
}

function useAcceptanceReminder(project: Project) {
  const due = project.expected_acceptance_date;
  const tracking = Boolean(due && !project.is_closed && !postAcceptanceStatuses.has(project.status_label?.trim() ?? ""));
  const [today, setToday] = useState(() => shanghaiDay(Date.now()));

  useEffect(() => {
    if (!tracking) return;
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      const day = shanghaiDay(now);
      setToday(day);
      const nextMidnight = (day + 1) * dayMs - shanghaiOffsetMs;
      timer = window.setTimeout(refresh, nextMidnight - now);
    };
    const onVisible = () => { if (!document.hidden) refresh(); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [tracking]);

  if (!tracking || !due) return "";
  // An ISO calendar date at UTC midnight gives its day number, independent of the viewer's timezone.
  const daysLeft = Date.parse(due + "T00:00:00Z") / dayMs - today;
  if (!Number.isFinite(daysLeft) || daysLeft > 14) return "";
  if (daysLeft === 0) return "今天验收";
  return daysLeft > 0 ? `还有 ${daysLeft} 天` : `已超期 ${-daysLeft} 天`;
}

function DateEditor({project, onSaved, onClose}: Props & {onClose: () => void}) {
  const id = useId();
  const [original] = useState(project.expected_acceptance_date ?? null);
  const [draft, setDraft] = useState<CalendarDate>(original);
  const [invalid, setInvalid] = useState(false);
  const [conflict, setConflict] = useState<{current: CalendarDate; changedBy: string}>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const from = conflict ? conflict.current : original;
  const saveDisabled = invalid || (!conflict && draft === original);

  const save = async (to: CalendarDate) => {
    if (busy.current) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续保存。"); return; }
    setError("");
    busy.current = true;
    setSaving(true);
    try {
      const updated = await patch(`/projects/${project.id}`, {expected_acceptance_date: {from, to}});
      onSaved(updated);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.detail?.field === "expected_acceptance_date") {
        setConflict({current: e.detail.current, changedBy: e.detail.changed_by || "同事"});
      } else setError((e as Error).message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return <Modal open title={`预计验收时间 · ${project.name}`} width={380}
    onCancel={() => { if (!busy.current) onClose(); }} cancelText="取消" cancelButtonProps={{disabled: saving}}
    okText={conflict ? "保存我的日期" : "保存日期"} okButtonProps={{disabled: saveDisabled}} confirmLoading={saving}
    onOk={() => { if (!saveDisabled) void save(draft); }}>
    <div className="acceptance-date-editor">
      <label htmlFor={id}>预计验收时间</label>
      <div className="acceptance-date-input">
        <Input type="date" id={id} autoFocus disabled={saving} value={draft ?? ""} min="0001-01-01" max="9999-12-31"
          aria-invalid={invalid} status={invalid ? "error" : undefined}
          onChange={e => { setDraft(e.target.value || null); setInvalid(!e.target.validity.valid); }}
          onPressEnter={() => { if (!conflict && !saveDisabled) void save(draft); }} />
        <Button type="link" disabled={saving || (!draft && !invalid)} onClick={() => { setDraft(null); setInvalid(false); }}>清空日期</Button>
      </div>
      {invalid && <small role="alert">请输入完整日期</small>}
      {error && <Alert type="error" message={error} />}
      {conflict && <Alert type="warning" message={`${conflict.changedBy}刚将预计验收时间${conflict.current ? `改为 ${conflict.current}` : "清空"}`}
        action={<Button type="link" size="small" disabled={saving} onClick={() => void save(conflict.current)}>保留最新日期</Button>} />}
    </div>
  </Modal>;
}

export function ProjectAcceptanceDate({project, onSaved}: Props) {
  const [open, setOpen] = useState(false);
  const date = project.expected_acceptance_date;
  const reminder = useAcceptanceReminder(project);
  const reminderId = useId();
  return <div className="project-acceptance-date">
    <span className="project-acceptance-date-label">预计验收时间</span>
    <button type="button" className="project-acceptance-date-button" data-empty={!date}
      data-reminder={reminder ? true : undefined} aria-describedby={reminder ? reminderId : undefined}
      aria-label={`${project.name}的预计验收时间，${date || "未填写"}`} onClick={() => setOpen(true)}>
      <span className="acceptance-date-value">{date ? <time dateTime={date}>{date}</time> : "未填写"}<CalendarOutlined aria-hidden /></span>
      {reminder && <small id={reminderId}>{reminder}</small>}
    </button>
    {open && <DateEditor project={project} onSaved={onSaved} onClose={() => setOpen(false)} />}
  </div>;
}
