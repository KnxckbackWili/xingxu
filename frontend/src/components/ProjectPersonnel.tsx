import { useId, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "antd";
import { CloseOutlined, EditOutlined, PlusOutlined, TeamOutlined } from "@ant-design/icons";
import { ApiError, patch } from "../api/client";
import type { Project } from "../api/types";
import { PersonBadge, usualPersonnelNames } from "./Person";
import "./project-personnel.css";

export type PersonnelDraft = { selected: string[]; typed: string };

export function personnelNames(draft?: PersonnelDraft): string[] {
  if (!draft) return [];
  const names = [...draft.selected, draft.typed].map(name => name.trim()).filter(Boolean);
  return [...new Set(names)];
}

export function personnelError(draft?: PersonnelDraft): string {
  return personnelNames(draft).some(name => Array.from(name).length > 100) ? "每个姓名最多 100 个字" : "";
}

type FieldProps = {
  id?: string;
  value?: PersonnelDraft;
  onChange?: (value: PersonnelDraft) => void;
  suggestions?: string[];
  disabled?: boolean;
};

export function ProjectPersonnelField({ id, value = {selected: [], typed: ""}, onChange, suggestions = [], disabled }: FieldProps) {
  const errorId = useId();
  const { selected, typed } = value;
  const names = [...new Set([...usualPersonnelNames, ...suggestions, ...selected])];
  const error = personnelError(value);
  const addTyped = () => {
    if (typed.trim() && !error) onChange?.({selected: personnelNames(value), typed: ""});
  };
  return <div className="project-personnel-field">
    {selected.length > 0 && <ul aria-label="已选人员" className="project-personnel-list">
      {selected.map(name => <li key={name}>
        <PersonBadge name={name} />
        <button type="button" aria-label={`移除${name}`} disabled={disabled}
          onClick={() => onChange?.({selected: selected.filter(person => person !== name), typed: typed.trim() === name ? "" : typed})}>
          <CloseOutlined aria-hidden />
        </button>
      </li>)}
    </ul>}
    <select id={id} aria-label="下拉选择人员" value="" disabled={disabled} onChange={e => {
      const name = e.target.value;
      if (name && !selected.includes(name)) onChange?.({selected: [...selected, name], typed});
    }}>
      <option value="" disabled>下拉选择人员</option>
      {names.map(name => <option key={name} value={name} disabled={selected.includes(name)}>{name}</option>)}
    </select>
    <div className="project-personnel-add">
      <Input value={typed} disabled={disabled} placeholder="输入其他姓名" aria-label="手动添加姓名"
        status={error ? "error" : undefined} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
        onChange={e => onChange?.({selected, typed: e.target.value})}
        onPressEnter={e => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          e.preventDefault();
          addTyped();
        }} />
      <Button aria-label="添加姓名" disabled={disabled || !typed.trim() || Boolean(error)} onClick={addTyped}>添加</Button>
    </div>
    {error && <small id={errorId} role="alert">{error}</small>}
  </div>;
}

type PersonnelProps = {
  project: Project;
  suggestions?: string[];
  onSaved: (project: Project) => void;
};

function PersonnelEditor({project, suggestions = [], onSaved, onClose}: PersonnelProps & {onClose: () => void}) {
  const [original] = useState(project.personnel ?? []);
  const [draft, setDraft] = useState<PersonnelDraft>({selected: original, typed: ""});
  const [conflict, setConflict] = useState<{current: string[]; changedBy: string}>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const names = personnelNames(draft);
  const unchanged = !conflict && original.length === names.length && original.every((name, i) => name === names[i]);
  const invalid = Boolean(personnelError(draft));
  const save = async (keepLatest = false) => {
    if (busy.current || (!keepLatest && (invalid || unchanged))) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续保存。"); return; }
    busy.current = true;
    setSaving(true);
    setError("");
    const from = conflict?.current ?? original;
    try {
      const updated = await patch(`/projects/${project.id}`, {personnel: {from, to: keepLatest ? from : names}});
      onSaved(updated);
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.detail?.field === "personnel") {
        setConflict({current: e.detail.current, changedBy: e.detail.changed_by || "同事"});
      } else setError((e as Error).message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return <Modal open title={`项目人员 · ${project.name}`} width={420}
    onCancel={() => { if (!busy.current) onClose(); }} cancelText="取消" cancelButtonProps={{disabled: saving}}
    okText={conflict ? "保存我的名单" : "保存人员"} okButtonProps={{disabled: invalid || unchanged}}
    onOk={() => void save()} confirmLoading={saving}>
    <div className="project-personnel-editor">
      <ProjectPersonnelField value={draft} onChange={setDraft} suggestions={[...suggestions, ...original]} disabled={saving} />
      {error && <Alert type="error" message={error} />}
      {conflict && <Alert type="warning" message={`${conflict.changedBy}刚更新了项目人员`}
        description={`最新名单：${conflict.current.join("、") || "未设置"}`}
        action={<Button type="link" size="small" disabled={saving} onClick={() => void save(true)}>保留最新名单</Button>} />}
    </div>
  </Modal>;
}

export function ProjectPersonnel(props: PersonnelProps) {
  const [open, setOpen] = useState(false);
  const {project} = props;
  const names = project.personnel ?? [];
  return <>
    <button className="project-personnel-button" type="button" onClick={() => setOpen(true)}
      aria-label={`${project.name}的项目人员，${names.join("、") || "未设置"}`}>
      <span className="project-personnel-label"><TeamOutlined aria-hidden />项目人员</span>
      <span className="project-personnel-value">{names.length
        ? names.map(name => <PersonBadge key={name} name={name} />) : "添加人员"}</span>
      {names.length ? <EditOutlined aria-hidden /> : <PlusOutlined aria-hidden />}
    </button>
    {open && <PersonnelEditor {...props} onClose={() => setOpen(false)} />}
  </>;
}
