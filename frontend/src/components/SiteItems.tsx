import { useRef, useState } from "react";
import { Alert, Button, Drawer, Empty, Input, InputNumber, Modal, Segmented, Select, Switch, Tag, message } from "antd";
import { DownloadOutlined, HistoryOutlined, PlusOutlined } from "@ant-design/icons";
import { download, patch, post, put, remove } from "../api/client";
import { dateText, uuid, type Row, type Snapshot } from "../api/types";
import EditableGrid, { EditableCell, type Column } from "./EditableGrid";
import { CheckButton } from "./Shared";
import Person from "./Person";
import ItemLedgerTools from "./ItemLedgerTools";
import "./SiteItems.css";

const movementLabels: Record<string, string> = {
  arrival_receipt: "到齐入库", receive: "入库", borrow: "借出", return: "归还", issue: "领用",
  transfer: "转移", consume: "消耗", return_owner: "退还", adjust: "盘点调整",
};
const movementOptions = Object.entries(movementLabels).map(([value, label]) => ({ value, label }));
const manualMovementOptions = movementOptions.filter(option => option.value !== "arrival_receipt");
const ownershipOptions = [{ value: "company", label: "公司" }, { value: "client", label: "客户" }, { value: "third_party", label: "第三方" }];
const categoryOptions = [
  ["equipment", "设备"], ["tool", "工具"], ["spare_part", "备件"], ["material", "材料"],
  ["consumable", "耗材"], ["document", "资料"], ["other", "其他"],
].map(([value, label]) => ({ value, label }));
const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
type Draft = {
  item_id: string; movement_type: string; quantity: number | null; quantity_after: number | null;
  loan_id?: string; from_location: string; to_location: string; handler: string; occurred_on: string; note: string;
};
type Props = {
  snapshot: Snapshot & { item_movements?: Row[] };
  projectId: string;
  onRefresh: () => Promise<unknown>;
  only?: boolean;
  setOnly: (value: boolean) => void;
};

export async function saveItemArrival(projectId: string, item: Row, from: boolean, arrived: boolean) {
  const updated = await patch(`/projects/${projectId}/items/${item.id}`, { arrived: { from, to: arrived } });
  const received = updated?.arrival_received_quantity;
  const unit = updated?.unit || item.unit || "件";
  if (arrived && received > 0) message.success(`${item.name}已到齐，本次入库 ${received} ${unit}`);
  else if (updated) message.success(`${item.name}${arrived ? "已到齐" : "已标为待到货"}，现场库存 ${updated.stock_quantity} ${unit}`);
}

function StockCell({ item, projectId, onRefresh }: { item: Row; projectId: string; onRefresh: Props["onRefresh"] }) {
  const pending = useRef<{ id: string; from: number; to: number }>();
  const saveStock = async (from: number, to: number) => {
    if (pending.current?.from !== from || pending.current.to !== to) {
      pending.current = { id: uuid(), from, to };
    }
    await post(`/projects/${projectId}/items/${item.id}/movements`, {
      id: pending.current.id, movement_type: "adjust", expected_stock_quantity: from,
      quantity_after: to, note: "在物品台账直接修改现场库存",
    });
    await onRefresh();
    pending.current = undefined;
  };
  return <div className="site-item-balance">
    <EditableCell label={`${item.name}现场库存`} value={item.stock_quantity ?? 0}
      type="number" numberRange={{ min: 0, max: 1_000_000_000 }}
      formatText={value => `${value} ${item.unit}`.trimEnd()} onSave={saveStock} />
    {item.borrowed_quantity > 0 && <Tag color="orange">借出未还 {item.borrowed_quantity} {item.unit}</Tag>}
  </div>;
}

export default function SiteItems({ snapshot, projectId, onRefresh, only = false, setOnly }: Props) {
  const [view, setView] = useState<string>("items");
  const [selectedId, setSelectedId] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [saving, setSaving] = useState(false), [saveError, setSaveError] = useState("");
  const [filterType, setFilterType] = useState<string>(), [filterItem, setFilterItem] = useState<string>();
  const [query, setQuery] = useState(""), [outstandingOnly, setOutstandingOnly] = useState(false);
  const pendingId = useRef<string>();
  const busy = useRef(false);
  const base = `/projects/${projectId}`;
  const items = snapshot.items;
  const movements = snapshot.item_movements || [];
  const visibleItems = items.filter(row => !only || !row.arrived);
  const selected = items.find((item) => item.id === selectedId);
  const activeItem = items.find((item) => item.id === draft?.item_id);
  const loans = (itemId: string) => movements.filter((row) => row.item_id === itemId && row.movement_type === "borrow" && row.outstanding_quantity > 0);
  const itemName = (id: string) => items.find((item) => item.id === id)?.name || "物品";
  const personName = (row: Row) => row.created_by_name || snapshot.users?.find((user) => user.id === row.created_by)?.display_name;
  const save = async (row: Row, key: string, from: any, to: any) => {
    if (key === "arrived") await saveItemArrival(projectId, row, from, to);
    else await patch(`${base}/items/${row.id}`, { [key]: { from, to } });
    await onRefresh();
  };
  const add = async (name: string, id: string) => {
    await post(`${base}/items`, { id, name, quantity: 1, unit: "件" });
    await onRefresh();
  };
  const deleteItem = (row: Row) => {
    const perform = async () => {
      try {
        await remove(`${base}/items/${row.id}`);
        await onRefresh();
        message.success({ content: <span>已删除 <Button type="link" onClick={async () => {
          try { await post(`${base}/items/${row.id}/restore`); await onRefresh(); message.destroy(); }
          catch (error) { message.error((error as Error).message); }
        }}>撤销</Button></span>, duration: 8 });
      } catch (error) { message.error((error as Error).message); }
    };
    if (row.stock_quantity || row.borrowed_quantity) {
      Modal.confirm({ title: `删除「${row.name}」？`, content: `现场库存 ${row.stock_quantity || 0}${row.unit}，借出未还 ${row.borrowed_quantity || 0}${row.unit}。物品和流转记录会一起从页面隐藏，可在 30 天内恢复。`, okText: "删除物品", okButtonProps: { danger: true }, cancelText: "保留", onOk: perform });
    } else void perform();
  };
  const reorder = async (from: string, to: string) => {
    const ids = items.map((item) => item.id);
    ids.splice(ids.indexOf(to), 0, ids.splice(ids.indexOf(from), 1)[0]);
    try { await put(`${base}/items/order`, { ids }); await onRefresh(); }
    catch (error) { message.error((error as Error).message); }
  };
  const begin = (item: Row, type = "receive", loan?: Row) => {
    pendingId.current = undefined;
    setSaveError("");
    setDraft({ item_id: item.id, movement_type: type,
      quantity: loan ? loan.outstanding_quantity : type === "transfer" ? item.stock_quantity : type === "receive" && !item.stock_quantity ? item.quantity || 1 : 1,
      quantity_after: item.stock_quantity || 0, loan_id: loan?.id,
      from_location: type === "return" ? loan?.to_location || "" : type === "receive" ? "" : item.location || "",
      to_location: ["receive", "return", "adjust"].includes(type) ? item.location || "" : "",
      handler: loan?.handler || "", occurred_on: today(), note: "" });
  };
  const updateDraft = (values: Partial<Draft>) => {
    setDraft((old) => old ? { ...old, ...values } : old);
  };
  const submit = async () => {
    if (!draft || busy.current) return;
    if (!navigator.onLine) { setSaveError("没有网络，填写内容已保留，联网后可重试"); return; }
    if (draft.movement_type === "return" && !draft.loan_id) { setSaveError("请选择要归还的借出记录"); return; }
    const quantity = draft.movement_type === "adjust" ? draft.quantity_after : draft.quantity;
    if (quantity === null || !Number.isFinite(quantity) || quantity < 0 || (draft.movement_type !== "adjust" && quantity === 0)) {
      setSaveError(draft.movement_type === "adjust" ? "请填写大于等于零的调整后库存" : "请填写大于零的流转数量"); return;
    }
    if (!draft.occurred_on) { setSaveError("请填写发生日期"); return; }
    busy.current = true; setSaving(true); setSaveError("");
    pendingId.current ||= uuid();
    const { item_id, quantity_after, loan_id, ...values } = draft;
    try {
      await post(`${base}/items/${item_id}/movements`, { ...values, id: pendingId.current,
        ...(draft.movement_type === "adjust" ? { quantity: 0, quantity_after } : {}),
        ...(draft.movement_type === "return" ? { loan_id } : {}),
      });
      setDraft(undefined); pendingId.current = undefined;
      message.success("流转记录已保存");
      await onRefresh();
    } catch (error) { setSaveError((error as Error).message); }
    finally { busy.current = false; setSaving(false); }
  };
  const columns: Column[] = [
    { key: "name", title: "物品名称" }, { key: "spec", title: "规格" },
    { key: "quantity", title: "需求数量", type: "number" }, { key: "unit", title: "单位" },
    { key: "arrived", title: "到齐入库", mobileCompact: true, render: (row) => <CheckButton checked={row.arrived} label={`${row.name} 已到`} by={row.arrived_by_name || snapshot.users?.find((user) => user.id === row.arrived_by)?.display_name} date={row.arrived_at} onChange={(value) => save(row, "arrived", row.arrived, value)} /> },
    { key: "stock_quantity", title: "现场库存", render: (row) => <StockCell item={row} projectId={projectId} onRefresh={onRefresh} /> },
    { key: "location", title: "现场位置" },
    { key: "movements", title: "去向与记录", render: (row) => <div className="site-item-destinations"><Button type="link" icon={<HistoryOutlined />} onClick={() => setSelectedId(row.id)}>流转记录</Button>{loans(row.id).map((loan) => <span className="secondary-text" key={loan.id}>{loan.handler} · {loan.to_location} · 未还 {loan.outstanding_quantity}{row.unit}</span>)}</div> },
    { key: "note", title: "备注" },
  ];
  const matches = (row: Row) => (!filterType || row.movement_type === filterType)
    && (!filterItem || row.item_id === filterItem)
    && (!outstandingOnly || (row.movement_type === "borrow" && row.outstanding_quantity > 0))
    && (!query.trim() || [itemName(row.item_id), row.from_location, row.to_location, row.handler, row.note].some((value) => String(value || "").toLowerCase().includes(query.trim().toLowerCase())));
  const renderHistory = (rows: Row[], showItem = false) => rows.length ? <div className="site-movements">
    {rows.map((row) => {
      const item = items.find((entry) => entry.id === row.item_id);
      return <article className="site-movement" key={row.id}>
        <div className="site-movement-heading"><div><Tag color={row.movement_type === "borrow" ? "orange" : row.movement_type === "return" ? "green" : "default"}>{movementLabels[row.movement_type]}</Tag>{showItem && <strong>{item?.name} · </strong>}<strong>{row.quantity}{item?.unit}</strong></div><span className="secondary-text">{row.occurred_on}</span></div>
        <div className="site-movement-route"><span>{row.from_location || "未填写来源"}</span><span aria-label="流转至">→</span><span>{row.to_location || "未填写去向"}</span></div>
        <div className="site-movement-meta"><span>{row.movement_type === "borrow" ? "借用人" : "经手人"}：<Person name={row.handler} /></span><span>登记后库存 {row.balance_after}{item?.unit}</span></div>
        {row.movement_type === "borrow" && <div className="site-loan-status">{row.outstanding_quantity > 0 ? <><Tag color="orange">未还 {row.outstanding_quantity}{item?.unit}</Tag><Button size="small" onClick={() => item && begin(item, "return", row)}>登记归还</Button></> : <Tag color="green">已全部归还</Tag>}</div>}
        {row.loan_id && <div className="secondary-text">关联借出：{movements.find((loan) => loan.id === row.loan_id)?.occurred_on} · {movements.find((loan) => loan.id === row.loan_id)?.handler}</div>}
        {row.note && <p className="site-movement-note">{row.note}</p>}
        <div className="site-movement-footer"><Person name={personName(row)} /><span>{dateText(row.created_at)} 登记</span></div>
      </article>;
    })}
  </div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有符合条件的流转记录" />;

  return <div className="site-items">
    <div className="site-items-toolbar">
      <Segmented aria-label="物品视图" value={view} onChange={(value) => setView(String(value))} options={[{ value: "items", label: "物品台账" }, { value: "history", label: "流转记录" }]} />
      {view === "history" && <Button icon={<DownloadOutlined aria-hidden />} onClick={() => download(`${base}/item-movements/export.xlsx`)}>导出流转记录</Button>}
    </div>
    {view === "items" ? <>
      <ItemLedgerTools key={projectId} projectId={projectId} items={items} visibleItems={visibleItems} movements={movements}
        only={only} setOnly={setOnly} onRefresh={onRefresh} />
      <EditableGrid rows={visibleItems} columns={columns} onSave={save} onAdd={add} onDelete={deleteItem} onReorder={(from, to) => void reorder(from, to)}
        empty={only ? "没有待到货物品" : "尚未登记现场物品"} addPlaceholder="输入物品名称，按回车添加" />
    </> : <>
      <div className="site-movement-filters"><Input.Search aria-label="搜索物品流转" placeholder="搜索物品、去向、经手人" value={query} onChange={(event) => setQuery(event.target.value)} allowClear /><Select aria-label="按物品筛选" placeholder="全部物品" allowClear value={filterItem} onChange={setFilterItem} options={items.map((item) => ({ value: item.id, label: item.name }))} /><Select aria-label="按流转类型筛选" placeholder="全部类型" allowClear value={filterType} onChange={setFilterType} options={movementOptions} /><label className="site-outstanding-switch"><Switch checked={outstandingOnly} onChange={setOutstandingOnly} />只看借出未还</label></div>
      {renderHistory(movements.filter(matches), true)}
    </>}
    <Drawer title={`${selected?.name || "物品"} · 流转记录`} open={Boolean(selected)} width={760} onClose={() => setSelectedId(undefined)}>
      {selected && <>
        <div className="site-item-summary"><span>现场库存 <strong>{selected.stock_quantity || 0}{selected.unit}</strong></span><span>借出未还 <strong>{selected.borrowed_quantity || 0}{selected.unit}</strong></span></div>
        <div className="site-item-fields">{[
          { key: "item_code", title: "物品编号" }, { key: "category", title: "分类", type: "select", options: categoryOptions },
          { key: "ownership", title: "归属", type: "select", options: ownershipOptions }, { key: "serial_no", title: "序列号" },
          { key: "location", title: "现场位置" }, { key: "custodian", title: "保管人" },
        ].map((field) => <div key={field.key}><label>{field.title}</label><EditableCell label={field.title} value={selected[field.key]} type={field.type as Column["type"]} options={field.options} onSave={(from, to) => save(selected, field.key, from, to)} /></div>)}</div>
        <div className="site-item-actions"><Button type="primary" icon={<PlusOutlined />} onClick={() => begin(selected)}>登记流转</Button><Button disabled={!selected.stock_quantity} onClick={() => begin(selected, "borrow")}>借出</Button><Button disabled={!selected.borrowed_quantity} onClick={() => begin(selected, "return", loans(selected.id)[0])}>归还</Button><Button disabled={!selected.stock_quantity} onClick={() => begin(selected, "issue")}>领用</Button></div>
        {!selected.arrived && !movements.some(row => row.item_id === selected.id) && <Alert type="info" showIcon message="整项到齐可在台账勾选「到齐入库」，分批到货可在这里登记每次入库数量。" />}
        {renderHistory(movements.filter((row) => row.item_id === selected.id))}
      </>}
    </Drawer>
    <Modal title={`${activeItem?.name || "物品"} · 登记${movementLabels[draft?.movement_type || "receive"]}`} open={Boolean(draft)} onCancel={() => !saving && setDraft(undefined)} onOk={() => void submit()} confirmLoading={saving} okText="保存流转记录" cancelText="取消" width={660} maskClosable={false}>
      {draft && activeItem && <div className="site-movement-form">
        <p className="secondary-text">现场库存 {activeItem.stock_quantity || 0}{activeItem.unit}，借出未还 {activeItem.borrowed_quantity || 0}{activeItem.unit}</p>
        <div className="site-form-grid"><label>流转类型<Select aria-label="流转类型" disabled={saving} value={draft.movement_type} options={manualMovementOptions} onChange={(value) => begin(activeItem, value, value === "return" ? loans(activeItem.id)[0] : undefined)} /></label><label>发生日期<Input aria-label="发生日期" type="date" disabled={saving} value={draft.occurred_on} onChange={(event) => updateDraft({ occurred_on: event.target.value })} /></label></div>
        {draft.movement_type === "return" && <label>关联借出记录<Select aria-label="关联借出记录" disabled={saving} placeholder="选择借出记录" value={draft.loan_id} options={loans(activeItem.id).map((loan) => ({ value: loan.id, label: `${loan.occurred_on} · ${loan.handler} · ${loan.to_location} · 未还 ${loan.outstanding_quantity}${activeItem.unit}` }))} onChange={(value) => {
          const loan = loans(activeItem.id).find((entry) => entry.id === value);
          if (loan) updateDraft({ loan_id: loan.id, quantity: loan.outstanding_quantity, from_location: loan.to_location, handler: loan.handler });
        }} /></label>}
        <div className="site-form-grid"><label>{draft.movement_type === "adjust" ? "调整后现场库存" : "流转数量"}<InputNumber aria-label={draft.movement_type === "adjust" ? "调整后现场库存" : "流转数量"} disabled={saving} min={0} max={1000000000} value={draft.movement_type === "adjust" ? draft.quantity_after : draft.quantity} onChange={(value) => updateDraft(draft.movement_type === "adjust" ? { quantity_after: value } : { quantity: value })} addonAfter={activeItem.unit} /></label><label>{draft.movement_type === "borrow" ? "借用人" : draft.movement_type === "issue" ? "领用人" : "经手人"}<Input aria-label="经手或借用人" disabled={saving} maxLength={200} value={draft.handler} onChange={(event) => updateDraft({ handler: event.target.value })} placeholder="姓名 / 单位" /></label></div>
        <div className="site-form-grid"><label>来源<Input aria-label="来源位置" disabled={saving} maxLength={200} value={draft.from_location} onChange={(event) => updateDraft({ from_location: event.target.value })} placeholder="原位置 / 供应方" /></label><label>去向<Input aria-label="去向位置" disabled={saving} maxLength={200} value={draft.to_location} onChange={(event) => updateDraft({ to_location: event.target.value })} placeholder="存放位置 / 使用位置 / 接收单位" /></label></div>
        {draft.movement_type === "transfer" && <p className="secondary-text">转移整条台账的现场库存；借出在外的物品保持原借用去向。</p>}
        <label>{draft.movement_type === "adjust" ? "调整原因（必填）" : "备注"}<Input.TextArea aria-label="流转备注" disabled={saving} value={draft.note} onChange={(event) => updateDraft({ note: event.target.value })} maxLength={10000} autoSize={{ minRows: 2, maxRows: 5 }} /></label>
        <p className="secondary-text">已保存的流转记录保留历史。登记有误时，请补充归还、入库或盘点调整记录并说明原因。</p>
        {saveError && <Alert type="error" message={saveError} showIcon />}
      </div>}
    </Modal>
  </div>;
}
