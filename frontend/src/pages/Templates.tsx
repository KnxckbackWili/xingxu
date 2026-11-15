import { useState } from "react";
import { useVisiblePolling } from "../sync/useVisiblePolling";
import { Link, useNavigate } from "react-router-dom";
import { Alert, Button, Dropdown, Input, Modal, Tag, message } from "antd";
import {
  PlusOutlined,
  CopyOutlined,
  DownloadOutlined,
  DeleteOutlined,
  ArrowRightOutlined,
  AppstoreOutlined,
  MoreOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { api, download, patch, post, remove } from "../api/client";
import { list, uuid, type Row } from "../api/types";
import EditableGrid from "../components/EditableGrid";
import {
  CheckButton,
  EmptyState,
  ImportExcel,
  Loading,
  PageTitle,
} from "../components/Shared";
import "../styles/overview-library.css";
function templateCounts(rows: Row[] = []) {
  return [
    ["分类", rows.filter((row) => row.kind === "chapter").length],
    [
      "事务",
      rows.filter((row) => row.kind === "work" || row.kind === "step").length,
    ],
    [
      "提交资料",
      rows.reduce(
        (count, row) =>
          count + (row.files?.length || (row.kind === "document" ? 1 : 0)),
        0,
      ),
    ],
    [
      "采购物品",
      rows.reduce(
        (count, row) =>
          count + (row.purchases?.length || 0) + (row.kind === "item" ? 1 : 0),
        0,
      ),
    ],
  ] as const;
}

export function Templates() {
  const [rows, setRows] = useState<Row[]>([]),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [open, setOpen] = useState(false),
    [name, setName] = useState(""),
    [search, setSearch] = useState("");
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
  const filtered = rows.filter((template) =>
    `${template.name} ${template.note || ""}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const copyTemplate = async (template: Row) => {
    try {
      await post(`/templates/${template.id}/copy`);
      await load();
      message.success("模板已复制");
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  const deleteTemplate = (template: Row) =>
    Modal.confirm({
      title: `删除「${template.name}」？`,
      content: "已使用此模板的项目不会受到影响。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          await remove(`/templates/${template.id}`);
          await load();
        } catch (e) {
          message.error((e as Error).message);
          throw e;
        }
      },
    });
  return (
    <div className="template-library">
      <PageTitle
        eyebrow="实施模板"
        title="模板库"
        description="按分类整理事务，为事务配置资料、采购和执行要求。"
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
      <div className="template-library-tools">
        <Input
          className="template-search"
          prefix={<SearchOutlined />}
          aria-label="搜索模板名称或说明"
          placeholder="搜索模板名称或说明"
          allowClear
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="template-import">
          <ImportExcel path="/templates/import" onDone={() => void load()} />
        </div>
      </div>
      <div className="template-library-context">
        <span>{loaded ? (search.trim() ? `找到 ${filtered.length} 份模板` : `共 ${rows.length} 份模板`) : "项目实施的标准清单"}</span>
        <span>模板调整不会影响已创建的项目</span>
      </div>
      {loaded && error && <Alert type="warning" message={error} />}
      {!loaded ? (
        <Loading error={error} />
      ) : filtered.length ? (
        <div className="template-cards">
          {filtered.map((template) => (
            <article className="surface template-card" key={template.id}>
              <div className="template-card-heading">
                <div className="template-symbol"><AppstoreOutlined /></div>
                <Link to={`/templates/${template.id}`}>
                  <h2>{template.name}</h2>
                </Link>
              </div>
              <p className="template-description">
                {template.note || "尚未填写说明，可进入模板配置分类、事务与执行要求。"}
              </p>
              <div className="template-counts" aria-label={`${template.name}内容统计`}>
                {templateCounts(template.rows).map(([label, count]) => (
                  <span key={label}>
                    <strong>{count}</strong>
                    <span>{label}</span>
                  </span>
                ))}
              </div>
              <div className="template-actions">
                <Link className="template-edit-link" aria-label={`编辑${template.name}`} to={`/templates/${template.id}`}>
                  编辑模板 <ArrowRightOutlined />
                </Link>
                <Dropdown
                  trigger={["click"]}
                  placement="bottomRight"
                  menu={{ items: [
                    { key: "copy", label: "复制模板", icon: <CopyOutlined />, onClick: () => void copyTemplate(template) },
                    { key: "export", label: "导出 Excel", icon: <DownloadOutlined />, onClick: () => download(`/templates/${template.id}/export.xlsx`) },
                    { type: "divider" },
                    { key: "delete", label: "删除模板", danger: true, icon: <DeleteOutlined />, onClick: () => deleteTemplate(template) },
                  ] }}
                >
                  <Button type="text" icon={<MoreOutlined />} aria-label={`${template.name}更多操作`}>更多</Button>
                </Dropdown>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="surface template-library-empty">
          <EmptyState
            title={search.trim() ? "没有匹配的模板" : "创建第一份模板"}
            description={search.trim() ? "试试其他名称或说明关键词。" : "先添加分类，再为分类内的事务配置资料、采购和执行要求。"}
            action={search.trim() ? <Button onClick={() => setSearch("")}>清除搜索</Button> : undefined}
          />
        </div>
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
          aria-label="模板名称"
          placeholder="模板名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Modal>
    </div>
  );
}
export { TemplateEditor } from "./TemplateEditor";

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
