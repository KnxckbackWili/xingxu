import { useEffect, useRef, useState } from "react";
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
  FileTextOutlined,
  FolderOutlined,
  MoreOutlined,
  PlusOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
} from "@ant-design/icons";
import { api, download, patch, post, put, remove } from "../api/client";
import { uuid, type Row } from "../api/types";
import { EditableCell } from "../components/EditableGrid";
import { EmptyState, Loading } from "../components/Shared";
import { TemplateItemEditor } from "../components/TemplateItemEditor";
import { useVisiblePolling } from "../sync/useVisiblePolling";
import "../styles/template-editor.css";

const LABELS: Record<string, string> = {
  work: "事项",
  step: "每台车执行",
  document: "资料清单",
  item: "物品",
  chapter: "分组",
};
const isVehicle = (row?: Row) =>
  row?.kind === "step" || (row?.kind === "work" && row?.per_vehicle);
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
  kind: string;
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
      title: "这件事项还有未保存的修改",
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
  const [adding, setAdding] = useState<Adding>();
  const [addingBusy, setAddingBusy] = useState(false);
  const [addingError, setAddingError] = useState("");
  const [moving, setMoving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const lastSelected = useRef<Row>();
  const rows: Row[] = data?.rows || [];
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
    if (!data || selectedId) return;
    const first =
      rows.find((row) => row.kind === "work" || row.kind === "step") || rows[0];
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
      title: "这件事项还有未保存的修改",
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
  const beginAdd = (kind = "work", parent: string | null = null) =>
    guard(() => {
      setAdding({
        id: uuid(),
        kind,
        parent,
        name: "",
        perVehicle: Boolean(isVehicle(rows.find((row) => row.id === parent))),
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
        ...(adding.kind === "item" ? { quantity: 1, unit: "件" } : {}),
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
        title: `删除事项「${row.name}」？`,
        content: descendants.size
          ? `下面的 ${descendants.size} 个子事项也会一起删除。已创建的项目不受影响。`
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
    const siblings = childrenOf(rows, row.parent_id || null),
      index = siblings.findIndex((r) => r.id === row.id);
    return (
      <Dropdown
        trigger={["click"]}
        menu={{
          items: [
            { key: "sibling", label: "新增同级事项", icon: <PlusOutlined /> },
            { key: "child", label: "新增子事项", icon: <PlusOutlined /> },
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
              key: "document",
              label: "添加资料清单",
              icon: <FileTextOutlined />,
            },
            { key: "item", label: "添加物品", icon: <PlusOutlined /> },
            { key: "chapter", label: "添加分组", icon: <FolderOutlined /> },
            { type: "divider" },
            {
              key: "delete",
              label: "删除",
              danger: true,
              icon: <DeleteOutlined />,
            },
          ],
          onClick: ({ key }) => {
            if (key === "sibling") beginAdd("work", row.parent_id || null);
            if (key === "child") beginAdd("work", row.id);
            if (["document", "item", "chapter"].includes(key))
              beginAdd(key, row.id);
            if (key === "up" || key === "down")
              guard(() => void move(row, key === "up" ? -1 : 1));
            if (key === "delete") deleteRow(row);
            if (key === "outdent")
              guard(() => {
                const parent = rows.find(
                  (candidate) => candidate.id === row.parent_id,
                );
                void patch(`/templates/${id}/rows/${row.id}`, {
                  parent_id: {
                    from: row.parent_id,
                    to: parent?.parent_id || null,
                  },
                })
                  .then(load)
                  .catch((e) => message.error(e.message));
              });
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
    ].some((value) =>
      String(value || "")
        .toLowerCase()
        .includes(term),
    );
  const shown = (row: Row) =>
    matches(row) ||
    [...descendantIds(rows, row.id)].some((child) =>
      matches(rows.find((r) => r.id === child)!),
    );
  const renderRows = (
    parent: string | null,
    depth = 0,
    ancestorMatch = false,
  ): React.ReactNode =>
    childrenOf(rows, parent).map((row) => {
      if (!ancestorMatch && !shown(row)) return null;
      const children = childrenOf(rows, row.id),
        closed = collapsed.has(row.id) && !term;
      return (
        <li
          key={row.id}
          className="template-outline-node"
          data-deep={depth >= 2}
        >
          <div
            className={`template-outline-row ${selectedId === row.id ? "is-selected" : ""}`}
          >
            {children.length ? (
              <button
                className="template-collapse"
                type="button"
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
              <span className="template-leaf-spacer" />
            )}
            <button
              className="template-outline-select"
              type="button"
              aria-label={`选择事项 ${row.number || ""} ${row.name}`}
              aria-current={selectedId === row.id ? "true" : undefined}
              onClick={() => choose(row.id)}
              title={row.name}
            >
              <span className="template-outline-line">
                <span className="template-number">{row.number}</span>
                <span className="template-outline-name">{row.name}</span>
              </span>
              {row.kind !== "work" || isVehicle(row) ? (
                <span className="template-outline-kind">
                  {isVehicle(row) ? (
                    <>
                      <CarOutlined /> 每台车执行
                    </>
                  ) : (
                    LABELS[row.kind]
                  )}
                </span>
              ) : null}
            </button>
            <Button
              type="text"
              className="template-outline-add"
              aria-label={`给${row.name}添加子事项`}
              icon={<PlusOutlined />}
              onClick={() => beginAdd("work", row.id)}
            />
            {actions(row)}
          </div>
          {!closed && children.length > 0 && (
            <ul className="template-outline-children">
              {renderRows(row.id, depth + 1, ancestorMatch || matches(row))}
            </ul>
          )}
        </li>
      );
    });

  if (!data) return <Loading error={error} />;
  return (
    <div className="template-workbench">
      <header className="template-workbench-header">
        <div>
          <Link className="back-link" to="/templates">
            <ArrowLeftOutlined /> 模板
          </Link>
          <h1>{template.name}</h1>
          <p>先选一件事，再把执行要求和资料一起安排好。</p>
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
        className={`surface template-workspace ${mobileEdit ? "is-mobile-edit" : ""}`}
      >
        <aside className="template-outline" aria-label="事项大纲">
          <div className="template-outline-heading">
            <strong>事项大纲</strong>
            <span>{rows.length} 项</span>
          </div>
          <Input
            aria-label="查找模板内容"
            prefix={<SearchOutlined />}
            allowClear
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="查找事项、要求或资料"
          />
          <div className="template-outline-toolbar">
            <Button
              aria-label="新增事项"
              icon={<PlusOutlined />}
              onClick={() => beginAdd()}
            >
              新增事项
            </Button>
            <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  {
                    key: "document",
                    label: "新增资料清单",
                    icon: <FileTextOutlined />,
                  },
                  { key: "item", label: "新增物品", icon: <PlusOutlined /> },
                  {
                    key: "chapter",
                    label: "新增分组",
                    icon: <FolderOutlined />,
                  },
                ],
                onClick: ({ key }) => beginAdd(key),
              }}
            >
              <Button aria-label="新增其他内容" icon={<DownOutlined />} />
            </Dropdown>
          </div>
          <nav aria-label="模板事项">
            {rows.length ? (
              <ul className="template-outline-list">{renderRows(null)}</ul>
            ) : (
              <p className="template-outline-empty">
                写下第一件要做的事，需要时继续拆分。
              </p>
            )}
            {term && !rows.some(matches) && (
              <p className="template-outline-empty">没有找到匹配内容</p>
            )}
          </nav>
          <p className="template-outline-hint">编号随层级和顺序自动生成</p>
        </aside>
        <main className="template-editor-pane" aria-label="事项内容">
          <Button
            className="template-back-outline"
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={() => setMobileEdit(false)}
          >
            返回事项大纲{dirty ? " · 未保存" : ""}
          </Button>
          {selected ? (
            <>
              {!rows.some((row) => row.id === selected.id) && (
                <Alert
                  type="warning"
                  message="这件事项已被删除，当前草稿仍保留。可以选择其他事项继续。"
                />
              )}
              <TemplateItemEditor
                key={`${selected.id}-${editorVersion}`}
                row={selected}
                rows={rows}
                onSave={async (changes) => {
                  await patch(`/templates/${id}/rows/${selected.id}`, changes);
                  await load();
                }}
                onDirtyChange={markDirty}
                onBusyChange={markBusy}
                onAddChild={() => beginAdd("work", selected.id)}
                onDelete={() => deleteRow(selected)}
                onSelectItem={choose}
              />
            </>
          ) : (
            <EmptyState
              title="从一件具体的事开始"
              description="在左侧新增事项，然后填写执行方式、检查要求和要交的资料。"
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
        title={
          adding?.kind === "work"
            ? adding.parent
              ? "新增子事项"
              : "新增事项"
            : `新增${LABELS[adding?.kind || "work"]}`
        }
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
                ? `添加到 ${rows.find((row) => row.id === adding.parent)?.number || ""} ${rows.find((row) => row.id === adding.parent)?.name || ""} 下`
                : "添加为顶层内容"}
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
                  adding.kind === "work"
                    ? "例如：激光标定"
                    : `填写${LABELS[adding.kind]}名称`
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
            {adding.kind === "document" && (
              <p className="muted">
                在这份清单里集中管理要交的资料，可分别设置项目一份或每车一份。
              </p>
            )}
            {adding.kind === "chapter" && (
              <p className="muted">分组用于整理内容，不产生要完成的工作。</p>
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
