import { useRef, useState } from "react";
import { Alert, Button, Checkbox, Input, Modal, Pagination, message } from "antd";
import { DeleteOutlined } from "@ant-design/icons";
import { post } from "../api/client";
import type { Row } from "../api/types";
import { Toolbar, type ExcelImportResult } from "./Shared";

const batchLimit = 5000;
const pageSize = 50;
type ImportReceipt = { filename: string; created: NonNullable<ExcelImportResult["created_items"]> };
type Choices = { rows: Row[]; receipt?: ImportReceipt };
type Props = {
  projectId: string;
  items: Row[];
  visibleItems: Row[];
  movements: Row[];
  only: boolean;
  setOnly: (value: boolean) => void;
  onRefresh: () => Promise<unknown>;
};

export default function ItemLedgerTools({ projectId, items, visibleItems, movements, only, setOnly, onRefresh }: Props) {
  const [receipt, setReceipt] = useState<ImportReceipt>();
  const [choices, setChoices] = useState<Choices>();
  const [arrivalBatch, setArrivalBatch] = useState<Row[]>();
  const base = `/projects/${projectId}`;
  const byId = new Map(items.map(row => [row.id, row]));
  const withHistory = new Set(movements.filter(row => row.movement_type !== "arrival_receipt").map(row => row.item_id as string));
  const withAnyMovement = new Set(movements.map(row => row.item_id));
  const missingReceipts = items.filter(row => row.arrived && row.quantity > 0 && !row.stock_quantity && !row.borrowed_quantity && !withAnyMovement.has(row.id));
  const importedRows: Row[] = [];
  for (const saved of receipt?.created || []) {
    const row = byId.get(saved.id);
    if (row) importedRows.push({ ...row, updated_at: saved.updated_at });
  }
  const imported = (result: ExcelImportResult, filename: string) => {
    setReceipt(result.created_items?.length ? { filename, created: result.created_items } : undefined);
    void onRefresh();
  };
  return <>
    <Toolbar only={only} setOnly={setOnly} onlyLabel="只看待到货" exportPath={`${base}/export.xlsx?kind=items`}
      importPath={`${base}/import/items`} onRefresh={imported}
      actions={<>
        {missingReceipts.length > 0 && <Button onClick={() => setArrivalBatch(missingReceipts.slice(0, batchLimit))}>已到物品补入库（{missingReceipts.length} 项）</Button>}
        <Button icon={<DeleteOutlined aria-hidden />} disabled={!visibleItems.length} onClick={() => setChoices({ rows: visibleItems })}>批量删除</Button>
      </>} />
    {arrivalBatch && <ArrivalReceiptDialog rows={arrivalBatch} base={base} onClose={() => setArrivalBatch(undefined)} onRefresh={onRefresh} />}
    {receipt && importedRows.length > 0 && <div className="item-import-receipt">
      <span><b>{receipt.filename}</b> · 新增 {receipt.created.length} 项</span>
      <Button onClick={() => setChoices({ rows: importedRows, receipt })}>移除本次新增</Button>
    </div>}
    {choices && <DeleteDialog choices={choices} base={base} currentRows={choices.receipt ? items : visibleItems}
      withHistory={withHistory} onClose={() => setChoices(undefined)} onDeleted={ids => {
        setReceipt(old => old && old.created.every(row => ids.has(row.id)) ? undefined : old);
        setChoices(undefined);
        void onRefresh();
      }} />}
  </>;
}

function ArrivalReceiptDialog({ rows, base, onClose, onRefresh }: {
  rows: Row[]; base: string; onClose: () => void; onRefresh: Props["onRefresh"];
}) {
  const [selected, setSelected] = useState(() => new Set(rows.map(row => row.id)));
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const confirm = async () => {
    if (lock.current || !selected.size) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await post(`${base}/items/batch-arrival-receipt`, {
        items: rows.filter(row => selected.has(row.id)).map(({ id, updated_at }) => ({ id, updated_at })),
      });
      message.success(`本次已为 ${result.affected} 项物品补登入库`);
      onClose();
      void onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return <Modal open title="已到物品补入库" okText={`确认入库 ${selected.size} 项`} cancelText="取消"
    onOk={() => void confirm()} confirmLoading={busy} okButtonProps={{ disabled: !selected.size || busy }}
    onCancel={() => { if (!lock.current) onClose(); }} cancelButtonProps={{ disabled: busy }}>
    <p>以下物品已到货，台账库存为零且没有流转记录。将按原需求数量入库，请只勾选现场现存数量与下表相符的物品。</p>
    <div className="item-batch-choices">
      <Checkbox className="item-batch-all" disabled={busy} checked={selected.size === rows.length}
        indeterminate={selected.size > 0 && selected.size < rows.length}
        onChange={e => setSelected(new Set(e.target.checked ? rows.map(row => row.id) : []))}>全选本批 {rows.length} 项</Checkbox>
      <div className="item-batch-list" role="group" aria-label="待补录物品及本次入库数量">
        {rows.slice((page - 1) * pageSize, page * pageSize).map(row =>
          <Checkbox key={row.id} aria-label={`补登入库 ${row.name}`} disabled={busy} checked={selected.has(row.id)}
            onChange={e => {
              const checked = e.target.checked;
              setSelected(previous => {
                const next = new Set(previous);
                if (checked) next.add(row.id); else next.delete(row.id);
                return next;
              });
            }}>
            <span>{row.name}{row.spec && <small>{row.spec}</small>}</span><strong>{row.quantity} {row.unit || "件"}</strong>
          </Checkbox>)}
      </div>
    </div>
    {rows.length > pageSize && <Pagination size="small" current={page} pageSize={pageSize} total={rows.length} onChange={setPage} showSizeChanger={false} />}
    {error && <Alert type="error" showIcon message={error} />}
  </Modal>;
}

function DeleteDialog({ choices, base, currentRows, withHistory, onClose, onDeleted }: {
  choices: Choices; base: string; currentRows: Row[]; withHistory: Set<string>;
  onClose: () => void; onDeleted: (ids: Set<string>) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const currentById = new Map(currentRows.map(row => [row.id, row]));
  const blocked = (row: Row) => {
    if (withHistory.has(row.id)) return "已有流转记录";
    if (row.updated_at !== currentById.get(row.id)?.updated_at) return choices.receipt ? "导入后已修改" : "已被修改，请重新打开核对";
    return "";
  };
  const visible = choices.rows.filter(row => currentById.has(row.id) && [row.name, row.spec].some(value =>
    String(value || "").toLowerCase().includes(query.trim().toLowerCase())));
  const available = visible.filter(row => !blocked(row));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(visible.length / pageSize)));
  const pageRows = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const limit = Math.min(available.length, batchLimit);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(choices.receipt ? available.slice(0, batchLimit).map(row => row.id) : []));
  const chosen = available.filter(row => selected.has(row.id));
  const selectionChanged = chosen.length !== selected.size;
  const submit = async () => {
    if (!chosen.length || selectionChanged || lock.current) return;
    if (!navigator.onLine) { setError("网络已断开，联网后可继续删除。"); return; }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await post(`${base}/items/batch-delete`, { items: chosen.map(({ id, updated_at }) => ({ id, updated_at })) });
      message.success(`已删除 ${result.affected} 项物品`);
      onDeleted(new Set(chosen.map(row => row.id)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return <Modal open title={choices.receipt ? "移除本次导入新增的物品" : "批量删除物品"}
    onCancel={() => { if (!lock.current) onClose(); }} cancelText="取消" cancelButtonProps={{ disabled: busy }}
    okButtonProps={{ danger: true, disabled: !chosen.length || selectionChanged || busy }} confirmLoading={busy}
    okText={`确认删除 ${chosen.length} 项`} onOk={() => void submit()}>
    {choices.receipt ? <p className="item-delete-file">{choices.receipt.filename} · 仅列出本次新建的物品。</p> :
      <Input aria-label="查找待删除物品" placeholder="按物品名称或规格查找" allowClear disabled={busy} value={query}
        onChange={e => { setQuery(e.target.value); setPage(1); setSelected(new Set()); }} />}
    <div className="item-batch-choices">
      <Checkbox className="item-batch-all" disabled={!available.length || busy} checked={!selectionChanged && available.length > 0 && chosen.length === limit}
        indeterminate={selectionChanged || (chosen.length > 0 && chosen.length < limit)}
        onChange={e => setSelected(new Set(e.target.checked ? available.slice(0, batchLimit).map(row => row.id) : []))}>
        {available.length > batchLimit ? `选择前 ${batchLimit} 项（共 ${available.length} 项可删）` : `全选当前可删物品（${available.length} 项）`}
      </Checkbox>
      <div className="item-batch-list" role="group" aria-label="待删除物品">
        {pageRows.map(row => {
          const reason = blocked(row);
          return <Checkbox key={row.id} checked={selected.has(row.id)} disabled={busy || ((!!reason || selected.size >= batchLimit) && !selected.has(row.id))}
            onChange={e => {
              const checked = e.target.checked;
              setSelected(previous => {
                const next = new Set(previous);
                if (checked) next.add(row.id); else next.delete(row.id);
                return next;
              });
            }}>
            <span>{row.name}{row.spec && <small>{row.spec}</small>}</span>
            {reason && <small>{reason}</small>}
          </Checkbox>;
        })}
        {!visible.length && <p className="secondary-text">没有符合条件的物品</p>}
      </div>
    </div>
    {visible.length > pageSize && <Pagination size="small" current={currentPage} pageSize={pageSize} total={visible.length} onChange={setPage} showSizeChanger={false} />}
    <p className="secondary-text">删除后可在 30 天内从「操作记录」恢复。</p>
    {selectionChanged && <Alert type="warning" showIcon message="所选物品已有变化，请重新勾选需要删除的物品。" />}
    {error && <Alert type="error" showIcon message={error} />}
  </Modal>;
}
