import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, Input, InputNumber, Select, Tag } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckOutlined,
  DeleteOutlined,
  DownOutlined,
  PlusOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { ApiError } from "../api/client";
import { labels, uuid, type Row } from "../api/types";
import "../styles/template-item-editor.css";

export type ItemChanges = Record<string, { from: any; to: any }>;
type Entry = { id: string; name: string; [key: string]: any };
type ItemDraft = Row & { checks: Entry[]; files: Entry[] };
type Props = {
  row: Row;
  rows: Row[];
  onSave: (changes: ItemChanges) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onAddChild: () => void;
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
function blockedParents(rows: Row[], root: string) {
  const ids = new Set([root]);
  let previous = 0;
  while (previous !== ids.size) {
    previous = ids.size;
    rows.forEach((row) => {
      if (ids.has(row.parent_id)) ids.add(row.id);
    });
  }
  return ids;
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
  onAddChild,
  onDelete,
  onSelectItem,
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
  const [openCheck, setOpenCheck] = useState<string>();
  const [openFile, setOpenFile] = useState<string>();
  const [online, setOnline] = useState(navigator.onLine);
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
    kind: "checks" | "files",
    id: string,
    changes: Record<string, any>,
  ) =>
    field(
      kind,
      draft[kind].map((entry) =>
        entry.id === id ? { ...entry, ...changes } : entry,
      ),
    );
  const addEntry = (kind: "checks" | "files") => {
    const id = uuid();
    const entry =
      kind === "checks"
        ? { id, name: "", description: "", required: true, safety: false }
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
    (kind === "checks" ? setOpenCheck : setOpenFile)(id);
  };
  const moveEntry = (
    kind: "checks" | "files",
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
      setError("请填写事项名称。");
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
              ? key === "checks" || key === "files"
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
  const excluded = blockedParents(rows, row.id);
  const children = rows.filter((item) => item.parent_id === row.id);
  const typeLabel =
    draft.kind === "chapter"
      ? "分组"
      : draft.kind === "document"
        ? "资料清单"
        : draft.kind === "item"
          ? "物品"
          : "事项";
  const sectionId = (kind: string) => `item-${row.id}-${kind}`;
  const entryActions = (kind: "checks" | "files", index: number) => {
    const name = kind === "checks" ? "检查要点" : "资料";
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
      title = checking ? "检查要点" : "要交的资料";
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
            <span>{draft[kind].length}</span>
          </h3>
          <Button
            aria-label={checking ? "加检查要点" : "加资料"}
            icon={<PlusOutlined />}
            disabled={busy}
            onClick={() => addEntry(kind)}
          >
            {checking ? "加检查要点" : "加资料"}
          </Button>
        </div>
        {!draft[kind].length && (
          <p className="item-empty">
            {checking
              ? "写下这件事的操作要求和检查标准。"
              : "列出这件事需要提交的文件。"}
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
  return (
    <section className="template-item-editor" aria-label={`编辑${row.name}`}>
      <div className="item-save-toolbar">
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
        <div className="item-context">
          <span>{row.number || ""}</span>
          <Tag>{typeLabel}</Tag>
          {row.chapter && (
            <span className="item-parent-path">{row.chapter}</span>
          )}
        </div>
        <label className="item-field item-name-field">
          <span>事项名称</span>
          <Input
            aria-label="事项名称"
            value={draft.name}
            maxLength={work && isVehicle(draft) ? 200 : 500}
            disabled={busy}
            onChange={(e) => field("name", e.target.value)}
          />
        </label>
        <div className="item-basic-row">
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
          <label className="item-field item-note-field">
            <span>事项说明</span>
            <Input.TextArea
              aria-label="事项说明"
              placeholder="说明这件事要做什么"
              value={draft.note}
              autoSize={{ minRows: 1, maxRows: 5 }}
              maxLength={10000}
              disabled={busy}
              onChange={(e) => field("note", e.target.value)}
            />
          </label>
        </div>
        {draft.kind === "chapter" && (
          <p className="item-type-note">
            这个分组用于整理下面的事项，不单独记录完成状态。
          </p>
        )}
        {draft.kind === "document" && (
          <p className="item-type-note">
            在下面统一维护这组要交的文件，每份资料都可以单独设置提交范围。
          </p>
        )}
        {draft.kind === "item" && (
          <div className="item-stock-fields">
            <label className="item-field">
              <span>数量</span>
              <InputNumber
                aria-label="物品数量"
                value={draft.quantity}
                min={0}
                disabled={busy}
                onChange={(value) => field("quantity", value)}
              />
            </label>
            <label className="item-field">
              <span>单位</span>
              <Input
                aria-label="物品单位"
                value={draft.unit}
                maxLength={50}
                disabled={busy}
                onChange={(e) => field("unit", e.target.value)}
              />
            </label>
            <label className="item-field">
              <span>规格 / 型号</span>
              <Input
                aria-label="物品规格"
                value={draft.spec}
                maxLength={500}
                disabled={busy}
                onChange={(e) => field("spec", e.target.value)}
              />
            </label>
          </div>
        )}
        {draft.kind !== "chapter" && (
          <>
            <nav className="item-section-nav" aria-label="事项内容定位">
              {work && (
                <a href={`#${sectionId("checks")}`}>
                  检查要点 {draft.checks.length}
                </a>
              )}
              <a href={`#${sectionId("files")}`}>
                要交的资料 {draft.files.length}
              </a>
            </nav>
            <div
              className={`item-requirements-grid ${work ? "has-checks" : ""}`}
            >
              {work && requirements("checks")}
              {requirements("files")}
            </div>
          </>
        )}
        <section className="item-children" aria-label="子事项">
          <div className="item-section-heading">
            <h3>
              子事项<span>{children.length}</span>
            </h3>
            <Button
              aria-label="添加子事项"
              icon={<PlusOutlined />}
              disabled={busy}
              onClick={onAddChild}
            >
              添加子事项
            </Button>
          </div>
          {children.length ? (
            <div className="item-child-list">
              {children.map((child) => (
                <button
                  type="button"
                  key={child.id}
                  disabled={busy || !onSelectItem}
                  onClick={() => onSelectItem?.(child.id)}
                >
                  <span>{child.number}</span>
                  {child.name}
                  <RightOutlined />
                </button>
              ))}
            </div>
          ) : (
            <p className="item-empty">需要分开安排时，可以继续拆分。</p>
          )}
        </section>
        <details className="item-more-settings">
          <summary>更多设置</summary>
          <div className="item-settings-body">
            <label className="item-field">
              <span>上级事项</span>
              <Select
                aria-label="上级事项"
                value={draft.parent_id || "__root__"}
                disabled={busy}
                showSearch
                optionFilterProp="label"
                options={[
                  { value: "__root__", label: "顶层事项" },
                  ...rows
                    .filter((parent) => !excluded.has(parent.id))
                    .map((parent) => ({
                      value: parent.id,
                      label: `${parent.number || ""} ${parent.name}`,
                    })),
                ]}
                onChange={(parent) =>
                  field("parent_id", parent === "__root__" ? null : parent)
                }
              />
            </label>
            {draft.kind !== "chapter" && (
              <Checkbox
                checked={draft.optional}
                disabled={busy}
                onChange={(e) => field("optional", e.target.checked)}
              >
                可选事项，创建项目时按需选择
              </Checkbox>
            )}
            <div>
              <Button
                danger
                icon={<DeleteOutlined />}
                disabled={busy}
                onClick={onDelete}
              >
                删除事项
              </Button>
            </div>
          </div>
        </details>
      </div>
    </section>
  );
}
