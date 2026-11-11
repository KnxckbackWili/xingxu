import { useState } from "react";
import { useVisiblePolling } from "../sync/useVisiblePolling";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Input, Modal, Tag, message } from "antd";
import {
  PlusOutlined,
  CopyOutlined,
  DownloadOutlined,
  DeleteOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  AppstoreOutlined,
} from "@ant-design/icons";
import { api, download, patch, post, put, remove } from "../api/client";
import { list, uuid, type Row } from "../api/types";
import EditableGrid, {
  EditableCell,
  type Column,
} from "../components/EditableGrid";
import {
  CheckButton,
  EmptyState,
  ImportExcel,
  Loading,
  PageTitle,
} from "../components/Shared";
export function Templates() {
  const [rows, setRows] = useState<Row[]>([]),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [open, setOpen] = useState(false),
    [name, setName] = useState("");
  const nav = useNavigate();
  const load = () =>
    api("/templates")
      .then((v) => {
        setRows(list(v));
        setLoaded(true);
        setError("");
      })
      .catch((e) => setError(e.message));
  useVisiblePolling(load);
  return (
    <>
      <PageTitle
        eyebrow="标准清单"
        title="模板"
        description="把常用工作留下来，下一个项目直接开始。"
        actions={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setOpen(true)}
          >
            新建模板
          </Button>
        }
      />
      <div className="page-tools">
        <ImportExcel path="/templates/import" onDone={() => void load()} />
        <span className="muted">模板调整不会影响已经创建的项目。</span>
      </div>
      {!loaded ? (
        <Loading error={error} />
      ) : rows.length ? (
        <div className="template-cards">
          {rows.map((t) => (
            <article className="surface template-card" key={t.id}>
              <div className="template-symbol">
                <AppstoreOutlined />
              </div>
              <Link to={`/templates/${t.id}`}>
                <h2>
                  {t.name}
                  <ArrowRightOutlined />
                </h2>
              </Link>
              <p>
                {t.note || "工作、资料、车辆环节和物品，一份模板准备齐全。"}
              </p>
              <div className="template-counts">
                {[
                  ["step", "车辆环节"],
                  ["work", "工作"],
                  ["document", "资料"],
                  ["item", "物品"],
                ].map(([k, l]) => (
                  <span key={k}>
                    {l}{" "}
                    <strong>
                      {t.rows?.filter((r: Row) => r.kind === k).length || 0}
                    </strong>
                  </span>
                ))}
              </div>
              <div className="template-actions">
                <Button
                  icon={<CopyOutlined />}
                  onClick={async () => {
                    try {
                      await post(`/templates/${t.id}/copy`);
                      await load();
                      message.success("模板已复制");
                    } catch (e) {
                      message.error((e as Error).message);
                    }
                  }}
                >
                  复制
                </Button>
                <Button
                  icon={<DownloadOutlined />}
                  onClick={() => download(`/templates/${t.id}/export.xlsx`)}
                >
                  导出
                </Button>
                <Button
                  type="text"
                  danger
                  aria-label="删除模板"
                  icon={<DeleteOutlined />}
                  onClick={() =>
                    Modal.confirm({
                      title: "删除这个模板？",
                      content: "已使用此模板的项目不会受到影响。",
                      okText: "删除",
                      cancelText: "取消",
                      onOk: async () => {
                        await remove(`/templates/${t.id}`);
                        await load();
                      },
                    })
                  }
                />
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          title="创建第一份模板"
          description="记录项目的标准清单，让每次开工更轻松。"
        />
      )}
      <Modal
        title="新建模板"
        open={open}
        onCancel={() => setOpen(false)}
        okText="创建"
        onOk={async () => {
          try {
            if (!name.trim()) return;
            const r = await post("/templates", {
              id: uuid(),
              name: name.trim(),
            });
            setOpen(false);
            setName("");
            nav(`/templates/${r.id || r.template.id}`);
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        <Input
          autoFocus
          placeholder="模板名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Modal>
    </>
  );
}
export function TemplateEditor() {
  const { id = "" } = useParams();
  const [data, setData] = useState<any>(),
    [error, setError] = useState(""),
    [tab, setTab] = useState("work");
  const load = () =>
    api(`/templates/${id}`)
      .then((value) => {
        setData(value);
        setError("");
      })
      .catch((e) => setError(e.message));
  useVisiblePolling(load, id);
  if (!data) return <Loading error={error} />;
  const t = data.template || data;
  const rows = (data.rows || []) as Row[];
  const columns: Column[] =
    tab === "work"
      ? [
          { key: "stage", title: "阶段" },
          { key: "name", title: "工作内容", wide: true },
        ]
      : tab === "item"
        ? [
            { key: "name", title: "物品名称", wide: true },
            { key: "spec", title: "规格" },
            { key: "quantity", title: "数量", type: "number" },
            { key: "unit", title: "单位" },
          ]
        : [
            {
              key: "name",
              title: tab === "step" ? "环节名称" : "资料名称",
              wide: true,
            },
          ];
  return (
    <>
      <Link className="back-link" to="/templates">
        <ArrowLeftOutlined />
        返回模板
      </Link>
      <PageTitle
        eyebrow="模板编辑"
        title={t.name}
        description="格子直接编辑，保存后仅影响以后使用此模板的新项目。"
        actions={
          <Button
            icon={<DownloadOutlined />}
            onClick={() => download(`/templates/${id}/export.xlsx`)}
          >
            导出 Excel
          </Button>
        }
      />
      <section className="surface">
        <div className="template-meta">
          <label>模板名称</label>
          <EditableCell
            value={t.name}
            label="模板名称"
            onSave={async (f, v) => {
              await patch(`/templates/${id}`, { name: { from: f, to: v } });
              await load();
            }}
          />
          <label>说明</label>
          <EditableCell
            value={t.note}
            label="模板说明"
            onSave={async (f, v) => {
              await patch(`/templates/${id}`, { note: { from: f, to: v } });
              await load();
            }}
          />
        </div>
        <nav className="project-tabs">
          {[
            ["work", "工作"],
            ["document", "资料"],
            ["step", "车辆环节"],
            ["item", "物品"],
          ].map(([k, l]) => (
            <button
              className={tab === k ? "active" : ""}
              key={k}
              onClick={() => setTab(k)}
            >
              {l}
              <span>{rows.filter((r) => r.kind === k).length}</span>
            </button>
          ))}
        </nav>
        <EditableGrid
          rows={rows.filter((r) => r.kind === tab)}
          onReorder={async (from, to) => {
            const ids = rows.map((r) => r.id);
            ids.splice(ids.indexOf(to), 0, ids.splice(ids.indexOf(from), 1)[0]);
            try {
              await put(`/templates/${id}/rows/order`, { ids });
              await load();
            } catch (e) {
              message.error((e as Error).message);
            }
          }}
          columns={columns}
          onSave={async (r, k, f, v) => {
            await patch(`/templates/${id}/rows/${r.id}`, {
              [k]: { from: f, to: v },
            });
            await load();
          }}
          onAdd={async (name, newId) => {
            await post(`/templates/${id}/rows`, {
              id: newId,
              kind: tab,
              name,
              ...(tab === "work" ? { stage: "实施工作" } : {}),
              ...(tab === "item" ? { quantity: 1, unit: "件" } : {}),
            });
            await load();
          }}
          onDelete={async (r) => {
            try {
              await remove(`/templates/${id}/rows/${r.id}`);
              await load();
              message.success({
                content: (
                  <span>
                    已删除{" "}
                    <Button
                      type="link"
                      onClick={async () => {
                        await post(`/templates/${id}/rows/${r.id}/restore`);
                        await load();
                        message.destroy();
                      }}
                    >
                      撤销
                    </Button>
                  </span>
                ),
                duration: 8,
              });
            } catch (e) {
              message.error((e as Error).message);
            }
          }}
        />
      </section>
    </>
  );
}
export function VehicleTypes() {
  const [rows, setRows] = useState<Row[]>([]),
    [error, setError] = useState("");
  const load = () =>
    api("/vehicle-types")
      .then((v) => {
        setRows(list(v));
        setError("");
      })
      .catch((e) => setError(e.message));
  useVisiblePolling(load);
  const save = async (r: Row, k: string, f: any, v: any) => {
    await patch(`/vehicle-types/${r.id}`, { [k]: { from: f, to: v } });
    await load();
  };
  return (
    <>
      <PageTitle
        eyebrow="基础资料"
        title="车型库"
        description="统一常用型号，录车时直接选择。项目里也支持手写型号。"
      />
      {error && <Alert type="error" message={error} />}
      <section className="surface">
        <EditableGrid
          rows={rows}
          columns={[
            { key: "name", title: "型号名称", wide: true },
            { key: "note", title: "备注" },
            {
              key: "is_enabled",
              title: "启用",
              render: (r) => (
                <div className="arrival-cell">
                  <CheckButton
                    checked={r.is_enabled}
                    label={`${r.name} 启用`}
                    onChange={(v) => save(r, "is_enabled", r.is_enabled, v)}
                  />
                  <Tag>{r.is_enabled ? "使用中" : "已停用"}</Tag>
                </div>
              ),
            },
          ]}
          onSave={save}
          onAdd={async (name, newId) => {
            await post("/vehicle-types", {
              id: newId,
              name,
              is_enabled: true,
            });
            await load();
          }}
          onDelete={async (r) => {
            try {
              await remove(`/vehicle-types/${r.id}`);
              await load();
              message.success({
                content: (
                  <span>
                    已删除{" "}
                    <Button
                      type="link"
                      onClick={async () => {
                        await post(`/vehicle-types/${r.id}/restore`);
                        await load();
                        message.destroy();
                      }}
                    >
                      撤销
                    </Button>
                  </span>
                ),
                duration: 8,
              });
            } catch (e) {
              message.error((e as Error).message);
            }
          }}
          addPlaceholder="输入型号名称，按回车添加"
        />
      </section>
    </>
  );
}
