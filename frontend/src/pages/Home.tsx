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
  CheckOutlined,
  SearchOutlined,
  FolderOpenOutlined,
  UnorderedListOutlined,
  DeleteOutlined,
} from "@ant-design/icons";
import { api, patch, post } from "../api/client";
import { parseYuan } from "../api/money";
import {
  kinds,
  labels,
  list,
  uuid,
  type Kind,
  type OverviewProject,
  type Project,
  type Row,
} from "../api/types";
import { useSnapshot } from "../sync/useSnapshot";
import { EmptyState, Loading, PageTitle } from "../components/Shared";
import { EditableCell } from "../components/EditableGrid";
import ProjectTrash from "../components/ProjectTrash";
import { ProjectStatusButton, ProjectStatusEditor, presetProjectStatuses } from "../components/ProjectStatus";
import { ProjectAmount } from "../components/ProjectAmount";
import { ProjectAcceptanceDate } from "../components/ProjectAcceptanceDate";
import { usualPersonnelNames } from "../components/Person";
import { ProjectPersonnel, ProjectPersonnelField, personnelError, personnelNames } from "../components/ProjectPersonnel";
import { ProjectVisas } from "../components/ProjectVisas";
import { ProjectCopyButton } from "../components/ProjectCopy";
import { IssuesOverview } from "../components/IssuePartyFilter";
import "../styles/overview-library.css";
export function ProjectCreate({
  onCreated,
  personnelSuggestions,
}: {
  onCreated?: (id: string) => void;
  personnelSuggestions?: string[];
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
          setError("");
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
        className="project-create-modal"
        centered
        open={open}
        okText="创建项目"
        onCancel={() => setOpen(false)}
        confirmLoading={busy}
        onOk={async () => {
          try {
            const { amount_yuan = "", personnelDraft, ...values } = await form.validateFields();
            setBusy(true);
            const result = await post("/projects", {
              id: uuid(),
              ...values,
              amount_fen: parseYuan(amount_yuan),
              expected_acceptance_date: values.expected_acceptance_date || null,
              personnel: personnelNames(personnelDraft),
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
          scrollToFirstError={{ block: "nearest", focus: true }}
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
          <div className="form-two">
            <Form.Item name="amount_yuan" label="项目金额（元）" rules={[{
              validator: async (_, value) => { parseYuan(value ?? ""); },
            }]}>
              <Input prefix="¥" inputMode="decimal" allowClear placeholder="选填，精确到分" />
            </Form.Item>
            <Form.Item name="expected_acceptance_date" label="预计验收时间"
              rules={[{pattern: /^\d{4}-\d{2}-\d{2}$/, message: "请输入完整日期"}]}>
              <Input type="date" min="0001-01-01" max="9999-12-31" />
            </Form.Item>
          </div>
          <Form.Item name="personnelDraft" label="项目人员" rules={[{
            validator: async (_, value) => {
              const error = personnelError(value);
              if (error) throw new Error(error);
            },
          }]}>
            <ProjectPersonnelField suggestions={personnelSuggestions} />
          </Form.Item>
          <Form.Item name="note" label="项目备注">
            <Input.TextArea placeholder="选填，保存后会显示在项目总览" autoSize={{minRows: 2, maxRows: 5}} />
          </Form.Item>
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
const gapText: Record<Kind, { mobileLabel: string; pending: string }> = {
  vehicles: { mobileLabel: "待办车辆", pending: "台待完成" },
  work: { mobileLabel: "待办事务", pending: "项待执行" },
  issues: { mobileLabel: "未关问题", pending: "个待处理" },
  documents: { mobileLabel: "待交资料", pending: "份待提交" },
  items: { mobileLabel: "待到物品", pending: "项待到货" },
};

function pendingUrl(projectId: string, kind: Kind) {
  return kind === "work"
    ? `/projects/${projectId}/plan?pending=1&scope=project`
    : `/projects/${projectId}/${kind}?pending=1`;
}

type ProjectSaved = (updated: Project) => void;
type OverviewRowProps = { project: OverviewProject; onSaved: ProjectSaved };
type OverviewFieldsProps = OverviewRowProps & { personnelSuggestions: string[]; onEditStatus: () => void };

function OverviewFields({ project, onSaved, personnelSuggestions, onEditStatus }: OverviewFieldsProps) {
  return <div className="overview-facts">
    <ProjectStatusButton project={project} onEdit={onEditStatus} />
    <div className="overview-project-team">
      <ProjectPersonnel project={project} onSaved={onSaved} suggestions={personnelSuggestions} />
      <ProjectVisas project={project} onSaved={onSaved} compact showEmpty />
    </div>
    <ProjectAmount project={project} onSaved={onSaved} />
    <ProjectAcceptanceDate project={project} onSaved={onSaved} />
  </div>;
}

function notePreview(value: string) {
  const note = value.trim();
  const firstLines = note.split("\n", 3).join("\n");
  const excerpt = Array.from(firstLines).slice(0, 68).join("").trimEnd();
  return excerpt === note ? note : excerpt + "…";
}

function OverviewNote({ project, onSaved }: { project: OverviewProject; onSaved: ProjectSaved }) {
  const [expanded, setExpanded] = useState(false);
  const raw = project.note || "";
  const note = raw.trim();
  const id = `overview-note-${project.id}`;
  return <div className={`overview-project-note ${note ? "has-note" : "is-empty"}`}>
    {note && <strong>项目备注</strong>}
    <div id={id} className="overview-note-value">
      <EditableCell label="项目备注" type="textarea" value={raw} placeholder="＋ 备注"
        formatText={expanded ? text => text.trim() : notePreview}
        onSave={async (from, to) => {
          const updated = await patch(`/projects/${project.id}`, {note: {from, to}});
          onSaved(updated);
        }} />
    </div>
    {notePreview(note) !== note && <button type="button" className="overview-note-toggle"
      aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
      {expanded ? "收起备注" : "展开备注"}
    </button>}
  </div>;
}

function ProjectContext({ project, onSaved }: OverviewRowProps) {
  const visit = project.latest_visit;
  const totalWork = project.totals?.work || 0;
  const totalVehicles = project.totals?.vehicles || 0;
  return <div className="overview-context">
    <OverviewNote project={project} onSaved={onSaved} />
    {!project.is_closed && visit && visit.status !== "departed" && visit.required_pending > 0 && <span>
      {visit.status === "preparing_departure" ? "撤场" : "进场"}必做待确认 <b>{visit.required_pending}</b> 项
    </span>}
    {totalWork > 0 && <span>项目事务已办 <b>{totalWork - (project.gaps?.work || 0)} / {totalWork}</b> 项</span>}
    {totalVehicles > 0 && (project.totals.vehicle_steps > 0
      ? <span>车辆环节办齐 <b>{totalVehicles - (project.gaps?.vehicles || 0)} / {totalVehicles}</b> 台</span>
      : <span>车辆 <b>{totalVehicles}</b> 台</span>)}
    <ProjectCopyButton project={project} />
  </div>;
}

function ProjectSummary({ project, onEditStatus, onSaved, personnelSuggestions }: OverviewFieldsProps) {
  const [expanded, setExpanded] = useState(false);
  const pendingKinds = kinds.filter(kind => project.gaps?.[kind] > 0);
  const detailId = `project-details-${project.id}`;
  return (
    <article className="overview-project" aria-label={project.name}>
      <div className="overview-line">
        <div className="overview-project-heading">
          {/* Only the name is a link: customer and contract number stay plain text so they can be selected and copied. */}
          <div className="overview-project-link">
            <span className="overview-identity">
              <Link aria-label={`打开${project.name}`} to={`/projects/${project.id}/plan`}>
                <strong>{project.name}</strong>
              </Link>
              {(project.customer || project.contract_no) && (
                <small>{[project.customer, project.contract_no].filter(Boolean).join(" · ")}</small>
              )}
            </span>
          </div>
          <OverviewFields project={project} onEditStatus={onEditStatus} onSaved={onSaved} personnelSuggestions={personnelSuggestions} />
        </div>
        <ProjectContext project={project} onSaved={onSaved} />
        <div className="overview-metrics">
          {kinds.map(kind => {
            const count = project.gaps?.[kind] || 0;
            const status = count ? `${count} ${gapText[kind].pending}` : "无待办";
            return (
              <Link
                key={kind}
                className="overview-metric"
                to={pendingUrl(project.id, kind)}
                aria-label={`${project.name}，${labels[kind]}，${status}`}
              >
                <span className="metric-category">{gapText[kind].mobileLabel}</span>
                <span className="metric-value">{count ? <strong>{count}</strong> : "0"}</span>
              </Link>
            );
          })}
        </div>
        <button
          type="button"
          className="project-details-toggle"
          aria-label={`${expanded ? "收起" : "查看"}${project.name}待办明细`}
          aria-expanded={expanded}
          aria-controls={detailId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : "明细"}<DownOutlined />
        </button>
      </div>
      {expanded && <div className="overview-details" id={detailId}>
        {pendingKinds.length === 0 && <p><CheckOutlined /> 暂无台账待办</p>}
        {pendingKinds.map(kind => (
          <section key={kind}>
            <h3>{labels[kind]} <span>{project.gaps[kind]}</span></h3>
            <ul>
              {project.details?.[kind]?.map(detail => (
                <li key={detail.id}>
                  <Link to={pendingUrl(project.id, kind)}>
                    {detail.label}
                    {kind === "issues" && detail.responsible_party && ` · 责任方：${detail.responsible_party}`}
                    {"missing" in detail && Array.isArray(detail.missing) && detail.missing.length > 0
                      ? ` · ${detail.missing.join("、")}` : ""}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>}
    </article>
  );
}

export default function Home() {
  const { data, loading, error, refresh, setData } = useSnapshot<{
    projects: OverviewProject[];
    rev: number;
  }>("/overview");
  const [search, setSearch] = useState(""),
    [trashOpen, setTrashOpen] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [statusProject, setStatusProject] = useState<Project>();
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [personFilter, setPersonFilter] = useState<string | null>(null);
  const projectSaved = (updated: Project) => {
    setData(current => current && ({ ...current, projects: current.projects.map(p =>
      p.id === updated.id && p.rev <= updated.rev ? {...p, ...updated} : p) }));
    void refresh(true);
  };
  const navigate = useNavigate();
  const query = search.trim().toLowerCase();
  const allProjects = data?.projects ?? [];
  const counts = new Map(usualPersonnelNames.map(name => [name, 0]));
  let unassigned = 0;
  const customStatuses = new Set<string>();
  for (const project of allProjects) {
    if (!project.is_closed && !project.personnel?.length) unassigned++;
    if (project.status_label && !presetProjectStatuses.includes(project.status_label)) customStatuses.add(project.status_label);
    for (const name of new Set(project.personnel)) {
      counts.set(name, (counts.get(name) ?? 0) + (project.is_closed ? 0 : 1));
    }
  }
  const personnelSuggestions = [...counts.keys()];
  if (personFilter && !counts.has(personFilter)) counts.set(personFilter, 0);
  if (statusFilter && !presetProjectStatuses.includes(statusFilter)) customStatuses.add(statusFilter);
  const filtered = Boolean(query) || statusFilter !== null || personFilter !== null;
  const projects = allProjects.filter(p =>
    (statusFilter === null || (p.status_label || "") === statusFilter)
    && (personFilter === null || (!p.is_closed && (personFilter === "" ? !p.personnel?.length : p.personnel?.includes(personFilter))))
    && [p.name, p.customer, p.contract_no].filter(Boolean).join(" ").toLowerCase().includes(query));
  const active = projects.filter((p) => !p.is_closed),
    closed = projects.filter((p) => p.is_closed);
  return (
    <div className="home-page">
      <PageTitle
        title="项目总览"
        actions={
          <>
            <Button icon={<UnorderedListOutlined aria-hidden />} disabled={!data} onClick={() => setIssuesOpen(true)}>问题一览</Button>
            <Button icon={<DeleteOutlined />} onClick={() => setTrashOpen(true)}>回收站</Button>
            <ProjectCreate personnelSuggestions={personnelSuggestions} onCreated={id => navigate(`/projects/${id}/plan`)} />
          </>
        }
      />
      {error && data && <Alert type="warning" message={error} />}
      <div className="overview-filter-bar" role="group" aria-label="筛选项目">
        <Input prefix={<SearchOutlined />}
          aria-label="搜索项目、客户或合同号" placeholder="搜索项目、客户或合同号"
          value={search} onChange={e => setSearch(e.target.value)} allowClear className="project-search" />
        <label className="overview-filter-field">
          项目状态
          <select aria-label="按项目状态筛选" value={statusFilter === null ? "all" : `s:${statusFilter}`}
            onChange={e => setStatusFilter(e.target.value === "all" ? null : e.target.value.slice(2))}>
            <option value="all">全部状态</option>
            <option value="s:">未设置状态</option>
            <optgroup label="常用状态">
              {presetProjectStatuses.map(status => <option key={status} value={`s:${status}`}>{status}</option>)}
            </optgroup>
            {customStatuses.size > 0 && <optgroup label="自定义状态">
              {[...customStatuses].sort((a, b) => a.localeCompare(b, "zh-CN")).map(status =>
                <option key={status} value={`s:${status}`}>{status}</option>)}
            </optgroup>}
          </select>
        </label>
        <label className="overview-filter-field">
          人员
          <select aria-label="按项目人员筛选" value={personFilter === null ? "all" : `p:${personFilter}`}
            onChange={e => setPersonFilter(e.target.value === "all" ? null : e.target.value.slice(2))}>
            <option value="all">全部人员</option>
            {data && <optgroup label="进行中项目数">
              {[...counts].map(([name, count]) => <option key={name} value={`p:${name}`}>{name} · {count} 个</option>)}
              {(unassigned > 0 || personFilter === "") && <option value="p:">未分配人员 · {unassigned} 个</option>}
            </optgroup>}
          </select>
        </label>
        {filtered && <Button type="link" onClick={() => { setSearch(""); setStatusFilter(null); setPersonFilter(null); }}>清除筛选</Button>}
      </div>
      <section className="surface overview-surface">
        <div className="section-heading">
          <h2>
            <span className="status-dot" />
            进行中的项目 <span className="count-label">{active.length}</span>
          </h2>
        </div>
        {loading || (!data && error) ? (
          <Loading error={error} />
        ) : !active.length && closed.length > 0 ? (
          <p className="overview-none">{filtered ? "没有匹配的进行中项目" : "当前没有进行中的项目"}</p>
        ) : !active.length ? (
          <EmptyState
            title={filtered ? "没有匹配的项目" : "从第一个项目开始"}
            description={filtered ? "试试其他人员、状态或搜索词。" : "点击「新建项目」开始记录。"}
          />
        ) : (
          <div className="overview-list">
            <div className="overview-line overview-labels" aria-hidden="true">
              <span>项目</span>
              <span>项目状态</span>
              <span>项目人员</span>
              <span>签证情况</span>
              <span>项目金额</span>
              <span>预计验收时间</span>
              <div className="overview-metrics">{kinds.map(kind => <span key={kind}>{gapText[kind].mobileLabel}</span>)}</div>
              <span />
            </div>
            {active.map(project => <ProjectSummary key={project.id} project={project} personnelSuggestions={personnelSuggestions}
              onEditStatus={() => setStatusProject(project)} onSaved={projectSaved} />)}
          </div>
        )}
      </section>
      {closed.length > 0 && (
        <Collapse
          key={JSON.stringify([statusFilter, query])}
          defaultActiveKey={filtered ? ["closed"] : []}
          className="ended-projects"
          ghost
          items={[
            {
              key: "closed",
              label: `已结束 · ${closed.length} 个项目`,
              children: (
                <div className="overview-closed-list">
                  {closed.map((p) => (
                    <article key={p.id} className="overview-closed-project" aria-label={p.name}>
                      <div className="overview-closed-heading">
                        <Link className="overview-closed-title" to={`/projects/${p.id}/plan`}>
                          <FolderOpenOutlined />
                          <span>{p.name}</span>
                          <Tag>已结束</Tag>
                          <ArrowRightOutlined />
                        </Link>
                        <OverviewFields project={p} onEditStatus={() => setStatusProject(p)} onSaved={projectSaved} personnelSuggestions={personnelSuggestions} />
                      </div>
                      <ProjectContext project={p} onSaved={projectSaved} />
                    </article>
                  ))}
                </div>
              ),
            },
          ]}
        />
      )}
      {statusProject && <ProjectStatusEditor key={statusProject.id} project={statusProject}
        onClose={() => setStatusProject(undefined)} onSaved={updated => { projectSaved(updated); setStatusProject(undefined); }} />}
      {issuesOpen && <IssuesOverview projects={allProjects} onClose={() => setIssuesOpen(false)} />}
      <Drawer title="项目回收站" open={trashOpen} onClose={() => setTrashOpen(false)} width={640} destroyOnClose>
        <ProjectTrash onRestored={() => refresh(true)} />
      </Drawer>
    </div>
  );
}
