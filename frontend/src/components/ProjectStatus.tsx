import { useRef, useState, type CSSProperties } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { DownOutlined, PlusOutlined, SafetyCertificateFilled } from "@ant-design/icons";
import { ApiError, patch } from "../api/client";
import type { Project } from "../api/types";

const statusTones = new Map([
  ["未进场", "slate"], ["调试", "blue"], ["联调", "violet"], ["试运行", "cyan"],
  ["验收", "green"], ["验收盖章", "emerald"], ["售后", "pink"], ["暂停", "red"],
]);
export const presetProjectStatuses = Array.from(statusTones.keys());

function customStatusStyle(label: string): CSSProperties {
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  // Keep free-text labels outside the green and red ranges reserved for 验收 and 暂停.
  return { "--agv-status-hue": 175 + hash % 135 } as CSSProperties;
}

export function ProjectStatusButton({ project, onEdit }: { project: Project; onEdit: () => void }) {
  const value = project.status_label || "";
  const tone = statusTones.get(value) ?? (value ? "custom" : "neutral");
  return <button type="button" className="overview-status-button project-status-tone" data-tone={tone}
    style={tone === "custom" ? customStatusStyle(value) : undefined}
    aria-label={`${project.name}的项目状态，${value || "未设置"}`} title={value || "设置项目状态"} onClick={onEdit}>
    {!value && <PlusOutlined aria-hidden />}
    {value === "验收盖章" && <SafetyCertificateFilled aria-hidden />}
    <span>{value || "设置状态"}</span>
    {value && <DownOutlined aria-hidden />}
  </button>;
}

export function ProjectStatusEditor({ project, onClose, onSaved }: {
  project: Project;
  onClose: () => void;
  onSaved: (project: Project) => void;
}) {
  const [original, setOriginal] = useState(project.status_label || "");
  const [value, setValue] = useState(original);
  const [conflict, setConflict] = useState<{ current: string; changedBy: string }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const next = value.trim();
  const tooLong = Array.from(next).length > 40;
  const save = async (from: string) => {
    if (busy.current || tooLong) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续保存。"); return; }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await patch(`/projects/${project.id}`, {status_label: {from, to: next}});
      onSaved(result);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && failure.detail?.field === "status_label") {
        setConflict({current: failure.detail.current || "", changedBy: failure.detail.changed_by || "同事"});
      } else setError((failure as Error).message);
    } finally { busy.current = false; setSaving(false); }
  };
  return <Modal open title={`项目状态 · ${project.name}`} width={420}
    onCancel={() => { if (!busy.current) onClose(); }} cancelText="取消" cancelButtonProps={{ disabled: saving }}
    okText={conflict ? "保存我的状态" : "保存状态"} confirmLoading={saving}
    okButtonProps={{disabled: tooLong || (!conflict && next === original)}}
    onOk={() => void save(conflict?.current ?? original)}>
    <div className="overview-status-editor">
      <label htmlFor="project-status-input">项目状态</label>
      <Input id="project-status-input" autoFocus allowClear placeholder="填写状态，或从下方选择"
        value={value} disabled={saving} status={tooLong ? "error" : undefined}
        onChange={e => setValue(e.target.value)} onPressEnter={e => {
          if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && !conflict && next !== original) void save(original);
        }} />
      {tooLong && <span role="alert">项目状态最多 40 个字</span>}
      <div role="group" aria-label="常用状态" className="overview-status-choices">{Array.from(statusTones, ([status, tone]) =>
        <button type="button" key={status} className="project-status-tone" data-tone={tone} disabled={saving} aria-pressed={next === status}
          onClick={() => setValue(status)}>{status}</button>
      )}</div>
      {error && <Alert type="error" message={error} />}
      {conflict && <Alert type="warning" message={`${conflict.changedBy}刚将项目状态${conflict.current ? `改为「${conflict.current}」` : "清空"}`}
        action={<Button type="link" size="small" disabled={saving} onClick={() => {
          setValue(conflict.current); setOriginal(conflict.current); setConflict(undefined); setError("");
        }}>采用最新状态</Button>} />}
    </div>
  </Modal>;
}
