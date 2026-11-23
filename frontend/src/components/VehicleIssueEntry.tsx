import { useRef, useState, type FormEvent } from "react";
import { Button, Input } from "antd";
import { uuid } from "../api/types";
import { VehicleActivityList, type VehicleActivity, type VehicleIssueClosing } from "./VehicleActivity";
import { issuePartyValue, manualPartyOption, unassignedParty, type IssuePartyDraft, type IssuePartyOption } from "./issueParties";

export function IssuePartyField({value, options, onChange, disabled}: {
  value: IssuePartyDraft; options: IssuePartyOption[]; onChange: (value: IssuePartyDraft) => void; disabled?: boolean;
}) {
  return <div className="issue-party-field">
    <label>责任方
    <select value={value.manual ? manualPartyOption.value : value.value} disabled={disabled} onChange={event => {
      const selected = event.target.value;
      onChange(selected === manualPartyOption.value ? { manual: true, value: "" } : { manual: false, value: selected });
    }}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      {!value.manual && value.value && !options.some(option => option.value === value.value) &&
        <option value={value.value}>{value.value}</option>}
      <option value={manualPartyOption.value}>{manualPartyOption.label}</option>
    </select>
    </label>
    {value.manual && <Input autoFocus disabled={disabled} aria-label="责任方名称" placeholder={manualPartyOption.placeholder}
      value={value.value} onChange={event => onChange({manual: true, value: event.target.value})} />}
  </div>;
}

type SaveIssue = (description: string, id: string, party: string) => Promise<void>;

export function VehicleIssueEntry({ vehicleNo, partyOptions, onSave, onFinish }: {
  vehicleNo: string;
  partyOptions: IssuePartyOption[];
  onSave: SaveIssue;
  onFinish?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [party, setParty] = useState(unassignedParty);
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
      await onSave(description, attempt.current.id, issuePartyValue(party));
      attempt.current = undefined;
      setDraft("");
      setParty(unassignedParty);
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
      <IssuePartyField value={party} options={partyOptions} onChange={setParty} disabled={saving} />
      {onFinish && <Button size="small" disabled={saving} onClick={onFinish}>取消</Button>}
      <Button type="primary" size="small" htmlType="submit" disabled={!description} loading={saving}>保存问题</Button>
    </div>
  </form>;
}

export function VehicleActivityCell({ vehicleNo, activity, closing, partyOptions, onSave }: {
  vehicleNo: string;
  partyOptions: IssuePartyOption[];
  activity?: VehicleActivity;
  closing: VehicleIssueClosing;
  onSave: SaveIssue;
}) {
  const [writing, setWriting] = useState(false);
  return <VehicleActivityList vehicleNo={vehicleNo} activity={activity} closing={closing} onAdd={() => setWriting(true)}>
    {writing && <VehicleIssueEntry vehicleNo={vehicleNo} partyOptions={partyOptions} onSave={onSave} onFinish={() => setWriting(false)} />}
  </VehicleActivityList>;
}
