import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useBlocker, useParams, useSearchParams } from "react-router-dom";
import { Alert, Button, Dropdown, Input, Modal, Radio, message } from "antd";
import {
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowUpOutlined,
  CarOutlined,
  DeleteOutlined,
  DownOutlined,
  DownloadOutlined,
  MoreOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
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
import { EmptyState, Loading } from "../components/Shared";
import { TemplateItemEditor } from "../components/TemplateItemEditor";
import { useVisiblePolling } from "../sync/useVisiblePolling";
import "../styles/template-editor.css";

const isVehicle = (row?: Row) =>
  row?.kind === "step" || (row?.kind === "work" && row?.per_vehicle);
function transactionSummary(row: Row): string {
  return [
    row.reference_docs?.length ? `参考 ${row.reference_docs.length}` : "",
    row.files?.length ? `提交 ${row.files.length}` : "",
    row.purchases?.length ? `采购 ${row.purchases.length}` : "",
    row.checks?.length ? `检查 ${row.checks.length}` : "",
  ].filter(Boolean).join(" · ") || "待配置";
}
function childrenOf(rows: Row[], parent: string | null): Row[] {
  return rows
    .filter((row) => (row.parent_id || null) === parent)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
}
function descendantIds(rows: Row[], root: string): Set<string> {
  const found = new Set<string>();
  const visit = (parent: string) =>
    childrenOf(rows, parent).forEach((row) => {
      if (!found.has(row.id)) {
        found.add(row.id);
        visit(row.id);
      }
    });
  visit(root);
  return found;
}

type Adding = {
  id: string;
  kind: "chapter" | "work";
  parent: string | null;
  name: string;
  perVehicle: boolean;
};
export function TemplateEditor() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<any>();
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | undefined>(
    params.get("item") || undefined,
  );
  const [editorVersion, setEditorVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const markDirty = (value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
  };
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const markBusy = (value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  };
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      (dirtyRef.current || busyRef.current) &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (busyRef.current) {
      message.info("正在保存，请稍候。");
      blocker.reset();
      return;
    }
    const modal = Modal.confirm({
      title: "当前内容还有未保存的修改",
      content: "保存后再继续，或放弃这次修改。",
      okText: "放弃并继续",
      cancelText: "继续编辑",
      onOk: () => {
        markDirty(false);
        blocker.proceed();
      },
      onCancel: () => blocker.reset(),
    });
    return () => modal.destroy();
  }, [blocker]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState("");
  const [mobileEdit, setMobileEdit] = useState(Boolean(params.get("item")));
  const workspace = useRef<HTMLElement>(null);
  const lastView = useRef({mobileEdit, selectedId});
  useLayoutEffect(() => {
    const previous = lastView.current;
    lastView.current = {mobileEdit, selectedId};
    if (!window.matchMedia("(max-width: 900px)").matches) {
      const pane = workspace.current?.querySelector<HTMLElement>(".template-editor-pane");
      if (pane && previous.selectedId !== selectedId) pane.scrollTop = 0;
      return;
    }
    if (previous.mobileEdit === mobileEdit && (!mobileEdit || previous.selectedId === selectedId)) return;
    const target = mobileEdit ? workspace.current?.querySelector<HTMLButtonElement>(".template-back-outline")
      : workspace.current?.querySelector<HTMLElement>('.template-outline-select[aria-current="true"]');
    const focus = target ?? workspace.current?.querySelector<HTMLInputElement>(".template-outline input");
    if (!focus) return;
    focus.focus({preventScroll: true});
    focus.scrollIntoView({block: mobileEdit ? "start" : "center"});
  }, [mobileEdit, selectedId]);
  const [adding, setAdding] = useState<Adding>();
  const [addingBusy, setAddingBusy] = useState(false);
  const [addingError, setAddingError] = useState("");
  const [moving, setMoving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const lastSelected = useRef<Row>();
  const rows: Row[] = data?.rows || [];
  const categories = childrenOf(rows, null).filter(
    (row) => row.kind === "chapter",
  );
  const transactions = rows.filter(
    (row) =>
      (row.kind === "work" || row.kind === "step") &&
      categories.some((category) => category.id === row.parent_id),
  );
  const inCategory = (categoryId: string) =>
    childrenOf(transactions, categoryId);
  const template = data?.template || data;
  const selected =
    rows.find((row) => row.id === selectedId) ||
    (lastSelected.current?.id === selectedId
      ? lastSelected.current
      : undefined);
  if (selected) lastSelected.current = selected;
  const load = () =>
    api(`/templates/${id}`)
      .then((value) => {
        setData(value);
        setError("");
        return value;
      })
      .catch((e) => setError(e.message));
  useVisiblePolling(load, id);
  useEffect(() => {
    if (!data) return;
    if (
      selectedId &&
      (rows.some((row) => row.id === selectedId) ||
        lastSelected.current?.id === selectedId)
    )
      return;
    const first = transactions[0] || categories[0];
    if (first) setSelectedId(first.id);
  }, [data, selectedId]);

  const guard = (action: () => void) => {
    if (busy) {
      message.info("正在保存，请稍候。");
      return;
    }
    if (!dirty) {
      action();
      return;
    }
    Modal.confirm({
      title: "当前内容还有未保存的修改",
      content: "保存后再继续，或放弃这次修改。",
      okText: "放弃并继续",
      cancelText: "继续编辑",
      onOk: () => {
        markDirty(false);
        setEditorVersion((v) => v + 1);
        action();
      },
    });
  };
  useEffect(() => {
    if (!dirty && !busy) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, busy]);
  const choose = (next: string) => {
    if (next === selectedId) {
      setMobileEdit(true);
      return;
    }
    guard(() => {
      setSelectedId(next);
      markDirty(false);
      setMobileEdit(true);
      const nextParams = new URLSearchParams(params);
      nextParams.set("item", next);
      setParams(nextParams, { replace: true });
    });
  };
  const beginAdd = (kind: "chapter" | "work", parent: string | null = null) =>
    guard(() => {
      if (
        kind === "work" &&
        !categories.some((category) => category.id === parent)
      )
        return;
      setAdding({
        id: uuid(),
        kind,
        parent: kind === "chapter" ? null : parent,
        name: "",
        perVehicle: false,
      });
      setAddingError("");
    });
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
        kind: adding.kind,
        name: adding.name.trim(),
        parent_id: adding.parent,
        ...(adding.kind === "work" ? { per_vehicle: adding.perVehicle } : {}),
      });
      await load();
      setCollapsed((old) => {
        const next = new Set(old);
        if (adding.parent) next.delete(adding.parent);
        return next;
      });
      setSelectedId(adding.id);
      setMobileEdit(true);
      markDirty(false);
      const nextParams = new URLSearchParams(params);
      nextParams.set("item", adding.id);
      setParams(nextParams, { replace: true });
      setAdding(undefined);
    } catch (e) {
      setAddingError((e as Error).message);
    } finally {
      setAddingBusy(false);
    }
  };
  const move = async (row: Row, offset: number) => {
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
  const deleteRow = (row: Row) =>
    guard(() => {
      const descendants = descendantIds(rows, row.id);
      Modal.confirm({
        title: `删除${row.kind === "chapter" ? "分类" : "事务"}「${row.name}」？`,
        content: descendants.size
          ? `分类中的 ${descendants.size} 个事务也会一起删除。已创建的项目不受影响。`
          : "已创建的项目不受影响。删除后可以撤销。",
        okText: "删除",
        cancelText: "取消",
        okButtonProps: { danger: true },
        onOk: async () => {
          await remove(`/templates/${id}/rows/${row.id}`);
          await load();
          if (selectedId === row.id || descendants.has(selectedId || "")) {
            lastSelected.current = undefined;
            setSelectedId(undefined);
            markDirty(false);
            setMobileEdit(false);
            const nextParams = new URLSearchParams(params);
            nextParams.delete("item");
            setParams(nextParams, { replace: true });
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
    });
  const actions = (row: Row) => {
    const siblings =
        row.kind === "chapter" ? categories : inCategory(row.parent_id),
      index = siblings.findIndex((candidate) => candidate.id === row.id);
    return (
      <Dropdown
        trigger={["click"]}
        menu={{
          items: [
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
            { type: "divider" },
            {
              key: "delete",
              label: "删除",
              danger: true,
              icon: <DeleteOutlined />,
            },
          ],
          onClick: ({ key }) => {
            if (key === "up" || key === "down")
              guard(() => void move(row, key === "up" ? -1 : 1));
            if (key === "delete") deleteRow(row);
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
  const term = keyword.trim().toLowerCase();
  const allCollapsed = categories.length > 0 && categories.every(c => collapsed.has(c.id));
  const matches = (row: Row) =>
    !term ||
    [
      row.name,
      row.note,
      row.number,
      ...(row.checks || []).flatMap((check: Row) => [
        check.name,
        check.description,
      ]),
      ...(row.files || []).flatMap((file: Row) => [file.name, file.code]),
      ...(row.reference_docs || []).flatMap((file: Row) => [
        file.name,
        file.note,
      ]),
      ...(row.purchases || []).flatMap((item: Row) => [item.name, item.spec]),
    ].some((value) =>
      String(value || "")
        .toLowerCase()
        .includes(term),
    );
  const renderCategories = () =>
    categories.map((category) => {
      const children = inCategory(category.id);
      if (!matches(category) && !children.some(matches)) return null;
      const closed = collapsed.has(category.id) && !term;
      return (
        <li key={category.id} className="template-outline-node">
          <div
            className={`template-outline-row is-category ${selectedId === category.id ? "is-selected" : ""}`}
          >
            <button
              className="template-collapse"
              type="button"
              aria-label={`${closed ? "展开" : "收起"}分类 ${category.name}`}
              aria-expanded={!closed}
              disabled={Boolean(term)}
              onClick={() =>
                setCollapsed((old) => {
                  const next = new Set(old);
                  next.has(category.id)
                    ? next.delete(category.id)
                    : next.add(category.id);
                  return next;
                })
              }
            >
              {closed ? <RightOutlined /> : <DownOutlined />}
            </button>
            <button
              className="template-outline-select"
              type="button"
              aria-label={`选择分类 ${category.number || ""} ${category.name}`}
              aria-current={selectedId === category.id ? "true" : undefined}
              onClick={() => choose(category.id)}
              title={category.name}
            >
              <span className="template-outline-line">
                <span className="template-number">{category.number}</span>
                <span className="template-outline-name">{category.name}</span>
              </span>
              <span className="template-outline-kind">
                {children.length} 个事务
              </span>
            </button>
            <Button
              type="text"
              className="template-outline-add"
              aria-label={`在${category.name}中新增事务`}
              icon={<PlusOutlined />}
              onClick={() => beginAdd("work", category.id)}
            />
            {actions(category)}
          </div>
          {!closed && (
            <ul className="template-outline-children">
              {children
                .filter((row) => matches(category) || matches(row))
                .map((row) => (
                  <li key={row.id}>
                    <div
                      className={`template-outline-row is-transaction ${selectedId === row.id ? "is-selected" : ""}`}
                    >
                      <span className="template-leaf-spacer" />
                      <button
                        className="template-outline-select"
                        type="button"
                        aria-label={`选择事务 ${row.number || ""} ${row.name}`}
                        aria-current={
                          selectedId === row.id ? "true" : undefined
                        }
                        onClick={() => choose(row.id)}
                        title={row.name}
                      >
                        <span className="template-outline-line">
                          <span className="template-number">{row.number}</span>
                          <span className="template-outline-name">
                            {row.name}
                          </span>
                        </span>
                        <span className="template-outline-meta">
                          <span className="template-outline-summary">{transactionSummary(row)}</span>
                          {isVehicle(row) && <span className="template-outline-badge"><CarOutlined /> 每车</span>}
                          {row.optional && <span className="template-outline-badge">可选</span>}
                        </span>
                      </button>
                      {actions(row)}
                    </div>
                  </li>
                ))}
              {!children.length && (
                <li className="template-category-empty">
                  <button
                    type="button"
                    onClick={() => beginAdd("work", category.id)}
                  >
                    + 添加第一个事务
                  </button>
                </li>
              )}
            </ul>
          )}
        </li>
      );
    });

  if (!data) return <Loading error={error} />;
  return (
    <div className="template-workbench">
      <header className="template-workbench-header">
        <div className="template-title-group">
          <Link className="back-link" to="/templates">
            <ArrowLeftOutlined /> 模板
          </Link>
          <h1>{template.name}</h1>
        </div>
        <div className="template-header-actions">
          <Button
            icon={<SettingOutlined />}
            onClick={() => guard(() => setSettingsOpen(true))}
          >
            模板设置
          </Button>
          <Button
            icon={<DownloadOutlined />}
            onClick={() => download(`/templates/${id}/export.xlsx`)}
          >
            导出 Excel
          </Button>
        </div>
      </header>
      {error && <Alert type="error" showIcon message={error} />}
      <section
        ref={workspace}
        className={`surface template-workspace ${mobileEdit ? "is-mobile-edit" : ""}`}
      >
        <aside className="template-outline" aria-label="分类与事务">
          <div className="template-outline-heading">
            <strong>分类与事务</strong>
            <span>
              {categories.length} 类 · {transactions.length} 个事务
            </span>
          </div>
          <Input
            aria-label="查找模板内容"
            prefix={<SearchOutlined />}
            allowClear
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="查找分类、事务或资料"
          />
          <div className="template-outline-toolbar">
            <Button
              aria-label="新增分类"
              type={categories.length ? "default" : "primary"}
              icon={<PlusOutlined />}
              onClick={() => beginAdd("chapter")}
            >
              新增分类
            </Button>
            {categories.length > 1 && !term && <Button onClick={() =>
              setCollapsed(allCollapsed ? new Set() : new Set(categories.map(c => c.id)))}>
              {allCollapsed ? "展开全部" : "收起全部"}
            </Button>}
          </div>
          <nav aria-label="模板分类与事务">
            {categories.length ? (
              <ul className="template-outline-list">{renderCategories()}</ul>
            ) : (
              <p className="template-outline-empty">
                先建立分类，再在分类中添加事务。
              </p>
            )}
            {term &&
              !categories.some(
                (category) =>
                  matches(category) || inCategory(category.id).some(matches),
              ) && <p className="template-outline-empty">没有找到匹配内容</p>}
          </nav>
        </aside>
        <main className="template-editor-pane" aria-label="分类或事务内容">
          <Button
            className="template-back-outline"
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={() => setMobileEdit(false)}
          >
            返回分类与事务{dirty ? " · 未保存" : ""}
          </Button>
          {selected ? (
            <>
              {!rows.some((row) => row.id === selected.id) && (
                <Alert
                  type="warning"
                  message="这条内容已被删除，当前草稿仍保留。可以选择其他分类或事务继续。"
                />
              )}
              {selected.kind === "chapter" ? (
                <CategoryEditor
                  key={`${selected.id}-${editorVersion}`}
                  row={selected}
                  transactions={inCategory(selected.id)}
                  onSave={async (changes) => {
                    await patch(
                      `/templates/${id}/rows/${selected.id}`,
                      changes,
                    );
                    await load();
                  }}
                  onDirtyChange={markDirty}
                  onBusyChange={markBusy}
                  onAdd={() => beginAdd("work", selected.id)}
                  onChoose={choose}
                  onDelete={() => deleteRow(selected)}
                />
              ) : (
                <TemplateItemEditor
                  key={`${selected.id}-${editorVersion}`}
                  row={selected}
                  rows={rows}
                  onSave={async (changes) => {
                    await patch(
                      `/templates/${id}/rows/${selected.id}`,
                      changes,
                    );
                    await load();
                  }}
                  onDirtyChange={markDirty}
                  onBusyChange={markBusy}
                  onAddChild={() => {}}
                  onDelete={() => deleteRow(selected)}
                  onSelectItem={choose}
                />
              )}
            </>
          ) : (
            <EmptyState
              title="先建立一个分类"
              description="例如实施准备、调试或交付，再把要做的事务放进对应分类。"
            />
          )}
        </main>
      </section>
      <Modal
        title="模板设置"
        open={settingsOpen}
        onCancel={() => setSettingsOpen(false)}
        footer={<Button onClick={() => setSettingsOpen(false)}>完成</Button>}
        destroyOnHidden
      >
        <p className="muted">
          模板名称和说明修改后自动保存，不影响已创建的项目。
        </p>
        <div className="template-settings-field">
          <label>模板名称</label>
          <EditableCell
            value={template.name}
            label="模板名称"
            onSave={async (from, to) => {
              await patch(`/templates/${id}`, { name: { from, to } });
              await load();
            }}
          />
        </div>
        <div className="template-settings-field">
          <label>模板说明</label>
          <EditableCell
            value={template.note}
            label="模板说明"
            onSave={async (from, to) => {
              await patch(`/templates/${id}`, { note: { from, to } });
              await load();
            }}
          />
        </div>
      </Modal>
      <Modal
        title={adding?.kind === "chapter" ? "新增分类" : "新增事务"}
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
            <p className="muted">
              {adding.parent
                ? `所属分类：${rows.find((row) => row.id === adding.parent)?.number || ""} ${rows.find((row) => row.id === adding.parent)?.name || ""}`
                : "建立分类后，可以继续添加事务"}
            </p>
            <label className="template-settings-field">
              <span>名称</span>
              <Input
                autoFocus
                aria-label="新增名称"
                value={adding.name}
                maxLength={
                  adding.kind === "work" && adding.perVehicle ? 200 : 300
                }
                placeholder={
                  adding.kind === "work" ? "例如：激光标定" : "例如：调试与验收"
                }
                onChange={(e) => setAdding({ ...adding, name: e.target.value })}
                onPressEnter={() => void add()}
              />
            </label>
            {adding.kind === "work" && (
              <div className="template-settings-field">
                <label id="template-new-scope">执行方式</label>
                <Radio.Group
                  aria-labelledby="template-new-scope"
                  value={adding.perVehicle}
                  onChange={(e) =>
                    setAdding({ ...adding, perVehicle: e.target.value })
                  }
                  options={[
                    { value: false, label: "项目做一次" },
                    { value: true, label: "每台车各做一次" },
                  ]}
                />
              </div>
            )}
            {addingError && (
              <Alert type="error" showIcon message={addingError} />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

function CategoryEditor({
  row,
  transactions,
  onSave,
  onDirtyChange,
  onBusyChange,
  onAdd,
  onChoose,
  onDelete,
}: {
  row: Row;
  transactions: Row[];
  onSave: (changes: Record<string, { from: any; to: any }>) => Promise<void>;
  onDirtyChange: (value: boolean) => void;
  onBusyChange: (value: boolean) => void;
  onAdd: () => void;
  onChoose: (id: string) => void;
  onDelete: () => void;
}) {
  const original = useRef({ name: row.name || "", note: row.note || "" });
  const [draft, setDraft] = useState(original.current);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<{
    field: "name" | "note";
    current: string;
  }>();
  const callbacks = useRef({ onDirtyChange, onBusyChange });
  callbacks.current = { onDirtyChange, onBusyChange };
  const markDirty = (value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
    callbacks.current.onDirtyChange(value);
  };
  useEffect(() => {
    if (dirtyRef.current || busyRef.current) return;
    original.current = { name: row.name || "", note: row.note || "" };
    setDraft(original.current);
  }, [row]);
  const change = (key: "name" | "note", value: string) => {
    const next = { ...draft, [key]: value };
    setDraft(next);
    markDirty(
      next.name !== original.current.name ||
        next.note !== original.current.note,
    );
    setError("");
  };
  const save = async (from = original.current) => {
    if (busyRef.current) return;
    if (!navigator.onLine) {
      setError("没有网络，修改已保留，联网后可以重试。");
      return;
    }
    const next = { name: draft.name.trim(), note: draft.note.trim() };
    if (!next.name) {
      setError("请填写分类名称。");
      return;
    }
    const changes: Record<string, { from: string; to: string }> = {};
    for (const field of ["name", "note"] as const)
      if (from[field] !== next[field])
        changes[field] = { from: from[field], to: next[field] };
    if (!Object.keys(changes).length) {
      original.current = next;
      setDraft(next);
      markDirty(false);
      return;
    }
    original.current = from;
    busyRef.current = true;
    setBusy(true);
    callbacks.current.onBusyChange(true);
    setError("");
    try {
      await onSave(changes);
      original.current = next;
      setDraft(next);
      markDirty(false);
      setConflict(undefined);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        ["name", "note"].includes(err.detail.field)
      )
        setConflict({
          field: err.detail.field,
          current: err.detail.current || "",
        });
      else setError((err as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      callbacks.current.onBusyChange(false);
    }
  };
  return (
    <section className="template-category-editor" aria-label="分类设置">
      <div className="template-category-savebar">
        <span className="muted" role="status">
          {busy ? "正在保存…" : dirty ? "有未保存的修改" : "已保存"}
        </span>
        <Button
          type="primary"
          aria-label="保存分类"
          disabled={!dirty || busy}
          loading={busy}
          onClick={() => void save()}
        >
          保存修改
        </Button>
      </div>
      <div className="template-category-body">
        <span className="template-category-label">{row.number} 分类</span>
        <label className="template-settings-field">
          <span>分类名称</span>
          <Input
            aria-label="分类名称"
            value={draft.name}
            maxLength={300}
            disabled={busy}
            onChange={(event) => change("name", event.target.value)}
          />
        </label>
        <label className="template-settings-field">
          <span>分类说明</span>
          <Input.TextArea
            aria-label="分类说明"
            value={draft.note}
            autoSize={{ minRows: 2, maxRows: 6 }}
            maxLength={10000}
            disabled={busy}
            onChange={(event) => change("note", event.target.value)}
          />
        </label>
        {error && <Alert type="error" showIcon message={error} />}
        {conflict && (
          <Alert
            type="warning"
            showIcon
            message="这项分类信息已被同事修改"
            description={
              <>
                <p>
                  最新{conflict.field === "name" ? "名称" : "说明"}：
                  {conflict.current || "未填写"}
                </p>
                <div className="template-header-actions">
                  <Button
                    onClick={() =>
                      void save({
                        ...original.current,
                        [conflict.field]: conflict.current,
                      })
                    }
                  >
                    保留我的修改
                  </Button>
                  <Button
                    onClick={() => {
                      const latest = {
                        ...original.current,
                        [conflict.field]: conflict.current,
                      };
                      original.current = latest;
                      const next = {
                        ...draft,
                        [conflict.field]: conflict.current,
                      };
                      setDraft(next);
                      setConflict(undefined);
                      markDirty(
                        next.name !== latest.name || next.note !== latest.note,
                      );
                    }}
                  >
                    采用最新值
                  </Button>
                </div>
              </>
            }
          />
        )}
        <section
          className="template-category-transactions"
          aria-label="分类中的事务"
        >
          <div className="template-category-transactions-heading">
            <h2>
              事务 <span>{transactions.length}</span>
            </h2>
            <Button icon={<PlusOutlined />} onClick={onAdd}>
              新增事务
            </Button>
          </div>
          {transactions.length ? (
            <ul>
              {transactions.map((transaction) => (
                <li key={transaction.id}>
                  <button
                    type="button"
                    onClick={() => onChoose(transaction.id)}
                  >
                    <span className="template-number">
                      {transaction.number}
                    </span>
                    <span className="template-category-transaction-info">
                      <strong>{transaction.name}</strong>
                      <span>{transactionSummary(transaction)}</span>
                    </span>
                    <small>
                      {isVehicle(transaction) ? "每台车执行" : "项目执行"}
                    </small>
                    <RightOutlined />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="template-category-blank">
              <p>分类已建好，接下来添加第一个事务。</p>
              <span>事务中配置参考资料、提交要求、采购与检查。</span>
            </div>
          )}
        </section>
        <Button danger type="text" icon={<DeleteOutlined />} onClick={onDelete}>
          删除分类
        </Button>
      </div>
    </section>
  );
}
