import { useRef, useState } from "react";
import { Alert, AutoComplete, Button, Checkbox, Modal, message } from "antd";
import { ApiError, api, put } from "../api/client";
import type { Row, Snapshot } from "../api/types";

type Props = {
  projectId: string;
  rows: Row[];
  vehicles: Row[];
  types: Row[];
  onRefresh: () => Promise<unknown>;
};

export default function VehicleBatchModel(props: Props) {
  const [scope, setScope] = useState<Row[]>();
  return <>
    <Button className="vehicle-batch-trigger" disabled={!props.rows.length}
      onClick={() => setScope(props.rows)}>批量设置车型</Button>
    {scope && <ModelDialog {...props} rows={scope} onClose={() => setScope(undefined)} />}
  </>;
}

function ModelDialog({ projectId, rows, vehicles, types, onRefresh, onClose }: Props & { onClose: () => void }) {
  // Keep the reviewed rows and original model values stable across snapshot polling.
  const [choices, setChoices] = useState(rows);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [model, setModel] = useState("");
  const [error, setError] = useState("");
  const [needsReview, setNeedsReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const activeIds = new Set(vehicles.map(row => row.id));
  const available = choices.filter(row => !row.deleted_at && activeIds.has(row.id));
  const unset = available.filter(row => !row.model?.trim());
  const chosen = choices.filter(row => selected.has(row.id));
  const target = model.trim();
  const changes = chosen.filter(row => (row.model || "") !== target).length;
  const removed = chosen.some(row => row.deleted_at || !activeIds.has(row.id));
  const allSelected = available.length > 0 && available.every(row => selected.has(row.id));
  const path = `/projects/${projectId}`;
  const options = types.filter(row => row.is_enabled).map(row => ({ value: String(row.name) }));
  const canApply = !!target && changes > 0 && !removed && !needsReview;
  const choose = (id: string, checked: boolean) => setSelected(prev => {
    const next = new Set(prev);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  const review = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const latest = await api<Snapshot>(path);
      const byId = new Map(latest.vehicles.map(row => [row.id, row]));
      setChoices(current => current.map(row => byId.get(row.id) || { ...row, deleted_at: true }));
      setNeedsReview(false);
      setError("");
    } catch (e) { setError((e as Error).message); }
    finally { lock.current = false; setBusy(false); }
  };
  const apply = async () => {
    if (lock.current || !canApply) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续设置。"); return; }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await put(`${path}/vehicles/batch-model`, {
        model: target, vehicles: chosen.map(row => ({ id: row.id, from: row.model || "" })),
      });
      await onRefresh();
      message.success(result.affected ? `已将 ${result.affected} 台车的车型设为「${target}」` : `所选车辆的车型均为「${target}」`);
      onClose();
    } catch (e) {
      let detail = (e as Error).message;
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        setNeedsReview(true);
        if (e.detail?.field === "model") {
          detail += ` 当前车型：${e.detail.current || "未设车型"}。`;
        }
      }
      setError(detail);
    } finally { lock.current = false; setBusy(false); }
  };
  return <Modal title="批量设置车型" open width={540} rootClassName="vehicle-batch-modal"
    onCancel={() => { if (!lock.current) onClose(); }}
    cancelButtonProps={{ disabled: busy }} cancelText="取消"
    okButtonProps={{ disabled: !canApply || busy }} confirmLoading={busy && !needsReview}
    okText="确认设置" onOk={() => void apply()}>
    <div className="vehicle-batch-choices">
      <div className="vehicle-batch-heading">
        <Checkbox aria-label="全选当前结果" checked={allSelected}
          indeterminate={!allSelected && available.some(row => selected.has(row.id))}
          disabled={busy || !available.length}
          onChange={e => setSelected(new Set(e.target.checked ? available.map(row => row.id) : []))}>
          全选当前结果 <small>{available.length} 台</small>
        </Checkbox>
        <Button type="link" disabled={busy || !unset.length} onClick={() => setSelected(new Set(unset.map(row => row.id)))}>
          选未设车型
        </Button>
      </div>
      <div className="vehicle-batch-list" role="group" aria-label="选择车辆">
        {choices.map(row => {
          const missing = row.deleted_at || !activeIds.has(row.id);
          return <Checkbox key={row.id} aria-label={`选择 ${row.vehicle_no}`}
            disabled={busy || (missing && !selected.has(row.id))} checked={selected.has(row.id)}
            onChange={e => choose(row.id, e.target.checked)}>
            <span className="vehicle-batch-identity"><strong>{row.vehicle_no}</strong>{row.fleet_no && <small>车号 {row.fleet_no}</small>}</span>
            <span className="vehicle-batch-original">{missing ? "已移除" : row.model || "未设车型"}</span>
          </Checkbox>;
        })}
      </div>
    </div>
    <label className="vehicle-batch-target" htmlFor="vehicle-batch-model-input">目标车型</label>
    <AutoComplete id="vehicle-batch-model-input" aria-label="目标车型" value={model} options={options}
      disabled={busy} allowClear maxLength={200} placeholder="从车型库选择，或输入车型名称"
      onChange={setModel} filterOption={(value, option) => !!option?.value.toLowerCase().includes(value.toLowerCase())} />
    <p className="vehicle-batch-summary" aria-live="polite">已选 <strong>{chosen.length}</strong> 台
      {target && chosen.length > 0 && <> · 将修改 <strong>{changes}</strong> 台</>}
    </p>
    {removed && <Alert type="warning" showIcon message="选中的车辆中有已移除的记录，请取消勾选后继续。" />}
    {error && <Alert type="error" showIcon message={error} action={needsReview &&
      <Button size="small" loading={busy} onClick={() => void review()}>重新核对车型</Button>} />}
  </Modal>;
}
