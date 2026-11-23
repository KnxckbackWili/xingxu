import { useEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Alert,
  Button,
  Drawer,
  Dropdown,
  Input,
  Modal,
  Select,
  message,
} from "antd";
import {
  AppstoreOutlined,
  CarOutlined,
  FileTextOutlined,
  InboxOutlined,
  ProfileOutlined,
  SearchOutlined,
  ExclamationCircleOutlined,
  HistoryOutlined,
  MoreOutlined,
  DownOutlined,
  CheckOutlined,
} from "@ant-design/icons";
import { api, ApiError, download } from "../api/client";
import { patch, post, put, remove } from "../api/client";
import {
  kinds,
  labels,
  list,
  uuid,
  dateText,
  type Kind,
  type Project,
  type Row,
  type Snapshot,
  type User,
} from "../api/types";
import { useSnapshot } from "../sync/useSnapshot";
import EditableGrid, {
  AddRow,
  EditableCell,
  type Column,
} from "../components/EditableGrid";
import {
  CheckButton,
  FileArea,
  ImportExcel,
  Loading,
  Toolbar,
} from "../components/Shared";
import Person from "../components/Person";
import { IssuePartyFilter, matchesIssueParty } from "../components/IssuePartyFilter";
import RequirementDetails from "../components/RequirementDetails";
import ProjectDocuments from "../components/ProjectDocuments";
import SiteItems from "../components/SiteItems";
import ProjectOutline from "../components/ProjectOutline";
import SiteVisits from "../components/SiteVisits";
import VehicleVisitLinks from "../components/VehicleVisitLinks";
import VehicleBatchModel from "../components/VehicleBatchModel";
import { ProjectAmount } from "../components/ProjectAmount";
import { ProjectAcceptanceDate } from "../components/ProjectAcceptanceDate";
import { ProjectPersonnel } from "../components/ProjectPersonnel";
import { ProjectVisaEditor, ProjectVisas } from "../components/ProjectVisas";
import { VehicleIssues, vehicleActivityById, type VehicleIssueClosing } from "../components/VehicleActivity";
import { IssuePartyField, VehicleActivityCell, VehicleIssueEntry } from "../components/VehicleIssueEntry";
import { getIssuePartyOptions, issuePartyValue, manualPartyOption, type IssuePartyDraft, type IssuePartyOption } from "../components/issueParties";
import { vehicleVisitRows } from "../components/vehicleVisitModel";
import "../components/vehicle-ledger.css";
import "../styles/project-layout.css";
const projectFields = { name: "项目名称", customer: "客户", contract_no: "合同号", note: "项目备注" };
const projectSections = [
  { key: "plan", label: "事务", Icon: ProfileOutlined },
  { key: "vehicles", label: labels.vehicles, Icon: CarOutlined },
  { key: "issues", label: labels.issues, Icon: ExclamationCircleOutlined },
  { key: "documents", label: labels.documents, Icon: FileTextOutlined },
  { key: "items", label: labels.items, Icon: InboxOutlined },
] as const;

export default function ProjectPage({ user }: { user: User }) {
  const { id = "", tab = "plan" } = useParams();
  const kind = tab === "work" ? "plan" : tab === "plan" ? tab : (kinds.includes(tab as Kind) ? tab : "vehicles") as Kind;
  const [params, setParams] = useSearchParams();
  const only = params.get("pending") === "1";
  const setOnly = (value: boolean) => setParams(current => {
    const next = new URLSearchParams(current);
    if (value) next.set("pending", "1"); else next.delete("pending");
    return next;
  });
  const { data, setData, refresh, loading, error } = useSnapshot<Snapshot>(
    `/projects/${id}`,
  );
  const [vehicleSearch, setVehicleSearch] = useState("");
  // Retain the old umbrella label in saved issues and filters; new assignments use specific teams.
  const partyOptions = useMemo(() => getIssuePartyOptions(data?.issues || []).filter(option => option.value !== "我方"), [data?.issues]);
  const batch = useMemo(() => data && kind === "vehicles" ? vehicleVisitRows(data, params) : undefined, [data, params, kind]);
  const vehicleActivity = useMemo(() => kind === "vehicles" && data
    ? vehicleActivityById(data.issues, data.vehicle_records) : undefined, [kind, data?.issues, data?.vehicle_records]);
  const [vehicle, setVehicle] = useState<Row>(),
    [issue, setIssue] = useState<Row>(),
    [types, setTypes] = useState<Row[]>([]),
    [manageSteps, setManageSteps] = useState(false);
  const [vehicleTools, setVehicleTools] = useState(false);
  const closingIssues = useRef(new Set<string>());
  const [issueCloseStates, setIssueCloseStates] = useState<VehicleIssueClosing["states"]>({});
  const [editingProject, setEditingProject] = useState(false);
  const [editingVisas, setEditingVisas] = useState(false);
  const projectEditor = useRef<HTMLDivElement>(null);
  const projectEdits = useRef(new Set<Promise<void>>());
  const navigate = useNavigate();
  useEffect(() => {
    if (tab === "visits") {
      navigate({ pathname: `/projects/${id}/vehicles`, search: params.toString() }, { replace: true });
      return;
    }
    if (tab !== "work") return;
    const next = new URLSearchParams(params);
    next.set("scope", "project");
    navigate(`/projects/${id}/plan?${next}`, { replace: true });
  }, [id, tab, params, navigate]);
  useEffect(() => {
    void api("/vehicle-types")
      .then((x) => setTypes(list(x)))
      .catch(() => {});
  }, []);
  useEffect(() => {
    setVehicle(undefined);
    setEditingProject(false);
    setEditingVisas(false);
    setVehicleSearch("");
    setVehicleTools(false);
    setIssue(undefined);
    setIssueCloseStates({});
  }, [id]);
  if (loading || !data) return <Loading error={error} />;
  const d = data;
  const personName = (value: string) =>
    d.users?.find((u) => u.id === value)?.display_name || "同事";
  const project = d.project;
  const projectSaved = (updated: Project) => {
    setData(current => current && current.project.id === updated.id && updated.rev >= current.project.rev
      ? { ...current, project: updated } : current);
    void refresh(true);
  };
  const base = `/projects/${id}`;
  const saveProjectField = async (field: string, from: string, to: string) => {
    const request = patch(base, { [field]: { from, to } }).then(() => refresh(true));
    projectEdits.current.add(request);
    try { await request; }
    finally { projectEdits.current.delete(request); }
  };
  const closeProjectEditor = async () => {
    if (document.activeElement instanceof HTMLElement && projectEditor.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    try { await Promise.all(projectEdits.current); }
    catch { return; } // EditableCell keeps the failed draft and displays the error.
    if (!projectEditor.current?.querySelector(".edit-cell.editing.error")) setEditingProject(false);
  };
  const save = async (k: string, row: Row, key: string, from: any, to: any) => {
    if (key === "vehicle_id" && to === "") to = null;
    await patch(`${base}/${k}/${row.id}`, { [key]: { from, to } });
    await refresh(true);
  };
  const add = async (k: string, values: any, newId?: string) => {
    await post(`${base}/${k}`, { id: newId || uuid(), ...values });
    await refresh(true);
  };
  const addVehicleIssue = async (vehicleId: string, description: string, newId: string, party: string) => {
    const created: Row = await post(`${base}/issues`, { id: newId, vehicle_id: vehicleId, description, responsible_party: party });
    setData(current => {
      if (current?.project.id !== id || current.issues.some(issue => issue.id === created.id)) return current;
      return { ...current, issues: [...current.issues, created] };
    });
    await refresh(true);
  };
  const closeVehicleIssue = async (issueId: string) => {
    if (closingIssues.current.has(issueId)) return;
    closingIssues.current.add(issueId);
    setIssueCloseStates(states => ({ ...states, [issueId]: {saving: true} }));
    try {
      if (!navigator.onLine) throw new Error("网络已断开，联网后可重新关闭问题。");
      const updated: Row = await patch(`${base}/issues/${issueId}`, {is_closed: {from: false, to: true}});
      setData(current => {
        if (current?.project.id !== id) return current;
        return { ...current, issues: current.issues.map(row =>
          row.id === updated.id && !(row.updated_at > updated.updated_at) ? { ...row, ...updated } : row) };
      });
      await refresh(true);
      setIssueCloseStates(states => {
        const next = { ...states };
        delete next[issueId];
        return next;
      });
    } catch (failure) {
      setIssueCloseStates(states => ({ ...states, [issueId]: {error: (failure as Error).message} }));
      if (failure instanceof ApiError && (failure.status === 404 || failure.status === 409)) await refresh(true);
    } finally {
      closingIssues.current.delete(issueId);
    }
  };
  const issueClosing: VehicleIssueClosing = { close: closeVehicleIssue, states: issueCloseStates };
  const del = async (k: string, row: Row) => {
    try {
      await remove(`${base}/${k}/${row.id}`);
      await refresh(true);
      message.success({
        content: (
          <span>
            已删除{" "}
            <Button
              type="link"
              onClick={async () => {
                try {
                  await post(`${base}/${k}/${row.id}/restore`);
                  await refresh(true);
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
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  const reorder = async (k: string, rows: Row[], from: string, to: string) => {
    const ids = rows.map((r) => r.id);
    ids.splice(ids.indexOf(to), 0, ids.splice(ids.indexOf(from), 1)[0]);
    try {
      await put(`${base}/${k}/order`, { ids });
      await refresh(true);
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  const hasMark = (v: string, s: string) =>
    d.marks.find((m) => m.vehicle_id === v && m.step_id === s);
  const incomplete = (v: Row) => d.steps.some((s) => !hasMark(v.id, s.id));
  const setMark = async (v: string, s: string, done: boolean) => {
    await put(`${base}/vehicles/${v}/steps/${s}`, { done });
    await refresh(true);
  };
  const namedFiles: Row[] = d.files.map((f) => ({
    ...f,
    created_by_name: f.created_by_name || personName(f.created_by),
  }));
  const fileFor = (owner: string) =>
    namedFiles.filter((f) => f.owner_id === owner);
  const vehicleRecordLink = (row: Row) =>
    <button className="link-button vehicle-link" onClick={() => setVehicle(row)}>{row.vehicle_no}<DownOutlined aria-hidden /></button>;
  const visitLinks = (row: Row) => batch && <VehicleVisitLinks vehicle={row} batch={batch} search={params} />;
  const vehicleTerm = vehicleSearch.trim().toLowerCase();
  const unlinkedIssues = kind === "vehicles" ? d.issues.filter(row => !row.vehicle_id && !row.is_closed).length : 0;
  const onlyWithIssues = params.get("activity") === "1";
  const hasIssues = (vehicle: Row) => Boolean(vehicleActivity?.get(vehicle.id)?.issues.length);
  const vehiclesWithIssues = vehicleActivity ? d.vehicles.filter(hasIssues).length : 0;
  const vehicleRows = kind === "vehicles" ? d.vehicles.filter(row =>
    (!vehicleTerm || [row.vehicle_no, row.fleet_no, row.model].some(value => String(value || "").toLowerCase().includes(vehicleTerm)))
    && (!onlyWithIssues || hasIssues(row))
    && (!only || incomplete(row) || (batch?.visit?.status !== "departed" && batch?.byVehicle.get(row.id)?.some(task => !task.done)))
  ) : [];
  const titleCols: Column[] = [
    {
      key: "vehicle_no",
      title: "车辆编号",
      render: vehicleRecordLink,
    },
    { key: "activity", title: "车辆问题",
      render: row => <VehicleActivityCell vehicleNo={row.vehicle_no} activity={vehicleActivity?.get(row.id)} closing={issueClosing} partyOptions={partyOptions}
        onSave={(description, newId, party) => addVehicleIssue(row.id, description, newId, party)} />,
    },
    ...(batch?.visit ? [{ key: "visit_tasks", title: batch.phase === "entry" ? "本批次进场" : "本批次撤场", render: visitLinks }] : []),
    { key: "fleet_no", title: "车号" },
    {
      key: "model",
      title: "型号",
      render: (r) => (
        <ModelCell
          value={r.model}
          types={types}
          onSave={(from, to) => save("vehicles", r, "model", from, to)}
        />
      ),
    },
    { key: "config_no", title: "配置号" },
    { key: "commissioning_note", title: "调车记录" },
    { key: "note", title: "备注" },
  ];
  const activeVehicle = vehicle && d.vehicles.find((v) => v.id === vehicle.id);
  const activeIssue = issue && d.issues.find((v) => v.id === issue.id);
  const issueScope = kind === "issues" ? params.get("vehicle") : null;
  const scopedVehicle = issueScope && d.vehicles.find(v => v.id === issueScope);
  const unlinked = issueScope === "unlinked";
  const partyFilter = params.get("party");
  const scopedIssues = kind === "issues" ? d.issues.filter(row => (!only || !row.is_closed) &&
    (!issueScope || (unlinked ? !row.vehicle_id : row.vehicle_id === issueScope))) : [];
  const issueVehicles = kind === "issues" ? d.vehicles.map(v => ({
    value: v.id, label: v.fleet_no ? `${v.vehicle_no} · ${v.fleet_no}` : v.vehicle_no,
  })) : [];
  const issueParty = (row: Row) => <EditableCell label="责任方" placeholder="未指定" type="select" saveOnSelect
    options={partyOptions} customOption={manualPartyOption} value={row.responsible_party ?? ""}
    onSave={(from, to) => save("issues", row, "responsible_party", from, to)} />;
  const issueStatus = (row: Row) =>
    <button type="button" className={`status-button ${row.is_closed ? "complete" : "missing"}`}
      aria-label={`${row.is_closed ? "重新打开" : "关闭"}问题：${row.description}`}
      onClick={() => void save("issues", row, "is_closed", row.is_closed, !row.is_closed)
        .catch((e) => message.error(e.message))}>
      {row.is_closed ? <><CheckOutlined aria-hidden />已关闭</> : "未关闭"}
    </button>;
  return (
    <>
      <header className="project-page-heading">
        <div className="project-identity">
          <div className="project-title-line">
            <h1>{project.name}</h1>
          </div>
          <div className="project-metadata">
            <span className={`project-state${project.is_closed ? " ended" : ""}`}>
              {project.is_closed ? "已结束" : "进行中"}
            </span>
            {project.customer && <span><AppstoreOutlined aria-hidden="true" />{project.customer}</span>}
            {project.contract_no && <span><FileTextOutlined aria-hidden="true" />合同号 {project.contract_no}</span>}
            <span><CarOutlined aria-hidden="true" />{d.vehicles.length} 台车辆</span>
            <ProjectPersonnel project={project} onSaved={projectSaved} />
            <ProjectVisas project={project} onSaved={projectSaved} compact />
          </div>
          {project.note?.trim() && <div className="project-header-note">
            <span>项目备注</span><p>{project.note}</p>
          </div>}
        </div>
        <div className="project-heading-actions">
          <Button
            aria-label="操作记录"
            title="操作记录"
            className="project-history-button"
            icon={<HistoryOutlined />}
            onClick={() => navigate(`/history?project_id=${id}`)}
          >
            <span className="project-history-label">操作记录</span>
          </Button>
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                { key: "history", className: "project-mobile-history", label: "操作记录", icon: <HistoryOutlined /> },
                {
                  key: "status",
                  label: project.is_closed ? "设为进行中" : "结束项目",
                },
                { key: "edit", label: "编辑项目信息" },
                { key: "visas", label: "签证情况" },
                { key: "export", label: "导出整个项目" },
                { key: "delete", label: "删除项目", danger: true },
              ],
              onClick: ({ key }) => {
                if (key === "history") navigate(`/history?project_id=${id}`);
                if (key === "export") download(`${base}/export.xlsx`);
                if (key === "status")
                  void patch(base, {
                    is_closed: {
                      from: project.is_closed,
                      to: !project.is_closed,
                    },
                  })
                    .then(() => refresh(true))
                    .catch((e) => message.error(e.message));
                if (key === "edit") setEditingProject(true);
                if (key === "visas") setEditingVisas(true);
                if (key === "delete")
                  Modal.confirm({
                    title: "删除整个项目？",
                    content: "项目会移入回收站，30 天内可从「项目总览 → 回收站」恢复。",
                    okText: "删除项目",
                    okButtonProps: { danger: true },
                    cancelText: "取消",
                    onOk: async () => {
                      await remove(base);
                      navigate("/");
                    },
                  });
              },
            }}
          >
            <Button aria-label="项目更多操作" title="项目更多操作" icon={<MoreOutlined />} />
          </Dropdown>
        </div>
      </header>
      {project.is_closed && (
        <Alert
          message="这个项目已结束，不再计入首页缺口。记录仍可查看和编辑。"
          type="info"
          showIcon
        />
      )}
      {error && <Alert type="warning" message={error} />}
      <section className="surface project-surface" data-view={kind}>
        <nav className="project-sections" aria-label="项目内容">
          {projectSections.map(({ key, label, Icon }) => {
            const count = key === "plan" ? 0 : d[key].length;
            const query = only && key !== "plan" ? "?pending=1" : "";
            return (
              <Link key={key} aria-current={kind === key ? "page" : undefined} to={`${base}/${key}${query}`}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
                {!!count && <small>{count}</small>}
              </Link>
            );
          })}
        </nav>
        {kind === "vehicles" && <SiteVisits key={id} snapshot={{ ...d, files: namedFiles }} projectId={id} onRefresh={() => refresh(true)} />}
        {kind === "plan" && <ProjectOutline key={id} data={d} files={namedFiles} onSave={save} onMark={setMark} onRefresh={() => refresh(true)} />}
        {kind === "vehicles" && (
          <>
            <div className="vehicle-ledger-tools">
              <h2>车辆台账 <small>{vehicleRows.length} 台</small></h2>
              <Input allowClear value={vehicleSearch} aria-label="搜索车辆" placeholder="搜索车辆编号、车号或型号"
                prefix={<SearchOutlined />} onChange={event => setVehicleSearch(event.target.value)} />
              <Button aria-pressed={only} type={only ? "primary" : "default"}
                onClick={() => setOnly(!only)}>只看待办</Button>
              <VehicleBatchModel key={id} projectId={id} rows={vehicleRows} vehicles={d.vehicles}
                types={types} onRefresh={() => refresh(true)} />
              <Button type="text" aria-expanded={vehicleTools} aria-controls="vehicle-tools"
                onClick={() => setVehicleTools(open => !open)}>车辆工具 <DownOutlined /></Button>
            </div>
            {(vehiclesWithIssues > 0 || onlyWithIssues || unlinkedIssues > 0) && <div className="vehicle-activity-tools">
              {(vehiclesWithIssues > 0 || onlyWithIssues) && <Button size="small" aria-pressed={onlyWithIssues}
                type={onlyWithIssues ? "primary" : "default"} onClick={() => setParams(current => {
                  const next = new URLSearchParams(current);
                  if (onlyWithIssues) next.delete("activity"); else next.set("activity", "1");
                  return next;
                })}>有问题 · {vehiclesWithIssues} 台</Button>}
              {unlinkedIssues > 0 && <Link to={`${base}/issues?vehicle=unlinked&pending=1`}>
                未关联车辆的待处理问题 · {unlinkedIssues} 项</Link>}
            </div>}
            {vehicleTools && <div id="vehicle-tools" className="vehicle-extra-tools">
              <Button onClick={() => setManageSteps(true)}>管理逐车事务</Button>
              <ImportExcel label="导入车辆台账" path={`${base}/import/vehicles`} onDone={() => void refresh(true)} />
              <Button onClick={() => download(`${base}/export.xlsx?kind=vehicles`)}>导出车辆台账</Button>
              <ImportExcel label="导入生命周期表" path={`${base}/import/lifecycle`} onDone={() => void refresh(true)} />
              <Button onClick={() => download(`${base}/lifecycle.xlsx`)}>导出生命周期表</Button>
            </div>}
            <EditableGrid
              rows={vehicleRows}
              mobileSummaryField="activity"
              mobileOverview={{
                render: row => <div className="vehicle-mobile-overview"><div>{vehicleRecordLink(row)}
                  {row.model && <small>{row.model}</small>}</div>{batch?.visit && visitLinks(row)}</div>,
                detailsLabel: "车辆资料与环节",
                hiddenFields: ["vehicle_no", "visit_tasks"],
              }}
              columns={[
                ...titleCols,
                ...d.steps.map((s) => ({
                  key: s.id,
                  mobileCompact: true,
                  title: s.name,
                  render: (v: Row) => {
                    const mark = hasMark(v.id, s.id);
                    return (
                      <CheckButton
                        checked={!!mark}
                        label={`${v.vehicle_no} ${s.name}`}
                        by={mark?.done_by_name || personName(mark?.done_by)}
                        date={mark?.done_at}
                        onChange={(done) => setMark(v.id, s.id, done)}
                      />
                    );
                  },
                })),
              ]}
              onSave={(r, k, f, t) => save("vehicles", r, k, f, t)}
              onDelete={(r) => void del("vehicles", r)}
              onAdd={(name, newId) =>
                add("vehicles", { vehicle_no: name }, newId)
              }
              addPlaceholder="输入车辆编号，按回车新增一台车"
              empty={
                vehicleTerm || onlyWithIssues ? "没有匹配的车辆" : only ? "当前没有待办车辆" : "还没有车辆，从下方输入编号添加"
              }
            />
            {d.steps.length > 0 && <div className="bulk-actions">
              <span>整列打勾</span>
              {d.steps.map((s) => (
                <Button
                  size="small"
                  key={s.id}
                  onClick={() => {
                    const count = d.vehicles.filter(
                      (v) => !hasMark(v.id, s.id),
                    ).length;
                    Modal.confirm({
                      title: `将「${s.name}」整列标为完成？`,
                      content: `影响 ${count} 台尚未完成该环节的车辆。`,
                      okText: "确认完成",
                      cancelText: "取消",
                      onOk: async () => {
                        await put(`${base}/steps/${s.id}/all`, { done: true });
                        await refresh(true);
                      },
                    });
                  }}
                >
                  {s.name}
                </Button>
              ))}
            </div>}
          </>
        )}
        {kind === "vehicles" && d.steps.length > 0 && <div className="requirement-links">
          <span className="muted">环节要点与资料</span>
          {d.steps.map(s => <RequirementDetails key={s.id} row={s} documents={d.documents.filter(doc => doc.step_id === s.id)} files={namedFiles} vehicles={d.vehicles} projectId={id} onRefresh={() => void refresh(true)} />)}
        </div>}
        {kind === "issues" && (
          <>
            <Toolbar only={only} setOnly={setOnly} onlyLabel="只看未关闭" exportPath={`${base}/export.xlsx?kind=issues`}
              filters={<IssuePartyFilter rows={scopedIssues} value={partyFilter} onChange={party => setParams(current => {
                const next = new URLSearchParams(current);
                if (party === null) next.delete("party"); else next.set("party", party);
                return next;
              })} />}
              onRefresh={() => void refresh(true)} />
            {issueScope && <div className="issue-scope">
              <h2>{unlinked ? "未关联车辆的问题" : scopedVehicle ? `${scopedVehicle.vehicle_no} 的问题` : "这台车辆已移除"}</h2>
              <Link to={`${base}/issues`}>查看全部问题</Link>
            </div>}
            {(!issueScope || scopedVehicle) && <IssueQuickEntry key={`${id}:${issueScope || ""}`} vehicles={issueVehicles}
              vehicleId={scopedVehicle ? scopedVehicle.id : undefined} partyOptions={partyOptions} defaultParty={partyFilter}
              onAdd={(description, newId, vehicleId, party) => add("issues", { description, vehicle_id: vehicleId, responsible_party: party }, newId)} />}
            <EditableGrid
              rows={scopedIssues.filter(row => matchesIssueParty(row, partyFilter))}
              mobileOverview={{
                render: row => <div className="issue-mobile-overview">
                  <EditableCell label="问题描述" value={row.description} onSave={(from, to) => save("issues", row, "description", from, to)} />
                  {issueStatus(row)}
                  <div className="issue-mobile-party"><span>责任方</span>{issueParty(row)}</div>
                  {row.vehicle_id && <small><CarOutlined aria-hidden />{issueVehicles.find(v => v.value === row.vehicle_id)?.label || "已移除车辆"}</small>}
                </div>,
                detailsLabel: "处理结果与附件",
                hiddenFields: ["description", "is_closed", "responsible_party"],
              }}
              columns={[
                { key: "description", title: "问题描述", wide: true },
                {
                  key: "vehicle_id",
                  title: "关联车辆",
                  render: r => <EditableCell label="关联车辆" placeholder="选择车辆" value={r.vehicle_id} type="select"
                    options={[{ value: "", label: "不关联" }, ...issueVehicles]}
                    onSave={(from, to) => save("issues", r, "vehicle_id", from, to)} />,
                },
                { key: "responsible_party", title: "责任方", render: issueParty },
                { key: "is_closed", title: "状态", render: issueStatus },
                { key: "resolution", title: "处理结果" },
                {
                  key: "created_by",
                  title: "上报人 / 时间",
                  render: (r) => (
                    <div className="byline">
                      <Person
                        name={r.created_by_name || personName(r.created_by)}
                      />
                      <small>{dateText(r.created_at)}</small>
                    </div>
                  ),
                },
                {
                  key: "files",
                  title: "附件",
                  render: (r) => (
                    <Button type="text" onClick={() => setIssue(r)}>
                      {fileFor(r.id).length
                        ? `${fileFor(r.id).length} 个附件`
                        : "添加附件"}
                    </Button>
                  ),
                },
              ]}
              onSave={(r, k, f, t) => save("issues", r, k, f, t)}
              onDelete={(r) => void del("issues", r)}
              empty={partyFilter !== null ? "当前筛选下没有问题" : issueScope ? (only ? "当前范围暂无未关问题" : "当前范围暂无问题") : (only ? "所有问题都已关闭" : "暂无问题，遇到情况随手记一条")}
            />
          </>
        )}
        {kind === "documents" && <ProjectDocuments key={id} snapshot={d} files={namedFiles} only={only}
          onOnlyChange={setOnly}
          onSave={(row, field, from, to) => save("documents", row, field, from, to)}
          onAdd={(name, newId) => add("documents", { name }, newId)}
          onDelete={row => del("documents", row)}
          onRefresh={() => refresh(true)}
        />}
        {kind === "items" && <SiteItems snapshot={d} projectId={id} only={only} onRefresh={() => refresh(true)}
          listTools={<Toolbar only={only} setOnly={setOnly} onlyLabel="只看待到货"
            exportPath={`${base}/export.xlsx?kind=items`} importPath={`${base}/import/items`} onRefresh={() => void refresh(true)} />} />}
      </section>
      <div className="page-footnote">
        <span className="sync-dot" />
        自动保存 · 同步团队的修改
      </div>
      <Modal title="项目信息" open={editingProject} onCancel={closeProjectEditor} width={520} destroyOnClose
        footer={<Button type="primary" onClick={closeProjectEditor}>完成</Button>}>
        <div className="project-edit-fields" ref={projectEditor}>
          {Object.entries(projectFields).map(([field, label]) => <div key={field}>
            <label>{label}</label>
            <EditableCell label={label} type={field === "note" ? "textarea" : "text"} value={project[field]}
              onSave={(from, to) => saveProjectField(field, from, to)} />
          </div>)}
          <ProjectPersonnel project={project} onSaved={projectSaved} />
          <ProjectVisas project={project} onSaved={projectSaved} />
          <ProjectAmount project={project} onSaved={projectSaved} />
          <ProjectAcceptanceDate project={project} onSaved={projectSaved} />
        </div>
      </Modal>
      {editingVisas && <ProjectVisaEditor key={project.id} project={project} onSaved={projectSaved}
        onClose={() => setEditingVisas(false)} />}
      <Drawer
        title="逐车事务"
        open={manageSteps}
        onClose={() => setManageSteps(false)}
        width={480}
      >
        <p className="muted">逐车事务与事务页共用执行进度。拖动行可调整顺序。</p>
        <EditableGrid
          rows={d.steps}
          columns={[{ key: "name", title: "事务名称" }]}
          onSave={(r, k, f, t) => save("steps", r, k, f, t)}
          onDelete={(r) =>
            Modal.confirm({
              title: `删除「${r.name}」？`,
              content: `该环节已有 ${d.marks.filter((m) => m.step_id === r.id).length} 个勾，删除后一起移除。`,
              okText: "删除",
              cancelText: "取消",
              onOk: () => del("steps", r),
            })
          }
          onAdd={(name, newId) => add("steps", { name }, newId)}
          onReorder={(f, t) => void reorder("steps", d.steps, f, t)}
        />
      </Drawer>
      <Drawer
        title={
          activeVehicle ? `${activeVehicle.vehicle_no} · 车辆记录` : "车辆记录"
        }
        open={!!activeVehicle}
        onClose={() => setVehicle(undefined)}
        width={900}
      >
        {activeVehicle && (
          <>
            <div className="vehicle-info">
              <label>车辆编号</label>
              <EditableCell
                label="车辆编号"
                value={activeVehicle.vehicle_no}
                onSave={(f, t) =>
                  save("vehicles", activeVehicle, "vehicle_no", f, t)
                }
              />
            </div>
            <VehicleIssues activity={vehicleActivity?.get(activeVehicle.id)} closing={issueClosing}
              issuePath={`${base}/issues?vehicle=${encodeURIComponent(activeVehicle.id)}`} onNavigate={() => setVehicle(undefined)}>
              <VehicleIssueEntry key={activeVehicle.id} vehicleNo={activeVehicle.vehicle_no} partyOptions={partyOptions}
                onSave={(description, newId, party) => addVehicleIssue(activeVehicle.id, description, newId, party)} />
            </VehicleIssues>
            <h3 className="vehicle-record-heading">车辆记录</h3>
            <p className="muted">
              故障、维修、保养和检查，按真实发生情况留一条记录。
            </p>
            <EditableGrid
              rows={vehicleActivity?.get(activeVehicle.id)?.records || []}
              columns={[
                {
                  key: "category",
                  title: "分类",
                  type: "select",
                  options: ["故障", "维修", "保养", "检查", "其他"].map(
                    (x) => ({ value: x, label: x }),
                  ),
                },
                { key: "content", title: "变更内容", wide: true },
                { key: "recorded_by_name", title: "记录人" },
                { key: "recorded_on", title: "记录时间" },
              ]}
              onSave={(r, k, f, t) => save("vehicle-records", r, k, f, t)}
              onDelete={(r) => void del("vehicle-records", r)}
              onAdd={(content, newId) =>
                add(
                  "vehicle-records",
                  {
                    vehicle_id: activeVehicle.id,
                    category: "其他",
                    content,
                    recorded_by_name: user.display_name,
                    recorded_on: new Date().toLocaleDateString("sv-SE"),
                  },
                  newId,
                )
              }
              addPlaceholder="输入变更内容，按回车添加记录"
            />
          </>
        )}
      </Drawer>
      <Drawer
        title="问题附件"
        open={!!activeIssue}
        onClose={() => setIssue(undefined)}
        width={620}
      >
        {activeIssue && (
          <>
            <h3>{activeIssue.description}</h3>
            <p className="muted">
              现场照片、质量问题反馈单、扫描件或 Word 文件。
            </p>
            <FileArea
              projectId={id}
              ownerKind="issue"
              ownerId={activeIssue.id}
              files={fileFor(activeIssue.id)}
              onRefresh={() => void refresh(true)}
            />
          </>
        )}
      </Drawer>
    </>
  );
}
function IssueQuickEntry({ vehicles, vehicleId, partyOptions, defaultParty, onAdd }: {
  vehicles: { value: string; label: string }[];
  vehicleId?: string;
  partyOptions: IssuePartyOption[];
  defaultParty: string | null;
  onAdd: (description: string, newId: string, vehicleId: string | null, party: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string>();
  const [chosenParty, setChosenParty] = useState<IssuePartyDraft>();
  const party = chosenParty ?? {manual: false, value: defaultParty ?? ""};
  return <div className="issue-quick">
    <div className="issue-quick-selects">
      {!vehicleId && vehicles.length > 0 && <Select
        aria-label="上报问题关联车辆" placeholder="关联车辆（可选）" allowClear showSearch optionFilterProp="label"
        value={selected} options={vehicles} onChange={setSelected}
      />}
      <IssuePartyField value={party} options={partyOptions} onChange={setChosenParty} />
    </div>
    <AddRow placeholder="遇到什么问题？写一句话，回车上报" onAdd={async (description, newId) => {
      await onAdd(description, newId, vehicleId || selected || null, issuePartyValue(party));
      setChosenParty(current => current === chosenParty ? undefined : current);
      setSelected(current => current === selected ? undefined : current);
    }} />
  </div>;
}

function ModelCell({
  value,
  types,
  onSave,
}: {
  value: string;
  types: Row[];
  onSave: (f: any, t: any) => Promise<any>;
}) {
  return (
    <div>
      <EditableCell value={value} label="型号" onSave={onSave} />
      {types.filter((t) => t.is_enabled).length > 0 && (
        <Select
          className="model-picker"
          size="small"
          value={undefined}
          placeholder="从车型库选择"
          options={types
            .filter((t) => t.is_enabled)
            .map((t) => ({ value: t.name, label: t.name }))}
          onChange={(v) =>
            void onSave(value, v).catch((e) => message.error(e.message))
          }
        />
      )}
    </div>
  );
}
