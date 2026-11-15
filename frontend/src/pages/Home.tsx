import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Tag,
} from "antd";
import {
  PlusOutlined,
  ArrowRightOutlined,
  DownOutlined,
  CheckCircleFilled,
  FolderOpenOutlined,
  DeleteOutlined,
} from "@ant-design/icons";
import { api, post } from "../api/client";
import {
  kinds,
  labels,
  list,
  uuid,
  type OverviewProject,
  type Row,
} from "../api/types";
import { useSnapshot } from "../sync/useSnapshot";
import { EmptyState, Loading, PageTitle } from "../components/Shared";
import ProjectTrash from "../components/ProjectTrash";
import "../styles/overview-library.css";
export function ProjectCreate({
  onCreated,
}: {
  onCreated?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [templates, setTemplates] = useState<Row[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const selectedTemplate = Form.useWatch("template_id", form);
  const selectedOptionalIds: string[] = Form.useWatch("optional_row_ids", form) || [];
  const templateRows: Row[] = templates.find(t => t.id === selectedTemplate)?.rows || [];
  const optionalRows = templateRows.filter(r => r.optional);
  const ancestorsSelected = (row: Row, selected: Set<string>) => {
    const seen = new Set<string>();
    let parent = templateRows.find(r => r.id === row.parent_id);
    while (parent && !seen.has(parent.id)) {
      if (parent.optional && !selected.has(parent.id)) return false;
      seen.add(parent.id);
      parent = templateRows.find(r => r.id === parent?.parent_id);
    }
    return true;
  };
  return (
    <>
      <Button
        type="primary"
        icon={<PlusOutlined />}
        onClick={() => {
          setOpen(true);
          void api("/templates")
            .then((x) => setTemplates(list(x)))
            .catch((e) => setError(e.message));
        }}
      >
        新建项目
      </Button>
      <Modal
        title="新建项目"
        open={open}
        okText="创建项目"
        onCancel={() => setOpen(false)}
        confirmLoading={busy}
        onOk={async () => {
          try {
            const values = await form.validateFields();
            setBusy(true);
            const result = await post("/projects", {
              id: uuid(),
              ...values,
              vehicle_count: values.vehicle_count || 0,
            });
            setOpen(false);
            form.resetFields();
            onCreated?.(result.id || result.project?.id);
          } catch (e) {
            if (e instanceof Error) setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Form
          layout="vertical"
          form={form}
          initialValues={{ vehicle_count: 0 }}
        >
          <Form.Item
            name="name"
            label="项目名称"
            rules={[{ required: true, message: "请填写项目名称" }]}
          >
            <Input autoFocus placeholder="例如：苏州工厂 AGV 项目" />
          </Form.Item>
          <div className="form-two">
            <Form.Item name="contract_no" label="合同号">
              <Input placeholder="选填" />
            </Form.Item>
            <Form.Item name="customer" label="客户">
              <Input placeholder="选填" />
            </Form.Item>
          </div>
          <Form.Item name="template_id" label="项目模板">
            <Select
              allowClear
              placeholder="选择模板，带入分类、事务与相关配置"
              options={templates.map((t) => ({ label: t.name, value: t.id }))}
              onChange={(tid) => form.setFieldValue("optional_row_ids", tid ? (templates.find(t => t.id === tid)?.rows || []).filter((r: Row) => r.optional).map((r: Row) => r.id) : undefined)}
            />
          </Form.Item>
          {optionalRows.length > 0 && <Form.Item name="optional_row_ids" label="本项目需要的可选事务"
            extra="按实际需要选择，事务的资料和采购配置会一起带入。"
            getValueFromEvent={(ids: string[]) => ids.filter(id => ancestorsSelected(templateRows.find(r => r.id === id)!, new Set(ids)))}>
            <Checkbox.Group className="template-option-list" options={optionalRows.map(r => ({ value: r.id, label: `${r.number || ''} ${r.name}`, disabled: !ancestorsSelected(r, new Set(selectedOptionalIds)) }))} />
          </Form.Item>}
          <Form.Item name="vehicle_count" label="车辆台数">
            <InputNumber min={0} max={500} style={{ width: "100%" }} />
          </Form.Item>
          <p className="muted">
            车辆编号生成后可直接修改，也可以稍后从 Excel 导入。
          </p>
        </Form>
        {error && <Alert type="error" message={error} />}
      </Modal>
    </>
  );
}
export default function Home() {
  const { data, loading, error, refresh } = useSnapshot<{
    projects: OverviewProject[];
    rev: number;
  }>("/overview");
  const [expanded, setExpanded] = useState<string[]>([]),
    [search, setSearch] = useState(""),
    [trashOpen, setTrashOpen] = useState(false);
  const navigate = useNavigate();
  const projects = (data?.projects || []).filter((p) =>
    `${p.name} ${p.customer} ${p.contract_no}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const active = projects.filter((p) => !p.is_closed),
    closed = projects.filter((p) => p.is_closed);
  const toggleDetails = (id: string) =>
    setExpanded((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const gap = (p: OverviewProject, k: (typeof kinds)[number]) => (
    <Link
      className={`gap ${p.gaps?.[k] ? "missing" : "complete"}`}
      title={k === "work" ? "未确认执行的项目事务；关联资料与采购到货可在事务内继续跟进。" : undefined}
      to={k === "work" ? `/projects/${p.id}/plan?pending=1&scope=project` : `/projects/${p.id}/${k}?pending=1`}
    >
      {p.gaps?.[k] ? (
        <>
          <strong>{p.gaps[k]}</strong>
          <span>
            {k === "vehicles"
              ? "台待完成"
              : k === "work"
                ? "项待执行"
                : k === "issues"
                  ? "个待处理"
                  : k === "documents"
                    ? "份待提交"
                    : "项待到货"}
          </span>
        </>
      ) : (
        <>
          <CheckCircleFilled />
          <span>{k === "work" ? "执行已完成" : k === "issues" ? "无待办" : "已齐备"}</span>
        </>
      )}
      {k === "vehicles" && (
        <small>
          已完成 {(p.totals?.vehicles || 0) - (p.gaps?.vehicles || 0)} /{" "}
          {p.totals?.vehicles || 0}
        </small>
      )}
    </Link>
  );
  return (
    <div className="home-page">
      <PageTitle
        eyebrow="项目工作台"
        title="项目总览"
        description="查看项目进展，及时处理事务、车辆、问题、资料和物品待办。"
        actions={
          <><Button icon={<DeleteOutlined />} onClick={() => setTrashOpen(true)}>回收站</Button><ProjectCreate
            onCreated={(id) => navigate(`/projects/${id}/plan`)}
          /></>
        }
      />
      {error && data && <Alert type="warning" message={error} />}
      <section className="surface overview-surface">
        <div className="section-heading">
          <h2>
            <span className="status-dot" />
            进行中 <span className="count-label">{active.length}</span>
          </h2>
          <Input.Search
            aria-label="搜索项目、客户或合同号"
            placeholder="搜索项目、客户或合同号"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            allowClear
            className="project-search"
          />
        </div>
        {loading ? (
          <Loading error={error} />
        ) : !active.length ? (
          <EmptyState
            title={search ? "没有匹配的项目" : "从第一个项目开始"}
            description={
              search
                ? "换个关键词试试。"
                : "建好清单，一起记录事务、车辆、问题、资料和物品。"
            }
          />
        ) : (
          <>
            <div className="overview-table desktop-grid">
              <div className="overview-row overview-header">
                <span>项目</span>
                {kinds.map((k) => (
                  <span key={k}>{labels[k]}</span>
                ))}
                <span />
              </div>
              {active.map((p) => (
                <div key={p.id}>
                  <div className="overview-row">
                    <Link
                      className="project-name"
                      aria-label={`打开${p.name}`}
                      to={`/projects/${p.id}/plan`}
                    >
                      <span className="project-icon"><FolderOpenOutlined /></span>
                      <span>
                        <strong>{p.name}</strong>
                        <small>
                          {p.customer || "客户待填写"}
                          {p.contract_no && ` · ${p.contract_no}`}
                        </small>
                      </span>
                    </Link>
                    {kinds.map((k) => (
                      <div key={k}>{gap(p, k)}</div>
                    ))}
                    <button
                      className="project-details-toggle"
                      aria-label={`${expanded.includes(p.id) ? "收起" : "查看"}${p.name}待办明细`}
                      aria-expanded={expanded.includes(p.id)}
                      aria-controls={`project-details-${p.id}`}
                      onClick={() => toggleDetails(p.id)}
                    >
                      <span>{expanded.includes(p.id) ? "收起明细" : "待办明细"}</span>
                      <DownOutlined />
                    </button>
                  </div>
                  {expanded.includes(p.id) && (
                    <div className="gap-details" id={`project-details-${p.id}`}>
                      {kinds.map((k) => (
                        <div key={k}>
                          <h4>{labels[k]}</h4>
                          {p.details?.[k]?.length ? (
                            p.details[k].map((d, i) => (
                              <Link
                                key={d.id + i}
                                to={k === "work" ? `/projects/${p.id}/plan?pending=1&scope=project` : `/projects/${p.id}/${k}?pending=1`}
                              >
                                {d.label}
                                {(d as any).missing?.length
                                  ? ` · ${(d as any).missing.join("、")}`
                                  : ""}
                              </Link>
                            ))
                          ) : (
                            <span className="success-text">无待办</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="mobile-grid project-cards">
              {active.map((p) => (
                <article className="project-card" key={p.id}>
                  <Link className="project-card-title" aria-label={`打开${p.name}`} to={`/projects/${p.id}/plan`}>
                    <FolderOpenOutlined />
                    <strong>{p.name}</strong>
                    <ArrowRightOutlined />
                  </Link>
                  <p>
                    {p.customer || "客户待填写"}
                    {p.contract_no && ` · ${p.contract_no}`}
                  </p>
                  <div className="mobile-gaps">
                    {kinds.map((k) => (
                      <div key={k}>
                        <label>{labels[k]}</label>
                        {gap(p, k)}
                      </div>
                    ))}
                  </div>
                  <button
                    className="project-details-toggle"
                    aria-label={`${expanded.includes(p.id) ? "收起" : "查看"}${p.name}待办明细`}
                    aria-expanded={expanded.includes(p.id)}
                    aria-controls={`mobile-project-details-${p.id}`}
                    onClick={() => toggleDetails(p.id)}
                  >
                    <span>{expanded.includes(p.id) ? "收起明细" : "查看待办明细"}</span>
                    <DownOutlined />
                  </button>
                  {expanded.includes(p.id) && (
                    <div className="mobile-gap-details" id={`mobile-project-details-${p.id}`}>
                      {kinds.every((kind) => !p.details?.[kind]?.length) && (
                        <span className="success-text">当前项目无待办</span>
                      )}
                      {kinds.map((k) => (
                        <div key={k}>
                          {p.details?.[k]?.map((d, i) => (
                            <Link
                              key={d.id + i}
                              to={k === "work" ? `/projects/${p.id}/plan?pending=1&scope=project` : `/projects/${p.id}/${k}?pending=1`}
                            >
                              {labels[k]} · {d.label}
                              {(d as any).missing?.length
                                ? ` · ${(d as any).missing.join("、")}`
                                : ""}
                            </Link>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          </>
        )}
      </section>
      {closed.length > 0 && (
        <Collapse
          className="ended-projects"
          ghost
          items={[
            {
              key: "closed",
              label: `已结束 · ${closed.length} 个项目`,
              children: (
                <div className="closed-list">
                  {closed.map((p) => (
                    <Link key={p.id} to={`/projects/${p.id}/plan`}>
                      <FolderOpenOutlined />
                      <span>{p.name}</span>
                      <Tag>已结束</Tag>
                      <ArrowRightOutlined />
                    </Link>
                  ))}
                </div>
              ),
            },
          ]}
        />
      )}
      <div className="page-footnote">
        <span className="sync-dot" />改动自动同步 · 点击项目名称进入，展开待办明细查看未完成内容
      </div>
      <Drawer title="项目回收站" open={trashOpen} onClose={() => setTrashOpen(false)} width={640} destroyOnClose>
        <ProjectTrash onRestored={() => refresh(true)} />
      </Drawer>
    </div>
  );
}
