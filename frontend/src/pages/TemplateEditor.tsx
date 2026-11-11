import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Dropdown,
  Input,
  Modal,
  Select,
  Tag,
  message,
} from "antd";
import {
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowUpOutlined,
  CarOutlined,
  CheckSquareOutlined,
  DeleteOutlined,
  DownOutlined,
  DownloadOutlined,
  EditOutlined,
  FileTextOutlined,
  FolderOutlined,
  MoreOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  ApiError,
  api,
  download,
  patch,
  post,
  put,
  remove,
} from "../api/client";
import { uuid, type Row } from "../api/types";
import { EditableCell } from "../components/EditableGrid";
import { EmptyState, Loading, PageTitle } from "../components/Shared";
import { useVisiblePolling } from "../sync/useVisiblePolling";
import "../styles/template-editor.css";

type Check = {
  id: string;
  name: string;
  description: string;
  required: boolean;
  safety: boolean;
};
type FileRequirement = {
  id: string;
  code: string;
  name: string;
  template_no: string;
  required: boolean;
  scope: "project" | "vehicle";
  note: string;
};
type TemplateRow = Row & {
  kind: string;
  name: string;
  parent_id?: string | null;
  number?: string;
  stage?: string;
  note?: string;
  optional?: boolean;
  per_vehicle?: boolean;
  checks?: Check[];
  files?: FileRequirement[];
  sort_order?: number;
};
const KIND_LABELS: Record<string, string> = {
  chapter: "分组",
  work: "工作",
  document: "资料",
  step: "车辆环节",
  item: "物品",
};
const KIND_ICONS: Record<string, React.ReactNode> = {
  chapter: <FolderOutlined />,
  work: <CheckSquareOutlined />,
  document: <FileTextOutlined />,
  step: <CarOutlined />,
  item: <PlusOutlined />,
};
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const EMPTY_CHECKS: Check[] = [];
const EMPTY_FILES: FileRequirement[] = [];
const isVehicle = (row: TemplateRow) =>
  row.kind === "step" || (row.kind === "work" && row.per_vehicle);
const rowKind = (row: TemplateRow) => (isVehicle(row) ? "step" : row.kind);

function childrenOf(rows: TemplateRow[], parent: string | null): TemplateRow[] {
  return rows
    .filter((row) => (row.parent_id || null) === parent)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
}
function descendantIds(rows: TemplateRow[], id: string): string[] {
  const found = new Set<string>();
  const visit = (parent: string) =>
    childrenOf(rows, parent).forEach((row) => {
      if (!found.has(row.id)) {
        found.add(row.id);
        visit(row.id);
      }
    });
  visit(id);
  return [...found];
}
function inheritedStage(rows: TemplateRow[], row: TemplateRow): string {
  const visited = new Set<string>();
  let current: TemplateRow | undefined = row;
  while (current && !visited.has(current.id)) {
    if (current.stage) return current.stage;
    visited.add(current.id);
    current = rows.find((candidate) => candidate.id === current?.parent_id);
  }
  return "未设置阶段";
}

/** Array edits keep the original snapshot until saved, including during polling. */
export function TemplateArrayEditor({
  kind,
  value,
  onSave,
  onDirtyChange,
}: {
  kind: "checks" | "files";
  value: Check[] | FileRequirement[];
  onSave: (from: any[], to: any[]) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<any[]>(() => copy(value));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<{
    current: any[];
    changed_by?: any;
  }>();
  const original = useRef<any[]>(copy(value));
  const latest = useRef(value);
  latest.current = value;
  // An accepted conflict value can be newer than the latest poll. Resync only
  // when the server snapshot changes, not merely when dirty becomes false.
  useEffect(() => {
    if (!dirty) {
      setDraft(copy(value));
      original.current = copy(value);
    }
  }, [value]);
  const change = (next: any[]) => {
    if (!dirty) original.current = copy(draft);
    setDraft(next);
    setDirty(true);
    onDirtyChange(true);
    setError("");
  };
  const edit = (index: number, field: string, next: unknown) =>
    change(
      draft.map((row, i) => (i === index ? { ...row, [field]: next } : row)),
    );
  const accept = (next: any[]) => {
    setDraft(copy(next));
    original.current = copy(next);
    setDirty(false);
    onDirtyChange(false);
    setError("");
    setConflict(undefined);
  };
  const save = async (from = original.current) => {
    if (busy) return;
    if (!navigator.onLine) {
      setError("没有网络，内容已保留，联网后可以重试保存。");
      return;
    }
    if (draft.some((row) => !row.name.trim())) {
      setError(
        kind === "checks"
          ? "请填写每条检查要点的名称。"
          : "请填写每份资料的名称。",
      );
      return;
    }
    setBusy(true);
    try {
      await onSave(from, draft);
      accept(draft);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict({
          current: Array.isArray(e.detail.current) ? e.detail.current : [],
          changed_by: e.detail.changed_by,
        });
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const add = () =>
    change([
      ...draft,
      kind === "checks"
        ? {
            id: uuid(),
            name: "",
            description: "",
            required: true,
            safety: false,
          }
        : {
            id: uuid(),
            code: "",
            name: "",
            template_no: "",
            required: true,
            scope: "project",
            note: "",
          },
    ]);
  const move = (index: number, offset: number) => {
    const next = [...draft];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    change(next);
  };
  const title = kind === "checks" ? "检查要点" : "关联资料";
  return (
    <section className="template-detail-section" aria-label={title}>
      <div className="template-detail-heading">
        <h3>
          {title}
          <span>{draft.length}</span>
        </h3>
        <Button
          size="small"
          icon={<PlusOutlined />}
          disabled={busy}
          onClick={add}
        >
          {kind === "checks" ? "加检查要点" : "加资料"}
        </Button>
      </div>
      <p className="muted">
        {kind === "checks"
          ? "补充操作步骤、验收要求和安全提醒。"
          : "资料跟着这件事一起安排，可以按项目交一份，也可以每台车各交一份。"}
      </p>
      {!draft.length && (
        <div className="template-detail-empty">
          {kind === "checks" ? "还没有检查要点" : "还没有关联资料"}
        </div>
      )}
      {draft.map((item, index) => (
        <div className="template-detail-card" key={item.id || index}>
          <div className="template-detail-card-head">
            <span>{index + 1}</span>
            <label className="template-form-field template-field-grow">
              <span>{kind === "checks" ? "检查要点" : "资料名称"}</span>
              <Input
                aria-label={`${kind === "checks" ? "检查要点" : "资料名称"} ${index + 1}`}
                value={item.name}
                maxLength={300}
                disabled={busy}
                onChange={(e) => edit(index, "name", e.target.value)}
              />
            </label>
          </div>
          {kind === "checks" ? (
            <label className="template-form-field">
              <span>做法 / 验收要求</span>
              <Input.TextArea
                aria-label={`检查说明 ${index + 1}`}
                value={item.description}
                maxLength={5000}
                autoSize={{ minRows: 1, maxRows: 5 }}
                disabled={busy}
                onChange={(e) => edit(index, "description", e.target.value)}
              />
            </label>
          ) : (
            <>
              <div className="template-detail-pair">
                <label className="template-form-field">
                  <span>资料编号</span>
                  <Input
                    aria-label={`资料编号 ${index + 1}`}
                    value={item.code}
                    maxLength={40}
                    placeholder="可选"
                    disabled={busy}
                    onChange={(e) => edit(index, "code", e.target.value)}
                  />
                </label>
                <label className="template-form-field">
                  <span>模板编号</span>
                  <Input
                    aria-label={`模板编号 ${index + 1}`}
                    value={item.template_no}
                    maxLength={100}
                    placeholder="可选，如模板 16"
                    disabled={busy}
                    onChange={(e) => edit(index, "template_no", e.target.value)}
                  />
                </label>
              </div>
              <label className="template-form-field">
                <span>提交范围</span>
                <Select
                  aria-label={`资料提交范围 ${index + 1}`}
                  value={item.scope}
                  disabled={busy}
                  options={[
                    { value: "project", label: "项目交一份" },
                    { value: "vehicle", label: "每台车各交一份" },
                  ]}
                  onChange={(next) => edit(index, "scope", next)}
                />
              </label>
              <label className="template-form-field">
                <span>给提交人的说明</span>
                <Input.TextArea
                  aria-label={`资料说明 ${index + 1}`}
                  value={item.note}
                  maxLength={5000}
                  autoSize={{ minRows: 1, maxRows: 5 }}
                  disabled={busy}
                  onChange={(e) => edit(index, "note", e.target.value)}
                />
              </label>
            </>
          )}
          <div className="template-detail-card-foot">
            <div className="template-check-options">
              <Checkbox
                checked={item.required}
                disabled={busy}
                onChange={(e) => edit(index, "required", e.target.checked)}
              >
                {kind === "checks" ? "必做" : "必须交"}
              </Checkbox>
              {kind === "checks" && (
                <Checkbox
                  checked={item.safety}
                  disabled={busy}
                  onChange={(e) => edit(index, "safety", e.target.checked)}
                >
                  安全要点
                </Checkbox>
              )}
            </div>
            <div className="template-inline-actions">
              <Button
                size="small"
                type="text"
                aria-label={`${title} ${index + 1} 上移`}
                icon={<ArrowUpOutlined />}
                disabled={busy || index === 0}
                onClick={() => move(index, -1)}
              />
              <Button
                size="small"
                type="text"
                aria-label={`${title} ${index + 1} 下移`}
                icon={<ArrowDownOutlined />}
                disabled={busy || index === draft.length - 1}
                onClick={() => move(index, 1)}
              />
              <Button
                size="small"
                type="text"
                danger
                aria-label={`删除${title} ${index + 1}`}
                icon={<DeleteOutlined />}
                disabled={busy}
                onClick={() => change(draft.filter((_, i) => i !== index))}
              />
            </div>
          </div>
        </div>
      ))}
      {conflict && (
        <Alert
          type="warning"
          showIcon
          message={`${typeof conflict.changed_by === "object" ? conflict.changed_by?.display_name || "另一位同事" : conflict.changed_by || "另一位同事"}刚修改了${title}`}
          description={
            <>
              <p>对方现在的内容：</p>
              <ul className="template-conflict-values">
                {conflict.current.length ? (
                  conflict.current.map((entry, i) => (
                    <li key={entry.id || i}>
                      <strong>{entry.name || "未命名"}</strong>
                      <span>
                        {kind === "checks"
                          ? [
                              entry.description,
                              entry.required ? "必做" : "选做",
                              entry.safety ? "安全要点" : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : [
                              entry.code,
                              entry.template_no,
                              entry.scope === "vehicle"
                                ? "每台车一份"
                                : "项目一份",
                              entry.required ? "必须交" : "选交",
                              entry.note,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                      </span>
                    </li>
                  ))
                ) : (
                  <li>没有内容</li>
                )}
              </ul>
              <p>你的草稿仍保留在上方，请选择保留哪一份。</p>
              <div className="template-inline-actions">
                <Button
                  loading={busy}
                  onClick={() => void save(conflict.current)}
                >
                  用我的
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => accept(conflict.current)}
                >
                  用对方的
                </Button>
              </div>
            </>
          }
        />
      )}
      {error && <Alert type="error" showIcon message={error} />}
      {dirty && !conflict && (
        <div className="template-save-bar">
          <span className="muted">有未保存的修改</span>
          <Button disabled={busy} onClick={() => accept(latest.current)}>
            放弃修改
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            保存{title}
          </Button>
        </div>
      )}
    </section>
  );
}

export function TemplateEditor() {
  const { id = "" } = useParams();
  const [data, setData] = useState<any>();
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [dirtySections, setDirtySections] = useState<Record<string, boolean>>(
    {},
  );
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState("");
  const [adding, setAdding] = useState<{
    id: string;
    kind: string;
    parent: string | null;
    name: string;
  }>();
  const [addingBusy, setAddingBusy] = useState(false);
  const [addingError, setAddingError] = useState("");
  const [moving, setMoving] = useState(false);
  const load = () =>
    api(`/templates/${id}`)
      .then((value) => {
        setData(value);
        setError("");
      })
      .catch((e) => setError(e.message));
  useVisiblePolling(load, id);
  if (!data) return <Loading error={error} />;
  const template = data.template || data;
  const rows = (data.rows || []) as TemplateRow[];
  const selected = rows.find((row) => row.id === selectedId);
  const term = keyword.trim().toLowerCase();
  const matches = (row: TemplateRow) =>
    !term ||
    [
      row.name,
      row.note,
      row.number,
      row.stage,
      ...(row.checks || []).flatMap((check) => [check.name, check.description]),
      ...(row.files || []).flatMap((file) => [file.name, file.code]),
    ].some((value) =>
      String(value || "")
        .toLowerCase()
        .includes(term),
    );
  const shown = (row: TemplateRow): boolean =>
    matches(row) ||
    descendantIds(rows, row.id).some((child) =>
      matches(rows.find((r) => r.id === child)!),
    );
  const select = (next?: string) => {
    if (next === selectedId) return;
    const change = () => {
      setSelectedId(next);
      setDirtySections({});
    };
    if (Object.values(dirtySections).some(Boolean))
      Modal.confirm({
        title: "还有未保存的内容",
        content: "检查要点或关联资料的修改还没保存。关闭后将放弃这份草稿。",
        okText: "放弃并继续",
        cancelText: "继续编辑",
        onOk: change,
      });
    else change();
  };
  const save = async (row: TemplateRow, key: string, from: any, to: any) => {
    await patch(`/templates/${id}/rows/${row.id}`, { [key]: { from, to } });
    await load();
  };
  const beginAdd = (kind: string, parent: string | null = null) => {
    setAdding({ id: uuid(), kind, parent, name: "" });
    setAddingError("");
  };
  const add = async () => {
    if (!adding || addingBusy) return;
    if (!adding.name.trim()) {
      setAddingError("请填写名称。");
      return;
    }
    setAddingBusy(true);
    try {
      await post(`/templates/${id}/rows`, {
        id: adding.id,
        kind: adding.kind === "step" ? "work" : adding.kind,
        name: adding.name.trim(),
        parent_id: adding.parent,
        ...(adding.kind === "step" ? { per_vehicle: true } : {}),
        ...(adding.kind === "item" ? { quantity: 1, unit: "件" } : {}),
      });
      await load();
      if (adding.parent)
        setCollapsed((old) => {
          const next = new Set(old);
          next.delete(adding.parent!);
          return next;
        });
      setAdding(undefined);
    } catch (e) {
      setAddingError((e as Error).message);
    } finally {
      setAddingBusy(false);
    }
  };
  const move = async (row: TemplateRow, offset: number) => {
    const siblings = childrenOf(rows, row.parent_id || null);
    const other = siblings[siblings.findIndex((r) => r.id === row.id) + offset];
    if (!other || moving) return;
    const ids = rows.map((r) => r.id),
      a = ids.indexOf(row.id),
      b = ids.indexOf(other.id);
    [ids[a], ids[b]] = [ids[b], ids[a]];
    setMoving(true);
    try {
      await put(`/templates/${id}/rows/order`, { ids });
      await load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setMoving(false);
    }
  };
  const deleteRow = (row: TemplateRow) => {
    const descendants = descendantIds(rows, row.id);
    Modal.confirm({
      title: `删除事项「${row.name}」？`,
      content: descendants.length
        ? `下面的 ${descendants.length} 个子事项也会一起删除。已创建的项目不受影响。`
        : "已创建的项目不受影响。删除后可以撤销。",
      okText: "删除",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        await remove(`/templates/${id}/rows/${row.id}`);
        await load();
        if (selectedId === row.id || descendants.includes(selectedId || "")) {
          setSelectedId(undefined);
          setDirtySections({});
        }
        message.success({
          content: (
            <span>
              已删除{" "}
              <Button
                type="link"
                onClick={async () => {
                  try {
                    await post(`/templates/${id}/rows/${row.id}/restore`);
                    await load();
                    message.destroy();
                  } catch (e) {
                    message.error((e as Error).message);
                  }
                }}
              >
                撤销
              </Button>
            </span>
          ),
          duration: 8,
        });
      },
    });
  };
  const addMenu = (parent: string | null) => ({
    items: ["work", "step", "document", "item", "chapter"].map((kind) => ({
      key: kind,
      icon: KIND_ICONS[kind],
      label: `加${KIND_LABELS[kind]}`,
    })),
    onClick: ({ key }: { key: string }) => beginAdd(key, parent),
  });
  const actions = (row: TemplateRow) => {
    const siblings = childrenOf(rows, row.parent_id || null),
      index = siblings.findIndex((r) => r.id === row.id);
    return (
      <Dropdown
        trigger={["click"]}
        menu={{
          items: [
            { key: "edit", label: "编辑详情", icon: <EditOutlined /> },
            {
              key: "up",
              label: "上移",
              icon: <ArrowUpOutlined />,
              disabled: index === 0 || moving,
            },
            {
              key: "down",
              label: "下移",
              icon: <ArrowDownOutlined />,
              disabled: index === siblings.length - 1 || moving,
            },
            {
              key: "outdent",
              label: "提升一级",
              icon: <ArrowLeftOutlined />,
              disabled: !row.parent_id || moving,
            },
            { type: "divider" },
            {
              key: "delete",
              label: "删除",
              icon: <DeleteOutlined />,
              danger: true,
            },
          ],
          onClick: ({ key }) => {
            if (key === "edit") select(row.id);
            if (key === "up") void move(row, -1);
            if (key === "down") void move(row, 1);
            if (key === "delete") deleteRow(row);
            if (key === "outdent") {
              const parent = rows.find(
                (candidate) => candidate.id === row.parent_id,
              );
              void save(
                row,
                "parent_id",
                row.parent_id,
                parent?.parent_id || null,
              ).catch((e) => message.error(e.message));
            }
          },
        }}
      >
        <Button
          type="text"
          aria-label={`${row.name}操作`}
          icon={<MoreOutlined />}
        />
      </Dropdown>
    );
  };
  const renderRows = (
    parent: string | null,
    prefix = "",
    depth = 0,
    ancestorMatches = false,
  ): React.ReactNode =>
    childrenOf(rows, parent).map((row, index) => {
      if (!ancestorMatches && !shown(row)) return null;
      const number = row.number || `${prefix}${index + 1}`;
      const kind = rowKind(row);
      const children = childrenOf(rows, row.id);
      const closed = collapsed.has(row.id) && !term;
      return (
        <section
          className="template-node"
          key={row.id}
          data-deep={depth >= 2}
          aria-label={`事项 ${number} ${row.name}`}
        >
          <article
            className={`template-tree-row ${selectedId === row.id ? "is-selected" : ""}`}
            aria-label={`${number} ${KIND_LABELS[kind]} ${row.name}`}
          >
            {children.length > 0 ? (
              <button
                type="button"
                className="template-collapse"
                aria-label={`${closed ? "展开" : "收起"}子事项 ${row.name}`}
                aria-expanded={!closed}
                onClick={() =>
                  setCollapsed((old) => {
                    const next = new Set(old);
                    next.has(row.id) ? next.delete(row.id) : next.add(row.id);
                    return next;
                  })
                }
              >
                {closed ? <RightOutlined /> : <DownOutlined />}
              </button>
            ) : (
              <span className="template-leaf-spacer" aria-hidden />
            )}
            <div className="template-row-content">
              <div className="template-row-identity">
                <span className="template-number">{number}</span>
                <span className={`template-kind is-${kind}`}>
                  {KIND_ICONS[kind]}
                  <span>{KIND_LABELS[kind]}</span>
                </span>
                {children.length > 0 && (
                  <span className="template-child-count">
                    {children.length} 个子事项
                  </span>
                )}
              </div>
              <EditableCell
                label={`事项 ${number} 名称`}
                value={row.name}
                onSave={(from, to) => save(row, "name", from, to)}
              />
              <div className="template-row-summary">
                {row.note && <span>{row.note}</span>}
                {(row.checks?.length || 0) > 0 && (
                  <span>{row.checks!.length} 条检查要点</span>
                )}
                {(row.files?.length || 0) > 0 && (
                  <span>{row.files!.length} 份关联资料</span>
                )}
                {row.kind === "item" && (
                  <span>
                    {row.quantity ?? "待定"} {row.unit} {row.spec}
                  </span>
                )}
                {row.optional && <Tag>可选</Tag>}
              </div>
            </div>
            <div className="template-row-actions">
              <Dropdown trigger={["click"]} menu={addMenu(row.id)}>
                <Button
                  type="text"
                  icon={<PlusOutlined />}
                  aria-label={`给${row.name}添加子事项`}
                >
                  子事项
                </Button>
              </Dropdown>
              <Button
                type="text"
                className="template-details-button"
                aria-label={`编辑${row.name}详情`}
                icon={<EditOutlined />}
                onClick={() => select(row.id)}
              >
                详情
              </Button>
              {actions(row)}
            </div>
          </article>
          {!closed && children.length > 0 && (
            <div className="template-node-children">
              {renderRows(
                row.id,
                `${number}.`,
                depth + 1,
                ancestorMatches || matches(row),
              )}
            </div>
          )}
        </section>
      );
    });
  const excludedParents = selected
    ? new Set([selected.id, ...descendantIds(rows, selected.id)])
    : new Set();
  const field = (
    row: TemplateRow,
    key: string,
    label: string,
    type: "text" | "number" = "text",
  ) => (
    <div className="template-form-field">
      <label>{label}</label>
      <EditableCell
        value={row[key]}
        label={label}
        type={type}
        onSave={(from, to) => save(row, key, from, to)}
      />
    </div>
  );
  return (
    <>
      <Link className="back-link" to="/templates">
        <ArrowLeftOutlined />
        返回模板
      </Link>
      <PageTitle
        eyebrow="模板编辑"
        title={template.name}
        description="每个事项都能继续拆分，工作、车辆环节和资料按实际关系放在一起。"
        actions={
          <div className="template-inline-actions">
            <Button
              icon={<DownloadOutlined />}
              onClick={() => download(`/templates/${id}/export.xlsx`)}
            >
              导出 Excel
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => beginAdd("work")}
            >
              新增事项
            </Button>
          </div>
        }
      />
      {error && <Alert type="error" message={error} />}
      <section className="surface template-editor-surface">
        <div className="template-meta">
          <label>模板名称</label>
          <EditableCell
            value={template.name}
            label="模板名称"
            onSave={async (from, to) => {
              await patch(`/templates/${id}`, { name: { from, to } });
              await load();
            }}
          />
          <label>说明</label>
          <EditableCell
            value={template.note}
            label="模板说明"
            onSave={async (from, to) => {
              await patch(`/templates/${id}`, { note: { from, to } });
              await load();
            }}
          />
        </div>
        <div className="template-tree-toolbar">
          <Input
            aria-label="查找模板内容"
            prefix={<SearchOutlined />}
            allowClear
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="查找事项、检查要点或资料"
          />
          <span className="muted">
            {rows.length} 个事项 · {childrenOf(rows, null).length} 个顶层事项
          </span>
          <Dropdown trigger={["click"]} menu={addMenu(null)}>
            <Button icon={<PlusOutlined />}>添加事项</Button>
          </Dropdown>
        </div>
        <p className="template-tree-hint">
          事项按层级自动编号。每一项都可添加子事项、移动到其他事项下或提升一级；资料和检查要点在详情中编辑。
        </p>
        {rows.length ? (
          <div className="template-tree">
            {renderRows(null)}
            {term && !rows.some(matches) && (
              <EmptyState
                title="没有找到匹配内容"
                description="试试其他关键词。"
              />
            )}
          </div>
        ) : (
          <EmptyState
            title="从第一件事开始"
            description="先写下要做的事，需要时再继续拆分子事项。"
            action={
              <Button icon={<PlusOutlined />} onClick={() => beginAdd("work")}>
                新增事项
              </Button>
            }
          />
        )}
      </section>
      <Drawer
        open={Boolean(selectedId)}
        title={
          selected ? `${selected.number || ""} ${selected.name}` : "事项已删除"
        }
        width={560}
        onClose={() => select(undefined)}
        className="template-detail-drawer"
        destroyOnHidden
      >
        {selected ? (
          <div key={selected.id} className="template-detail">
            <div className="template-detail-intro">
              <Tag icon={KIND_ICONS[rowKind(selected)]}>
                {KIND_LABELS[rowKind(selected)]}
              </Tag>
              <span className="muted">格子直接编辑，修改后自动保存</span>
            </div>
            {field(selected, "name", "事项名称")}
            <div className="template-form-field">
              <label>上级事项</label>
              <EditableCell
                value={selected.parent_id || "__root__"}
                label="上级事项"
                type="select"
                options={[
                  { value: "__root__", label: "顶层（没有上级事项）" },
                  ...rows
                    .filter((parent) => !excludedParents.has(parent.id))
                    .map((parent) => ({
                      value: parent.id,
                      label: `${parent.number || ""} ${parent.name}`,
                    })),
                ]}
                onSave={(from, to) =>
                  save(
                    selected,
                    "parent_id",
                    from === "__root__" ? null : from,
                    to === "__root__" ? null : to,
                  )
                }
              />
            </div>
            {(selected.kind === "chapter" ||
              selected.kind === "work" ||
              selected.kind === "step") && (
              <div className="template-form-field">
                <label>阶段</label>
                <EditableCell
                  value={selected.stage}
                  label="阶段"
                  onSave={(from, to) => save(selected, "stage", from, to)}
                />
                {!selected.stage && (
                  <small className="muted">
                    当前继承：{inheritedStage(rows, selected)}
                  </small>
                )}
              </div>
            )}
            {field(selected, "note", "说明")}
            {selected.kind === "chapter" && (
              <p className="template-detail-note">
                这个分组只用于整理内容，不会生成需要完成的工作；其他类型的事项也能添加子事项。
              </p>
            )}
            {selected.kind !== "chapter" && (
              <>
                <div className="template-form-field">
                  <label>项目是否需要这一项</label>
                  <EditableCell
                    value={selected.optional ? "optional" : "required"}
                    label="是否可选"
                    type="select"
                    options={[
                      { value: "required", label: "默认包含" },
                      { value: "optional", label: "可选，新建项目时选择" },
                    ]}
                    onSave={(from, to) =>
                      save(
                        selected,
                        "optional",
                        from === "optional",
                        to === "optional",
                      )
                    }
                  />
                </div>
                {selected.kind === "work" && (
                  <div className="template-form-field">
                    <label>执行范围</label>
                    <EditableCell
                      value={selected.per_vehicle ? "vehicle" : "project"}
                      label="执行范围"
                      type="select"
                      options={[
                        { value: "project", label: "项目做一次" },
                        {
                          value: "vehicle",
                          label: "每台车各做一次（车辆环节）",
                        },
                      ]}
                      onSave={(from, to) =>
                        save(
                          selected,
                          "per_vehicle",
                          from === "vehicle",
                          to === "vehicle",
                        )
                      }
                    />
                  </div>
                )}
                {selected.kind === "step" && (
                  <p className="template-detail-note">
                    这个车辆环节由每台车分别记录进度。
                  </p>
                )}
                {selected.kind === "item" && (
                  <div className="template-detail-pair">
                    {field(selected, "quantity", "数量", "number")}
                    {field(selected, "unit", "单位")}
                    {field(selected, "spec", "规格 / 型号")}
                  </div>
                )}
                {(selected.kind === "work" || selected.kind === "step") && (
                  <TemplateArrayEditor
                    kind="checks"
                    value={selected.checks || EMPTY_CHECKS}
                    onSave={(from, to) => save(selected, "checks", from, to)}
                    onDirtyChange={(dirty) =>
                      setDirtySections((old) => ({ ...old, checks: dirty }))
                    }
                  />
                )}
                <TemplateArrayEditor
                  kind="files"
                  value={selected.files || EMPTY_FILES}
                  onSave={(from, to) => save(selected, "files", from, to)}
                  onDirtyChange={(dirty) =>
                    setDirtySections((old) => ({ ...old, files: dirty }))
                  }
                />
              </>
            )}
            <div className="template-detail-delete">
              <Button
                danger
                icon={<DeleteOutlined />}
                onClick={() => deleteRow(selected)}
              >
                删除事项
              </Button>
            </div>
          </div>
        ) : (
          <Alert
            type="info"
            message="这个事项已被删除。关闭后可以继续查看其他内容。"
          />
        )}
      </Drawer>
      <Modal
        title={adding?.parent ? "新增子事项" : "新增事项"}
        open={Boolean(adding)}
        onCancel={() => !addingBusy && setAdding(undefined)}
        onOk={() => void add()}
        confirmLoading={addingBusy}
        okText="添加"
        cancelText="取消"
        destroyOnHidden
      >
        {adding && (
          <div className="template-add-form">
            <label className="template-form-field">
              <span>事项类型</span>
              <Select
                aria-label="新增事项类型"
                value={adding.kind}
                options={["work", "step", "document", "item", "chapter"].map(
                  (value) => ({
                    value,
                    label: KIND_LABELS[value],
                  }),
                )}
                onChange={(kind) => setAdding({ ...adding, kind })}
              />
            </label>
            <label className="template-form-field">
              <span>名称</span>
              <Input
                autoFocus
                aria-label="新增名称"
                value={adding.name}
                maxLength={300}
                placeholder={
                  adding.kind === "chapter"
                    ? "例如：实施准备"
                    : "填写要做的事或资料名称"
                }
                onChange={(e) => setAdding({ ...adding, name: e.target.value })}
                onPressEnter={() => void add()}
              />
            </label>
            <label className="template-form-field">
              <span>上级事项</span>
              <Select
                aria-label="新增上级事项"
                value={adding.parent || "__root__"}
                options={[
                  { value: "__root__", label: "顶层" },
                  ...rows.map((parent) => ({
                    value: parent.id,
                    label: `${parent.number || ""} ${parent.name}`,
                  })),
                ]}
                onChange={(parent) =>
                  setAdding({
                    ...adding,
                    parent: parent === "__root__" ? null : parent,
                  })
                }
              />
            </label>
            {addingError && <Alert type="error" message={addingError} />}
          </div>
        )}
      </Modal>
    </>
  );
}
