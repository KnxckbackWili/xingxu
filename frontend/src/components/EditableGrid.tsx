import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { Button, Input, Modal, Select, Tooltip } from "antd";
import {
  DeleteOutlined,
  PlusOutlined,
  CheckOutlined,
  LoadingOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { ApiError } from "../api/client";
import type { Row } from "../api/types";
export type Column = {
  key: string;
  title: string;
  type?: "number" | "text" | "select";
  options?: { label: string; value: string }[];
  render?: (row: Row) => ReactNode;
  wide?: boolean;
  mobileCompact?: boolean;
};
export function EditableCell({
  value,
  onSave,
  label,
  placeholder = "点击填写",
  formatText,
  type = "text",
  numberRange,
  options = [],
  saveOnSelect = false,
  customOption,
}: {
  value: any;
  onSave: (from: any, to: any) => Promise<any>;
  label: string;
  placeholder?: string;
  formatText?: (text: string) => string;
  type?: Column["type"] | "textarea";
  numberRange?: { min: number; max: number };
  options?: Column["options"];
  saveOnSelect?: boolean;
  customOption?: { value: string; label: string; placeholder: string; parse: (input: string) => string };
}) {
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(""),
    [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
      "idle",
    ),
    [error, setError] = useState("");
  const [acceptedValue, setAcceptedValue] = useState<{ value: any }>();
  const [enteringCustom, setEnteringCustom] = useState(false);
  const displayValue = acceptedValue ? acceptedValue.value : value;
  const text = formatText ? formatText(String(displayValue ?? "")) : String(displayValue ?? "");
  useEffect(() => setAcceptedValue(undefined), [value]);
  const original = useRef<any>();
  const busy = useRef(false);
  const canceled = useRef(false);
  const conflictOpen = useRef(false);
  const begin = () => {
    original.current = displayValue;
    setDraft(String(displayValue ?? ""));
    setEditing(true);
    setEnteringCustom(false);
    setStatus("idle");
    setError("");
    canceled.current = false;
  };
  const save = async (forceFrom?: any, nextDraft = draft) => {
    if (busy.current || canceled.current || conflictOpen.current) return;
    let to = type === "number" ? Number(nextDraft) : nextDraft;
    if (numberRange && (!nextDraft.trim() || typeof to !== "number" ||
      !Number.isFinite(to) || to < numberRange.min || to > numberRange.max)) {
      setError(`请输入 ${numberRange.min} 到 ${numberRange.max} 之间的数量`);
      setStatus("error");
      return;
    }
    if (enteringCustom && customOption) {
      try { to = customOption.parse(nextDraft); }
      catch (failure) {
        setError((failure as Error).message);
        setStatus("error");
        return;
      }
    }
    const from = forceFrom === undefined ? original.current : forceFrom;
    if (to === from || (to === "" && from == null)) {
      setEditing(false);
      return;
    }
    if (!navigator.onLine) {
      setError("没有网络，内容已保留");
      setStatus("error");
      return;
    }
    busy.current = true;
    setStatus("saving");
    try {
      await onSave(from, to);
      setEditing(false);
      setStatus("saved");
      setError("");
    } catch (e) {
      setStatus("error");
      if (e instanceof ApiError && e.status === 409 && e.detail && typeof e.detail === "object" && "current" in e.detail) {
        const detail = e.detail;
        // Modal autofocus blurs the editor after this request settles.
        // Keep autosave blocked until a person resolves the conflict.
        conflictOpen.current = true;
        Modal.confirm({
          title: "这里有一条新修改",
          content: (
            <>
              <p>
                {(typeof detail.changed_by === "object"
                  ? detail.changed_by?.display_name
                  : detail.changed_by) || "另一位同事"}
                刚把「{label}」改成了：
              </p>
              <strong>{String(detail.current ?? "空")}</strong>
              <p>你填写的是：{nextDraft}</p>
            </>
          ),
          okText: "用我的",
          cancelText: "用对方的",
          onOk: () => {
            conflictOpen.current = false;
            busy.current = false;
            original.current = detail.current;
            return save(detail.current, nextDraft);
          },
          onCancel: () => {
            canceled.current = true;
            conflictOpen.current = false;
            original.current = detail.current;
            setAcceptedValue({ value: detail.current });
            setError("");
            setDraft(String(detail.current ?? ""));
            setEditing(false);
            setStatus("idle");
          },
        });
      } else {
        setError((e as Error).message);
      }
    } finally {
      busy.current = false;
    }
  };
  useEffect(() => {
    if (status !== "saved") return;
    const id = setTimeout(() => setStatus("idle"), 2000);
    return () => clearTimeout(id);
  }, [status]);
  const inputProps = {
    autoFocus: true,
    "aria-label": label,
    value: draft,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    onBlur: () => void save(),
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === "Enter" && !(type === "textarea" && event.shiftKey)) {
        event.preventDefault();
        void save();
      }
      if (event.key === "Escape") {
        event.stopPropagation();
        canceled.current = true;
        setEditing(false);
        setStatus("idle");
      }
    },
  };
  return (
    <div className={`edit-cell ${editing ? "editing" : ""} ${status}`}>
      {editing ? (
        <div className="edit-input">
          {enteringCustom && customOption ? (
            <>
              <Input {...inputProps} aria-label={`${label}名称`} placeholder={customOption.placeholder} readOnly={status === "saving"}
                onBlur={() => {
                  if (!draft.trim() && !busy.current && !conflictOpen.current) setEditing(false);
                  else void save();
                }} />
              {status !== "error" && <Button size="small" aria-label={`保存${label}`} loading={status === "saving"}
                onMouseDown={event => event.preventDefault()} onClick={() => void save()}>保存</Button>}
            </>
          ) : type === "select" ? (
            <Select
              aria-label={label}
              autoFocus
              defaultOpen={saveOnSelect}
              virtual={saveOnSelect ? false : undefined}
              showSearch={!saveOnSelect}
              disabled={saveOnSelect && status === "saving"}
              optionFilterProp="label"
              value={saveOnSelect ? draft : draft || undefined}
              options={customOption ? [...options, customOption] : options}
              onChange={choice => {
                if (choice !== customOption?.value) setDraft(choice);
              }}
              onSelect={choice => {
                if (customOption && choice === customOption.value) {
                  setDraft("");
                  setError("");
                  setStatus("idle");
                  setEnteringCustom(true);
                } else if (saveOnSelect) void save(undefined, choice);
              }}
              onBlur={() => {
                if (!saveOnSelect) void save();
                else if (status === "idle" && !busy.current && !conflictOpen.current) setEditing(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !saveOnSelect) void save();
                if (e.key === "Escape" && !busy.current && !conflictOpen.current) {
                  canceled.current = true;
                  setEditing(false);
                }
              }}
            />
          ) : type === "textarea" ? (
            <Input.TextArea {...inputProps} autoSize={{minRows: 2, maxRows: 8}} title="Enter 保存，Shift + Enter 换行" />
          ) : (
            <Input {...inputProps} type={type === "number" ? "number" : "text"}
              {...(numberRange && { min: numberRange.min, max: numberRange.max, step: "any" })} />
          )}{" "}
          {status === "error" && (
            <Button
              size="small"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void save()}
            >
              重试保存
            </Button>
          )}
        </div>
      ) : (
        <button
          className="cell-button"
          onClick={begin}
          aria-label={`编辑${label}`}
          aria-description={formatText && text ? text : undefined}
        >
          {text !== "" ? (
            type === "select" ? (
              options.find((o) => o.value === displayValue)?.label ||
              text
            ) : (
              text
            )
          ) : (
            <span className="placeholder">{placeholder}</span>
          )}
        </button>
      )}
      <span className="cell-status">
        {status === "saving" ? (
          <LoadingOutlined />
        ) : status === "saved" ? (
          <CheckOutlined />
        ) : status === "error" ? (
          <Tooltip title={error}>
            <WarningOutlined />
          </Tooltip>
        ) : null}
      </span>
      {error && editing && <small className="cell-error">{error}</small>}
    </div>
  );
}
export function AddRow({
  placeholder,
  onAdd,
}: {
  placeholder: string;
  onAdd: (name: string, id: string) => Promise<any>;
}) {
  const [value, setValue] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const pendingId = useRef<string>();
  const add = async () => {
    if (!value.trim() || busy) return;
    setBusy(true);
    try {
      pendingId.current ||= crypto.randomUUID();
      await onAdd(value.trim(), pendingId.current);
      pendingId.current = undefined;
      setValue("");
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="add-row">
      <PlusOutlined />
      <Input
        variant="borderless"
        placeholder={placeholder}
        value={value}
        readOnly={busy}
        aria-busy={busy}
        onChange={(e) => setValue(e.target.value)}
        onPressEnter={() => void add()}
      />
      {value && (
        <Button loading={busy} type="text" onClick={() => void add()}>
          添加
        </Button>
      )}
      {error && <span className="danger-text">{error}</span>}
    </div>
  );
}
export default function EditableGrid({
  rows,
  columns,
  onSave,
  onDelete,
  onAdd,
  addPlaceholder = "输入名称，按回车添加",
  rowPrefix,
  mobileOverview,
  mobileSummaryField,
  empty = "还没有记录",
  onReorder,
}: {
  rows: Row[];
  columns: Column[];
  onSave: (row: Row, key: string, from: any, to: any) => Promise<any>;
  onDelete?: (row: Row) => void;
  onAdd?: (name: string, id: string) => Promise<any>;
  addPlaceholder?: string;
  rowPrefix?: (row: Row) => ReactNode;
  mobileOverview?: { render: (row: Row) => ReactNode; detailsLabel: string; hiddenFields: string[] };
  mobileSummaryField?: string;
  empty?: string;
  onReorder?: (from: string, to: string) => void;
}) {
  const dragging = useRef<string>("");
  const summaryColumn = columns.find(column => column.key === mobileSummaryField);
  const render = (row: Row, col: Column) =>
    col.render ? (
      col.render(row)
    ) : (
      <EditableCell
        value={row[col.key]}
        label={col.title}
        type={col.type}
        options={col.options}
        onSave={(from, to) => onSave(row, col.key, from, to)}
      />
    );
  return (
    <div className="grid-container">
      <div className="desktop-grid">
        <table>
          <thead>
            <tr>
              {rowPrefix && <th className="check-column" />}
              {columns.map((c) => (
                <th key={c.key} className={c.wide ? "wide" : ""}>
                  {c.title}
                </th>
              ))}
              {onDelete && <th className="action-column" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                draggable={Boolean(onReorder)}
                onDragStart={() => {
                  dragging.current = row.id;
                }}
                onDragOver={(e) => onReorder && e.preventDefault()}
                onDrop={() => {
                  if (dragging.current && dragging.current !== row.id)
                    onReorder?.(dragging.current, row.id);
                }}
              >
                {rowPrefix && <td>{rowPrefix(row)}</td>}
                {columns.map((c) => (
                  <td key={c.key}>{render(row, c)}</td>
                ))}
                {onDelete && (
                  <td>
                    <Button
                      type="text"
                      aria-label="删除此行"
                      className="row-delete"
                      icon={<DeleteOutlined />}
                      onClick={() => onDelete(row)}
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mobile-grid">
        {rows.map((row, index) => {
          const deleteButton = onDelete && (
            <Button type="text" aria-label="删除此行" icon={<DeleteOutlined />} onClick={() => onDelete(row)}>
              {mobileOverview ? "删除此行" : undefined}
            </Button>
          );
          const fields = <>
            {!mobileOverview && <div className="mobile-record-head">
              {onReorder && index > 0 && (
                <Button
                  type="text"
                  aria-label="上移此行"
                  onClick={() => onReorder(row.id, rows[index - 1].id)}
                >
                  ↑
                </Button>
              )}
              {rowPrefix?.(row)}
              <span>{String(row.name || row.vehicle_no || row.description || "记录")}</span>
              {deleteButton}
            </div>}
            {!mobileOverview && summaryColumn && render(row, summaryColumn)}
            {columns.some((c) => c.mobileCompact) && (
              <div className="mobile-checks">
                {columns
                  .filter((c) => c.mobileCompact)
                  .map((c) => (
                    <div key={c.key}>
                      <label>{c.title}</label>
                      {render(row, c)}
                    </div>
                  ))}
              </div>
            )}
            {columns
              .filter((c) => !c.mobileCompact && c.key !== mobileSummaryField && !mobileOverview?.hiddenFields.includes(c.key))
              .map((c) => (
                <div className="mobile-field" key={c.key}>
                  <label>{c.title}</label>
                  {render(row, c)}
                </div>
              ))}
          </>;
          return <article className="mobile-record" key={row.id}>
            {mobileOverview ? <>
              {mobileOverview.render(row)}
              {summaryColumn && render(row, summaryColumn)}
              <details className="mobile-ledger-fields">
                <summary>{mobileOverview.detailsLabel}</summary>
                {fields}
                {deleteButton}
              </details>
            </> : fields}
          </article>;
        })}
      </div>
      {rows.length === 0 && <div className="inline-empty">{empty}</div>}
      {onAdd && <AddRow placeholder={addPlaceholder} onAdd={onAdd} />}
    </div>
  );
}
