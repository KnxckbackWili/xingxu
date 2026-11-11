import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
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
  RightOutlined,
  DownOutlined,
  CheckCircleFilled,
  FolderOpenOutlined,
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
              placeholder="选择模板，带入事项、子事项和关联资料"
              options={templates.map((t) => ({ label: t.name, value: t.id }))}
              onChange={(tid) => form.setFieldValue("optional_row_ids", tid ? (templates.find(t => t.id === tid)?.rows || []).filter((r: Row) => r.optional).map((r: Row) => r.id) : undefined)}
            />
          </Form.Item>
          {optionalRows.length > 0 && <Form.Item name="optional_row_ids" label="本项目需要的可选事项"
            extra="未选择上级事项时，其下所有子事项也不会带入项目。"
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
  const { data, loading, error } = useSnapshot<{
    projects: OverviewProject[];
    rev: number;
  }>("/overview");
  const [expanded, setExpanded] = useState<string[]>([]),
    [search, setSearch] = useState("");
  const navigate = useNavigate();
  const projects = (data?.projects || []).filter((p) =>
    `${p.name} ${p.customer} ${p.contract_no}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const active = projects.filter((p) => !p.is_closed),
    closed = projects.filter((p) => p.is_closed);
  const gap = (p: OverviewProject, k: (typeof kinds)[number]) => (
    <Link
      className={`gap ${p.gaps?.[k] ? "missing" : "complete"}`}
      to={`/projects/${p.id}/${k}?pending=1`}
    >
      {p.gaps?.[k] ? (
        <>
          <strong>{p.gaps[k]}</strong>
          <span>
            {k === "vehicles"
              ? "台未完成"
              : k === "work"
                ? "项没做"
                : k === "issues"
                  ? "个没关"
                  : k === "documents"
                    ? "份没交"
                    : "样没到"}
          </span>
        </>
      ) : (
        <>
          <CheckCircleFilled />
          <span>齐了</span>
        </>
      )}
      {k === "vehicles" && (
        <small>
          {(p.totals?.vehicles || 0) - (p.gaps?.vehicles || 0)} /{" "}
          {p.totals?.vehicles || 0}
        </small>
      )}
    </Link>
  );
  return (
    <>
      <PageTitle
        eyebrow="项目工作台"
        title="每个项目，一眼看清"
        description="哪里缺什么，哪里还没做，都在这里。"
        actions={
          <ProjectCreate
            onCreated={(id) => navigate(`/projects/${id}/vehicles`)}
          />
        }
      />
      {error && data && <Alert type="warning" message={error} />}
      <section className="surface overview-surface">
        <div className="section-heading">
          <h2>
            <span className="status-dot" />
            进行中的项目 <span className="count-label">{active.length}</span>
          </h2>
          <Input.Search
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
                : "建好清单，一起记录车辆、工作、问题、资料和物品。"
            }
            action={
              !search && (
                <ProjectCreate
                  onCreated={(id) => navigate(`/projects/${id}/vehicles`)}
                />
              )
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
                    <button
                      className="project-name"
                      onClick={() =>
                        setExpanded((x) =>
                          x.includes(p.id)
                            ? x.filter((id) => id !== p.id)
                            : [...x, p.id],
                        )
                      }
                    >
                      {expanded.includes(p.id) ? (
                        <DownOutlined />
                      ) : (
                        <RightOutlined />
                      )}
                      <span>
                        <strong>{p.name}</strong>
                        <small>
                          {p.customer || "客户待填写"}
                          {p.contract_no && ` · ${p.contract_no}`}
                        </small>
                      </span>
                    </button>
                    {kinds.map((k) => (
                      <div key={k}>{gap(p, k)}</div>
                    ))}
                    <Link
                      className="open-project"
                      aria-label={`打开${p.name}`}
                      to={`/projects/${p.id}/vehicles`}
                    >
                      <ArrowRightOutlined />
                    </Link>
                  </div>
                  {expanded.includes(p.id) && (
                    <div className="gap-details">
                      {kinds.map((k) => (
                        <div key={k}>
                          <h4>{labels[k]}</h4>
                          {p.details?.[k]?.length ? (
                            p.details[k].map((d, i) => (
                              <Link
                                key={d.id + i}
                                to={`/projects/${p.id}/${k}?pending=1`}
                              >
                                {d.label}
                                {(d as any).missing?.length
                                  ? ` · ${(d as any).missing.join("、")}`
                                  : ""}
                              </Link>
                            ))
                          ) : (
                            <span className="success-text">都齐了</span>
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
                  <Link to={`/projects/${p.id}/vehicles`}>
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
                    className="link-button"
                    onClick={() =>
                      setExpanded((x) =>
                        x.includes(p.id)
                          ? x.filter((id) => id !== p.id)
                          : [...x, p.id],
                      )
                    }
                  >
                    {expanded.includes(p.id) ? "收起明细" : "查看具体缺口"}
                  </button>
                  {expanded.includes(p.id) && (
                    <div className="mobile-gap-details">
                      {kinds.map((k) => (
                        <div key={k}>
                          {p.details?.[k]?.map((d, i) => (
                            <Link
                              key={d.id + i}
                              to={`/projects/${p.id}/${k}?pending=1`}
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
                    <Link key={p.id} to={`/projects/${p.id}/vehicles`}>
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
        <span className="sync-dot" />每 4 秒自动同步 · 点数字直接处理缺口
      </div>
    </>
  );
}
