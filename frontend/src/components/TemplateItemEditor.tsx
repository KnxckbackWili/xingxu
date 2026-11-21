import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, Input, InputNumber, Select, Switch, Modal } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckOutlined,
  CheckSquareOutlined,
  FileSearchOutlined,
  FileAddOutlined,
  ShoppingCartOutlined,
  DeleteOutlined,
  DownOutlined,
  PlusOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { ApiError, download, filePreviewHref } from "../api/client";
import { labels, uuid, type Row } from "../api/types";
import "../styles/template-item-editor.css";
import { TemplateAssetPicker } from "./TemplateAssetPicker";

export type ItemChanges = Record<string, { from: any; to: any }>;
type Entry = { id: string; name: string; [key: string]: any };
type EntryKind = "checks" | "files" | "purchases" | "reference_docs";
type ItemDraft = Row & Record<EntryKind, Entry[]>;
const configSections: { key: EntryKind; label: string; icon: ReactNode; unit: string }[] = [
  { key: "reference_docs", label: "可查看资料", icon: <FileSearchOutlined />, unit: "份资料" },
  { key: "files", label: "提交资料", icon: <FileAddOutlined />, unit: "项要求" },
  { key: "purchases", label: "采购物品", icon: <ShoppingCartOutlined />, unit: "种物品" },
  { key: "checks", label: "检查要点", icon: <CheckSquareOutlined />, unit: "个要点" },
];
type Props = {
  row: Row;
  rows: Row[];
  onSave: (changes: ItemChanges) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onAddChild?: () => void;
  onDelete: () => void;
  onSelectItem?: (id: string) => void;
};
const editable = [
  "name",
  "note",
  "parent_id",
  "kind",
  "per_vehicle",
  "optional",
  "quantity",
  "unit",
  "spec",
  "checks",
  "files",
  "reference_docs",
  "purchases",
];
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
// Match server text canonicalization so an immediate second edit compares
// against the value that was actually stored, even before the next poll.
function savedValue(value: any): any {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value))
    return value.map((entry) =>
      Object.fromEntries(
        Object.entries(entry).map(([key, content]) => [
          key,
          key === "id" ? content : savedValue(content),
        ]),
      ),
    );
  return value;
}

const isVehicle = (row: Row) => row.kind === "step" || Boolean(row.per_vehicle);
function normalize(row: Row, legacyFileId: string): ItemDraft {
  const draft = copy({
    ...row,
    name: row.name || "",
    note: row.note || "",
    parent_id: row.parent_id || null,
    per_vehicle: Boolean(row.per_vehicle),
    optional: Boolean(row.optional),
    checks: row.checks || [],
    files: row.files || [],
    reference_docs: row.reference_docs || [],
    purchases: row.purchases || [],
  });
  // Earlier documents implied a same-name file. Keep it visible and preserve it
  // when the user adds another file; writes must still compare with raw files: [].
  if (row.kind === "document" && !draft.files.length)
    draft.files = [
      {
        id: legacyFileId,
        name: row.name || "",
        code: "",
        template_no: "",
        required: true,
        scope: "project",
        note: row.note || "",
      },
    ];
  return draft;
}
function describe(value: any): ReactNode {
  if (Array.isArray(value))
    return value.length ? (
      <ul className="item-conflict-list">
        {value.map((entry, i) => (
          <li key={entry.id || i}>
            <strong>{entry.name || "未命名"}</strong>
            <span>
              {[
                entry.description,
                entry.scope
                  ? entry.scope === "vehicle"
                    ? "每台车一份"
                    : "项目一份"
                  : "",
                entry.required === undefined
                  ? ""
                  : entry.required
                    ? "必需"
                    : "可选",
                entry.safety ? "安全要点" : "",
                entry.code,
                entry.template_no,
                entry.note,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </li>
        ))}
      </ul>
    ) : (
      "空清单"
    );
  return typeof value === "boolean"
    ? value
      ? "是"
      : "否"
    : String(value ?? "空");
}

/** One draft and one atomic save for all the content of an item. */
export function TemplateItemEditor({
  row,
  rows,
  onSave,
  onDirtyChange,
  onBusyChange,
  onDelete,
}: Props) {
  const legacyId = useRef(uuid());
  const implicitFile = useRef(
    row.kind === "document" && !(row.files || []).length,
  );
  const original = useRef<Row>(copy(row));
  const baseline = useRef<ItemDraft>(normalize(row, legacyId.current));
  const [draft, setDraft] = useState<ItemDraft>(() =>
    normalize(row, legacyId.current),
  );
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<{
    field: string;
    current: any;
    changed_by?: any;
  }>();
  const [activeConfig, setActiveConfig] = useState<EntryKind>(() =>
    configSections.find(({ key }) => row[key]?.length)?.key || "reference_docs",
  );
  const [openCheck, setOpenCheck] = useState<string>();
  const [openFile, setOpenFile] = useState<string>();
  const [openPurchase, setOpenPurchase] = useState<string>();
  const [assetPicker, setAssetPicker] = useState<{ kind: "reference" | "blank"; entryId?: string }>();
  const [online, setOnline] = useState(navigator.onLine);
  const editorElement = useRef<HTMLElement>(null);
  const saveToolbar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const toolbar = saveToolbar.current;
    if (!toolbar) return;
    const updateHeight = () => editorElement.current?.style.setProperty("--item-save-height", `${toolbar.offsetHeight}px`);
    const observer = new ResizeObserver(updateHeight);
    observer.observe(toolbar);
    updateHeight();
    return () => observer.disconnect();
  }, []);
  const latest = useRef(row);
  latest.current = row;
  const callbacks = useRef({ onDirtyChange, onBusyChange });
  callbacks.current = { onDirtyChange, onBusyChange };
  const markDirty = (value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
    callbacks.current.onDirtyChange(value);
  };
  useEffect(() => {
    if (!dirtyRef.current && !busyRef.current) {
      original.current = copy(row);
      implicitFile.current =
        row.kind === "document" && !(row.files || []).length;
      baseline.current = normalize(row, legacyId.current);
      setDraft(baseline.current);
    }
  }, [row]);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const change = (next: ItemDraft) => {
    setDraft(next);
    markDirty(
      editable.some((field) => !same(next[field], baseline.current[field])),
    );
    setError("");
  };
  const field = (key: string, value: any) => change({ ...draft, [key]: value });
  const entryChange = (
    kind: EntryKind,
    id: string,
    changes: Record<string, any>,
  ) =>
    field(
      kind,
      draft[kind].map((entry) =>
        entry.id === id ? { ...entry, ...changes } : entry,
      ),
    );
  const addEntry = (kind: EntryKind) => {
    const id = uuid();
    const entry =
      kind === "checks"
        ? { id, name: "", description: "", required: true, safety: false }
        : kind === "purchases"
          ? { id, name: "", spec: "", quantity: 1, unit: "件", note: "" }
          : {
            id,
            name: "",
            code: "",
            template_no: "",
            required: true,
            scope: isVehicle(draft) ? "vehicle" : "project",
            note: "",
          };
    field(kind, [...draft[kind], entry]);
    (kind === "checks" ? setOpenCheck : kind === "purchases" ? setOpenPurchase : setOpenFile)(id);
  };
  const moveEntry = (
    kind: EntryKind,
    index: number,
    offset: number,
  ) => {
    const entries = [...draft[kind]];
    [entries[index], entries[index + offset]] = [
      entries[index + offset],
      entries[index],
    ];
    field(kind, entries);
  };
  const reset = () => {
    original.current = copy(latest.current);
    implicitFile.current =
      latest.current.kind === "document" &&
      !(latest.current.files || []).length;
    baseline.current = normalize(latest.current, legacyId.current);
    setDraft(baseline.current);
    setError("");
    setConflict(undefined);
    markDirty(false);
  };
  const save = async (fromRow = original.current) => {
    if (busyRef.current) return;
    if (!navigator.onLine) {
      setError("没有网络，内容已保留，联网后可以重试保存。");
      return;
    }
    if (!draft.name.trim()) {
      setError("请填写事务名称。");
      return;
    }
    if (draft.reference_docs.some((entry) => !entry.name.trim())) {
      setError("请填写参考资料名称。");
      return;
    }
    if (draft.checks.some((entry) => !entry.name.trim())) {
      setError("请填写每条检查要点的名称。");
      return;
    }
    if (draft.files.some((entry) => !entry.name.trim())) {
      setError("请填写每份资料的名称。");
      return;
    }
    if (draft.purchases.some((entry) => !entry.name.trim() || entry.quantity == null || !Number.isFinite(entry.quantity) || entry.quantity < 0 || !entry.unit.trim())) {
      setError("请填写采购物品的名称、单位和有效数量。");
      return;
    }
    if (draft.kind === "document" && !draft.files.length) {
      setError("资料清单至少保留一份资料；不需要时可以删除整个事项。");
      return;
    }
    if (
      draft.kind === "item" &&
      (draft.quantity == null ||
        !Number.isFinite(draft.quantity) ||
        draft.quantity < 0)
    ) {
      setError("请填写大于等于零的数量。");
      return;
    }
    const changes: ItemChanges = {};
    for (const key of editable)
      if (!same(draft[key], baseline.current[key])) {
        changes[key] = {
          from:
            fromRow[key] === undefined
              ? ["checks", "files", "reference_docs", "purchases"].includes(key)
                ? []
                : baseline.current[key]
              : fromRow[key],
          to: savedValue(draft[key]),
        };
      }
    if (!Object.keys(changes).length) return;
    if (implicitFile.current) {
      // Once this legacy list is edited, persist exactly the files shown in the
      // editor, including when only the list title or description changes.
      changes.files = {
        from: fromRow.files || [],
        to: savedValue(draft.files),
      };
    }
    busyRef.current = true;
    setBusy(true);
    callbacks.current.onBusyChange?.(true);
    setError("");
    try {
      await onSave(changes);
      // Accept the submitted values even when the parent update arrives before onSave resolves.
      original.current = {
        ...copy(fromRow),
        ...Object.fromEntries(
          Object.entries(changes).map(([key, value]) => [key, copy(value.to)]),
        ),
      };
      const accepted = {
        ...draft,
        ...Object.fromEntries(
          Object.entries(changes).map(([key, value]) => [key, copy(value.to)]),
        ),
      };
      baseline.current = copy(accepted);
      setDraft(accepted);
      implicitFile.current = false;
      markDirty(false);
      setConflict(undefined);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.detail?.field) {
        setConflict(e.detail);
      } else setError((e as Error).message || "保存失败，请重试。");
    } finally {
      busyRef.current = false;
      setBusy(false);
      callbacks.current.onBusyChange?.(false);
    }
  };
  const acceptConflict = () => {
    if (!conflict) return;
    const key = conflict.field;
    if (key === "files")
      implicitFile.current =
        !conflict.current.length && draft.kind === "document";
    original.current = { ...original.current, [key]: copy(conflict.current) };
    baseline.current = normalize(
      { ...baseline.current, [key]: copy(conflict.current) },
      legacyId.current,
    );
    const next = normalize(
      { ...draft, [key]: copy(conflict.current) },
      legacyId.current,
    );
    change(next);
    setConflict(undefined);
  };
  const retryConflict = () => {
    if (!conflict) return;
    original.current = {
      ...original.current,
      [conflict.field]: copy(conflict.current),
    };
    void save(original.current);
  };
  const work = draft.kind === "work" || draft.kind === "step";
  const sectionId = (kind: string) => `item-${row.id}-${kind}`;
  const toggleEntries = (kind: "files" | "purchases", enabled: boolean) => {
    if (enabled) { addEntry(kind); return; }
    Modal.confirm({
      title: kind === "files" ? "此事务不再要求提交资料？" : "此事务不再需要采购物品？",
      content: "将从当前草稿移除这组配置，保存后生效。已创建的项目不受影响。",
      okText: "移除配置", cancelText: "保留", okButtonProps: { danger: true },
      onOk: () => field(kind, []),
    });
  };
  const entryActions = (kind: EntryKind, index: number) => {
    const name = kind === "checks" ? "检查要点" : kind === "purchases" ? "采购物品" : "资料";
    return (
      <div className="item-entry-actions">
        <Button
          type="text"
          icon={<ArrowUpOutlined />}
          aria-label={`${name} ${index + 1} 上移`}
          disabled={busy || index === 0}
          onClick={() => moveEntry(kind, index, -1)}
        />
        <Button
          type="text"
          icon={<ArrowDownOutlined />}
          aria-label={`${name} ${index + 1} 下移`}
          disabled={busy || index === draft[kind].length - 1}
          onClick={() => moveEntry(kind, index, 1)}
        />
        <Button
          type="text"
          danger
          icon={<DeleteOutlined />}
          aria-label={`删除${name} ${index + 1}`}
          disabled={busy}
          onClick={() =>
            field(
              kind,
              draft[kind].filter((_, i) => i !== index),
            )
          }
        />
      </div>
    );
  };
  const requirements = (kind: "checks" | "files") => {
    const checking = kind === "checks",
      title = checking ? "检查要点" : "需要提交资料";
    const open = checking ? openCheck : openFile,
      setOpen = checking ? setOpenCheck : setOpenFile;
    return (
      <section
        className="item-requirements"
        id={sectionId(kind)}
        aria-label={title}
      >
        <div className="item-section-heading">
          <h3>
            {title}
            {!checking && <Switch aria-label="需要提交资料" checked={Boolean(draft.files.length)} disabled={busy} onChange={(enabled) => toggleEntries("files", enabled)} />}
            {checking && <span>{draft[kind].length}</span>}
          </h3>
          <Button
            aria-label={checking ? "加检查要点" : "添加提交要求"}
            icon={<PlusOutlined />}
            disabled={busy}
            onClick={() => addEntry(kind)}
          >
            {checking ? "加检查要点" : "添加提交要求"}
          </Button>
        </div>
        {!draft[kind].length && (
          <p className="item-empty">
            {checking
              ? "写下这个事务的操作要求和检查标准。"
              : "此事务无需提交资料。需要留存成果时，开启后添加文件要求。"}
          </p>
        )}
        <div className="item-entry-list">
          {draft[kind].map((entry, index) => (
            <div
              className={`item-entry ${open === entry.id ? "is-open" : ""}`}
              key={entry.id}
            >
              <button
                type="button"
                className="item-entry-summary"
                aria-label={`${open === entry.id ? "收起" : "编辑"}${checking ? "检查要点" : "资料"} ${index + 1}`}
                aria-expanded={open === entry.id}
                onClick={() =>
                  setOpen(open === entry.id ? undefined : entry.id)
                }
              >
                <span className="item-entry-index">{index + 1}</span>
                <span className="item-entry-label">
                  <strong>
                    {entry.name || (checking ? "填写检查要点" : "填写资料名称")}
                  </strong>
                  <small>
                    {checking
                      ? [
                          entry.required ? "必做" : "选做",
                          entry.safety ? "安全要点" : "",
                          entry.description,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : [
                          entry.scope === "vehicle" ? "每台车一份" : "项目一份",
                          entry.required ? "必交" : "选交",
                          entry.code,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                  </small>
                </span>
                {open === entry.id ? <DownOutlined /> : <RightOutlined />}
              </button>
              {open === entry.id && (
                <div className="item-entry-form">
                  <label className="item-field">
                    <span>{checking ? "检查要点" : "资料名称"}</span>
                    <Input
                      autoFocus={!entry.name}
                      aria-label={`${checking ? "检查要点" : "资料名称"} ${index + 1}`}
                      value={entry.name}
                      maxLength={500}
                      disabled={busy}
                      onChange={(e) =>
                        entryChange(kind, entry.id, { name: e.target.value })
                      }
                    />
                  </label>
                  {checking ? (
                    <label className="item-field">
                      <span>做法 / 验收要求</span>
                      <Input.TextArea
                        aria-label={`检查说明 ${index + 1}`}
                        value={entry.description}
                        autoSize={{ minRows: 2, maxRows: 5 }}
                        maxLength={10000}
                        disabled={busy}
                        onChange={(e) =>
                          entryChange(kind, entry.id, {
                            description: e.target.value,
                          })
                        }
                      />
                    </label>
                  ) : (
                    <>
                      <div className="item-field-pair">
                        <label className="item-field">
                          <span>资料编号</span>
                          <Input
                            aria-label={`资料编号 ${index + 1}`}
                            value={entry.code}
                            maxLength={100}
                            disabled={busy}
                            onChange={(e) =>
                              entryChange(kind, entry.id, {
                                code: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label className="item-field">
                          <span>模板编号</span>
                          <Input
                            aria-label={`模板编号 ${index + 1}`}
                            value={entry.template_no}
                            maxLength={100}
                            disabled={busy}
                            onChange={(e) =>
                              entryChange(kind, entry.id, {
                                template_no: e.target.value,
                              })
                            }
                          />
                        </label>
                      </div>
                      <div className="item-field">
                        <span>空白模板 / 填写样表</span>
                        <div className="item-blank-template">
                          <Button disabled={busy} onClick={() => setAssetPicker({ kind: "blank", entryId: entry.id })}>
                            {entry.blank_asset_id ? "更换文件" : "选择或上传样表"}
                          </Button>
                          {entry.blank_asset_id && <>
                            <Button type="link" href={filePreviewHref("template-assets", entry.blank_asset_id)} target="_blank" rel="noopener">查看样表</Button>
                            <Button type="link" onClick={() => download(`/template-assets/${entry.blank_asset_id}`)}>下载样表</Button>
                            <Button type="text" disabled={busy} onClick={() => entryChange("files", entry.id, { blank_asset_id: null })}>移除</Button>
                          </>}
                        </div>
                      </div>
                      <label className="item-field">
                        <span>提交范围</span>
                        <Select
                          aria-label={`资料提交范围 ${index + 1}`}
                          value={entry.scope}
                          disabled={busy}
                          options={[
                            { value: "project", label: "整个项目交一份" },
                            { value: "vehicle", label: "每台车各交一份" },
                          ]}
                          onChange={(scope) =>
                            entryChange(kind, entry.id, { scope })
                          }
                        />
                      </label>
                      <label className="item-field">
                        <span>提交说明</span>
                        <Input.TextArea
                          aria-label={`资料说明 ${index + 1}`}
                          value={entry.note}
                          maxLength={10000}
                          autoSize={{ minRows: 1, maxRows: 4 }}
                          disabled={busy}
                          onChange={(e) =>
                            entryChange(kind, entry.id, {
                              note: e.target.value,
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                  <div className="item-entry-footer">
                    <div className="item-entry-options">
                      <Checkbox
                        checked={entry.required}
                        disabled={busy}
                        onChange={(e) =>
                          entryChange(kind, entry.id, {
                            required: e.target.checked,
                          })
                        }
                      >
                        {checking ? "必做" : "必须交"}
                      </Checkbox>
                      {checking && (
                        <Checkbox
                          checked={entry.safety}
                          disabled={busy}
                          onChange={(e) =>
                            entryChange(kind, entry.id, {
                              safety: e.target.checked,
                            })
                          }
                        >
                          安全要点
                        </Checkbox>
                      )}
                    </div>
                    {entryActions(kind, index)}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    );
  };
  const references = <section className="item-requirements" aria-label="可查看资料">
    <div className="item-section-heading">
      <h3>执行时可查看的资料</h3>
      <Button icon={<PlusOutlined />} disabled={busy} onClick={() => setAssetPicker({ kind: "reference" })}>选择资料</Button>
    </div>
    <p className="item-empty">关联操作指导、图纸或说明书，执行事务时可直接查看。</p>
    <div className="transaction-reference-list">
      {draft.reference_docs.map((entry, index) => <div className="transaction-reference" key={entry.id}>
        <div className="item-reference-heading">
          <span className="item-entry-index">{index + 1}</span>
          <Input aria-label={`参考资料名称 ${index + 1}`} value={entry.name} disabled={busy} maxLength={500}
            onChange={(e) => entryChange("reference_docs", entry.id, { name: e.target.value })} />
          {entry.asset_id && <Button type="link" href={filePreviewHref("template-assets", entry.asset_id)} target="_blank" rel="noopener">查看</Button>}
          <Button type="text" danger icon={<DeleteOutlined />} disabled={busy} aria-label={`移除参考资料 ${index + 1}`}
            onClick={() => field("reference_docs", draft.reference_docs.filter((value) => value.id !== entry.id))} />
        </div>
        <Input.TextArea aria-label={`参考资料说明 ${index + 1}`} value={entry.note} disabled={busy} placeholder="说明何时查看、重点看什么（选填）"
          maxLength={10000} autoSize={{ minRows: 1, maxRows: 4 }} onChange={(e) => entryChange("reference_docs", entry.id, { note: e.target.value })} />
      </div>)}
    </div>
  </section>;
  const purchases = <section className="item-requirements" aria-label="采购物品配置">
    <div className="item-section-heading">
      <h3>需要采购物品 <Switch aria-label="需要采购物品" checked={Boolean(draft.purchases.length)} disabled={busy}
        onChange={(enabled) => toggleEntries("purchases", enabled)} /></h3>
      <Button icon={<PlusOutlined />} disabled={busy} onClick={() => addEntry("purchases")}>添加采购物品</Button>
    </div>
    <p className="item-empty">{draft.purchases.length ? "采购数量按整个项目填写，项目中可跟进到货、入库和流转。" : "此事务暂无采购需求。需要采购时，开启后填写物品清单。"}</p>
    <div className="item-entry-list">
      {draft.purchases.map((entry, index) => <div key={entry.id} className={`item-entry ${openPurchase === entry.id ? "is-open" : ""}`}>
        <button type="button" className="item-entry-summary" aria-label={`编辑采购物品 ${index + 1}`} aria-expanded={openPurchase === entry.id}
          onClick={() => setOpenPurchase(openPurchase === entry.id ? undefined : entry.id)}>
          <span className="item-entry-index">{index + 1}</span>
          <span className="item-entry-label"><strong>{entry.name || "填写物品名称"}</strong><small>{entry.quantity} {entry.unit} {entry.spec ? ` · ${entry.spec}` : ""}</small></span>
          {openPurchase === entry.id ? <DownOutlined /> : <RightOutlined />}
        </button>
        {openPurchase === entry.id && <div className="item-entry-form">
          <label className="item-field"><span>物品名称</span><Input autoFocus={!entry.name} aria-label={`采购物品名称 ${index + 1}`} value={entry.name} maxLength={500} disabled={busy}
            onChange={(e) => entryChange("purchases", entry.id, { name: e.target.value })} /></label>
          <div className="item-stock-fields">
            <label className="item-field"><span>需求数量</span><InputNumber aria-label={`采购数量 ${index + 1}`} value={entry.quantity} min={0} disabled={busy}
              onChange={(quantity) => entryChange("purchases", entry.id, { quantity })} /></label>
            <label className="item-field"><span>单位</span><Input aria-label={`采购单位 ${index + 1}`} value={entry.unit} maxLength={50} disabled={busy}
              onChange={(e) => entryChange("purchases", entry.id, { unit: e.target.value })} /></label>
            <label className="item-field"><span>规格 / 型号</span><Input aria-label={`采购规格 ${index + 1}`} value={entry.spec} maxLength={500} disabled={busy}
              onChange={(e) => entryChange("purchases", entry.id, { spec: e.target.value })} /></label>
          </div>
          <label className="item-field"><span>采购说明</span><Input.TextArea aria-label={`采购说明 ${index + 1}`} value={entry.note} disabled={busy}
            maxLength={10000} autoSize={{ minRows: 1, maxRows: 4 }} onChange={(e) => entryChange("purchases", entry.id, { note: e.target.value })} /></label>
          <div className="item-entry-footer"><span />{entryActions("purchases", index)}</div>
        </div>}
      </div>)}
    </div>
  </section>;
  return (
    <section ref={editorElement} className="template-item-editor" aria-label={`编辑${row.name}`}>
      {assetPicker && <TemplateAssetPicker templateId={row.template_id} title={assetPicker.kind === "reference" ? "选择可查看资料" : "选择空白模板 / 填写样表"}
        multiple={assetPicker.kind === "reference"}
        selectedIds={assetPicker.kind === "reference" ? draft.reference_docs.map((entry) => entry.asset_id)
          : draft.files.filter((entry) => entry.id === assetPicker.entryId && entry.blank_asset_id).map((entry) => entry.blank_asset_id)}
        onCancel={() => setAssetPicker(undefined)} onApply={(assets) => {
          if (assetPicker.kind === "reference") field("reference_docs", assets.map((asset) => draft.reference_docs.find((entry) => entry.asset_id === asset.id)
            || { id: uuid(), name: asset.filename, asset_id: asset.id, note: "" }));
          else if (assetPicker.entryId) entryChange("files", assetPicker.entryId, { blank_asset_id: assets[0]?.id || null });
          setAssetPicker(undefined);
        }} />}
      <div ref={saveToolbar} className="item-save-toolbar">
        <div className="item-save-state" role="status" aria-live="polite">
          {busy ? (
            "正在保存…"
          ) : conflict ? (
            "有冲突，草稿已保留"
          ) : error ? (
            "保存失败，草稿已保留"
          ) : dirty ? (
            "有未保存的修改"
          ) : (
            <>
              <CheckOutlined /> 已保存
            </>
          )}
          {!online && <span>当前离线</span>}
        </div>
        <div className="item-save-actions">
          {dirty && (
            <Button disabled={busy} onClick={reset}>
              放弃修改
            </Button>
          )}
          <Button
            aria-label="保存修改"
            type="primary"
            loading={busy}
            disabled={!dirty || !online || Boolean(conflict)}
            onClick={() => void save()}
          >
            保存修改
          </Button>
        </div>
      </div>
      {conflict && (
        <Alert
          type="warning"
          showIcon
          message={`${typeof conflict.changed_by === "object" ? conflict.changed_by?.display_name || "另一位同事" : conflict.changed_by || "另一位同事"}修改了${labels[conflict.field] || conflict.field}`}
          description={
            <div className="item-conflict">
              <p>最新内容：</p>
              {describe(conflict.current)}
              <p>你的草稿仍然保留，其他修改不会丢失。</p>
              <div className="item-conflict-actions">
                <Button loading={busy} onClick={retryConflict}>
                  保留我的修改
                </Button>
                <Button disabled={busy} onClick={acceptConflict}>
                  采用此项最新内容
                </Button>
              </div>
            </div>
          }
        />
      )}
      {error && <Alert type="error" showIcon message={error} />}
      <div className="item-editor-content">
        <label className="item-field item-name-field">
          <span className="item-name-label">事务名称 <span>{row.number}</span></span>
          <Input
            aria-label="事务名称"
            value={draft.name}
            maxLength={work && isVehicle(draft) ? 200 : 500}
            disabled={busy}
            onChange={(e) => field("name", e.target.value)}
          />
        </label>
        <div className="item-basic-row">
          <label className="item-field">
            <span>所属分类</span>
            <Select
              aria-label="所属分类"
              value={draft.parent_id || undefined}
              placeholder="选择分类"
              disabled={busy}
              showSearch
              optionFilterProp="label"
              options={rows.filter((parent) => parent.kind === "chapter").map((parent) => ({
                value: parent.id,
                label: `${parent.number || ""} ${parent.name}`.trim(),
              }))}
              onChange={(parent) => field("parent_id", parent)}
            />
          </label>
          {work && (
            <label className="item-field">
              <span>执行范围</span>
              <Select
                aria-label="执行范围"
                value={isVehicle(draft) ? "vehicle" : "project"}
                disabled={busy}
                options={[
                  { value: "project", label: "整个项目做一次" },
                  { value: "vehicle", label: "每台车各做一次" },
                ]}
                onChange={(value) =>
                  change({
                    ...draft,
                    kind: "work",
                    per_vehicle: value === "vehicle",
                  })
                }
              />
            </label>
          )}
        </div>
        <div className="item-optional-setting">
          <Checkbox checked={draft.optional} disabled={busy}
            onChange={(e) => field("optional", e.target.checked)}>
            可选事务
          </Checkbox>
          <span>创建项目时按需选择</span>
        </div>
        <label className="item-field item-note-field">
            <span>办理说明</span>
            <Input.TextArea
              aria-label="办理说明"
              placeholder="说明这件事要做什么"
              value={draft.note}
              autoSize={{ minRows: 1, maxRows: 5 }}
              maxLength={10000}
              disabled={busy}
              onChange={(e) => field("note", e.target.value)}
            />
          </label>
        <div className="transaction-config-nav" role="tablist" aria-label="事务配置">
          {configSections.map(({ key, label, icon, unit }, index) => {
            const count = draft[key].length;
            const summary = count ? `${count} ${unit}` : "未配置";
            return <button
              key={key}
              type="button"
              role="tab"
              id={`config-tab-${row.id}-${key}`}
              aria-label={`${label} ${summary}`}
              aria-controls={`config-panel-${row.id}`}
              aria-selected={activeConfig === key}
              tabIndex={activeConfig === key ? 0 : -1}
              className={`transaction-config-tab ${activeConfig === key ? "is-active" : ""}`}
              onClick={() => setActiveConfig(key)}
              onKeyDown={(event) => {
                let next = index;
                if (event.key === "ArrowRight") next = (index + 1) % configSections.length;
                else if (event.key === "ArrowLeft") next = (index + configSections.length - 1) % configSections.length;
                else if (event.key === "Home") next = 0;
                else if (event.key === "End") next = configSections.length - 1;
                else return;
                event.preventDefault();
                setActiveConfig(configSections[next].key);
                const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                tabs?.[next].focus();
              }}
            >
              <span className="transaction-config-icon" aria-hidden="true">{icon}</span>
              <span className="transaction-config-label"><strong>{label}</strong><small>{summary}</small></span>
            </button>;
          })}
        </div>
        <div className="transaction-config-panel" role="tabpanel" id={`config-panel-${row.id}`}
          aria-labelledby={`config-tab-${row.id}-${activeConfig}`} tabIndex={0}>
          {activeConfig === "reference_docs" ? references
            : activeConfig === "files" ? requirements("files")
            : activeConfig === "purchases" ? purchases : requirements("checks")}
        </div>
        <details className="item-more-settings">
          <summary>其他操作</summary>
          <div className="item-settings-body">
            <Button danger icon={<DeleteOutlined />} disabled={busy} onClick={onDelete}>
              删除事务
            </Button>
          </div>
        </details>
      </div>
    </section>
  );
}
