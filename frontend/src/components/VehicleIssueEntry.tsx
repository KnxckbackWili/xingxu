import { useRef, useState, type FormEvent } from "react";
import { Button, Input } from "antd";
import { uuid } from "../api/types";
import { VehicleActivityList, type VehicleActivity, type VehicleIssueClosing } from "./VehicleActivity";

export const issuePartyOptions = [
  {value: "", label: "未指定"}, {value: "客户", label: "客户"}, {value: "我方", label: "我方"},
];

export function IssuePartyField({value, onChange, disabled}: {
  value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  return <label className="issue-party-field">责任方
    <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {issuePartyOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

type SaveIssue = (description: string, id: string, party: string) => Promise<void>;

export function VehicleIssueEntry({ vehicleNo, onSave, onFinish }: {
  vehicleNo: string;
  onSave: SaveIssue;
  onFinish?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [party, setParty] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const attempt = useRef<{ id: string; description: string }>();
  const description = draft.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy.current || !description) return;
    if (!navigator.onLine) {
      setError("网络已断开，联网后可继续保存。");
      return;
    }
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      if (attempt.current?.description !== description) attempt.current = { id: uuid(), description };
      await onSave(description, attempt.current.id, party);
      attempt.current = undefined;
      setDraft("");
      setParty("");
      onFinish?.();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return <form className="vehicle-issue-entry" onSubmit={submit}>
    <Input.TextArea aria-label={`${vehicleNo}的问题描述`} placeholder="填写本车的问题描述"
      autoFocus={!!onFinish} autoSize={{ minRows: 2, maxRows: 8 }} readOnly={saving}
      value={draft} onChange={event => setDraft(event.target.value)} />
    {error && <span className="danger-text" role="alert">{error}</span>}
    <div className="vehicle-issue-entry-actions">
      <IssuePartyField value={party} onChange={setParty} disabled={saving} />
      {onFinish && <Button size="small" disabled={saving} onClick={onFinish}>取消</Button>}
      <Button type="primary" size="small" htmlType="submit" disabled={!description} loading={saving}>保存问题</Button>
    </div>
  </form>;
}

export function VehicleActivityCell({ vehicleNo, activity, closing, onSave }: {
  vehicleNo: string;
  activity?: VehicleActivity;
  closing: VehicleIssueClosing;
  onSave: SaveIssue;
}) {
  const [writing, setWriting] = useState(false);
  return <VehicleActivityList vehicleNo={vehicleNo} activity={activity} closing={closing} onAdd={() => setWriting(true)}>
    {writing && <VehicleIssueEntry vehicleNo={vehicleNo} onSave={onSave} onFinish={() => setWriting(false)} />}
  </VehicleActivityList>;
}
