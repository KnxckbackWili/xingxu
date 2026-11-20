import { useId, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { EditOutlined } from "@ant-design/icons";
import { ApiError, patch } from "../api/client";
import { formatYuan, parseYuan } from "../api/money";
import type { Project } from "../api/types";
import "./project-amount.css";

type AmountProps = { project: Project; onSaved: (project: Project) => void };

function ProjectAmountEditor({project, onSaved, onClose}: AmountProps & {onClose: () => void}) {
  const id = useId();
  const [original] = useState(project.amount_fen ?? null);
  const [draft, setDraft] = useState(original === null ? "" : formatYuan(original).replace(/,/g, ""));
  const [conflict, setConflict] = useState<{current: number | null; changedBy: string}>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  let next: number | null = null;
  let invalid = "";
  try { next = parseYuan(draft); } catch (e) { invalid = (e as Error).message; }
  const unchanged = !conflict && next === original;
  const save = async (keepLatest = false) => {
    if (busy.current || (!keepLatest && (invalid || unchanged))) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续保存。"); return; }
    const from = conflict ? conflict.current : original;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const updated = await patch(`/projects/${project.id}`, {amount_fen: {from, to: keepLatest ? from : next}});
      onSaved(updated);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.detail?.field === "amount_fen") {
        setConflict({current: e.detail.current, changedBy: e.detail.changed_by || "同事"});
      } else setError((e as Error).message);
    } finally { busy.current = false; setSaving(false); }
  };
  return <Modal open title={`项目金额 · ${project.name}`} width={400}
    onCancel={() => { if (!busy.current) onClose(); }} cancelText="取消" cancelButtonProps={{disabled: saving}}
    okText={conflict ? "保存我的金额" : "保存金额"} confirmLoading={saving}
    okButtonProps={{disabled: Boolean(invalid) || unchanged}} onOk={() => void save()}>
    <div className="project-amount-editor">
      <label htmlFor={id}>项目金额（元）</label>
      <Input id={id} prefix="¥" inputMode="decimal" autoFocus allowClear placeholder="选填，精确到分"
        value={draft} disabled={saving} status={invalid ? "error" : undefined}
        aria-invalid={Boolean(invalid)} aria-describedby={invalid ? id + "-error" : undefined}
        onChange={e => setDraft(e.target.value)} onPressEnter={e => {
          if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !conflict) void save();
        }} />
      {invalid && <small id={id + "-error"} role="alert">{invalid}</small>}
      {error && <Alert type="error" message={error} />}
      {conflict && <Alert type="warning"
        message={`${conflict.changedBy}刚${conflict.current === null ? "清空了项目金额" : `将项目金额改为 ¥${formatYuan(conflict.current)}`}`}
        action={<Button size="small" type="link" disabled={saving} onClick={() => void save(true)}>保留最新金额</Button>} />}
    </div>
  </Modal>;
}

export function ProjectAmount({project, onSaved}: AmountProps) {
  const [editing, setEditing] = useState(false);
  const amount = project.amount_fen == null ? "未填写" : "¥" + formatYuan(project.amount_fen);
  return <div className="project-amount">
    <span className="project-amount-label">项目金额</span>
    <button type="button" className="project-amount-button" data-empty={project.amount_fen == null}
      aria-label={`${project.name}的项目金额，${amount}`} title="编辑项目金额" onClick={() => setEditing(true)}>
      <span>{amount}</span><EditOutlined aria-hidden />
    </button>
    {editing && <ProjectAmountEditor project={project} onSaved={onSaved} onClose={() => setEditing(false)} />}
  </div>;
}
