import { useEffect, useState } from "react";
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
  Tag,
  Tooltip,
  message,
} from "antd";
import {
  ArrowLeftOutlined,
  PlusOutlined,
  HistoryOutlined,
  MoreOutlined,
  DownOutlined,
  CheckOutlined,
  DeleteOutlined,
} from "@ant-design/icons";
import { api, download } from "../api/client";
import { patch, post, put, remove } from "../api/client";
import {
  kinds,
  labels,
  list,
  uuid,
  dateText,
  type Kind,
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
  PageTitle,
  Toolbar,
} from "../components/Shared";
import Person from "../components/Person";
import RequirementDetails from "../components/RequirementDetails";
import SiteItems from "../components/SiteItems";
import ProjectOutline from "../components/ProjectOutline";
import SiteVisits from "../components/SiteVisits";
export default function ProjectPage({ user }: { user: User }) {
  const { id = "", tab = "plan" } = useParams();
  const kind = tab === "plan" || tab === "visits" ? tab : (kinds.includes(tab as Kind) ? tab : "vehicles") as Kind;
  const [params, setParams] = useSearchParams();
  const only = params.get("pending") === "1";
  const { data, refresh, loading, error } = useSnapshot<Snapshot>(
    `/projects/${id}`,
  );
  const [vehicle, setVehicle] = useState<Row>(),
    [issue, setIssue] = useState<Row>(),
    [types, setTypes] = useState<Row[]>([]),
    [manageSteps, setManageSteps] = useState(false),
    [extraStages, setExtraStages] = useState<string[]>([]),
    [addingStage, setAddingStage] = useState(false),
    [stageName, setStageName] = useState("");
  const navigate = useNavigate();
  useEffect(() => {
    void api("/vehicle-types")
      .then((x) => setTypes(list(x)))
      .catch(() => {});
  }, []);
  useEffect(() => {
    setVehicle(undefined);
    setIssue(undefined);
  }, [id]);
  if (loading || !data) return <Loading error={error} />;
  const d = data;
  const personName = (value: string) =>
    d.users?.find((u) => u.id === value)?.display_name || "同事";
  const project = d.project;
  const base = `/projects/${id}`;
  const save = async (k: string, row: Row, key: string, from: any, to: any) => {
    if (key === "vehicle_id" && to === "") to = null;
    await patch(`${base}/${k}/${row.id}`, { [key]: { from, to } });
    await refresh(true);
  };
  const add = async (k: string, values: any, newId?: string) => {
    await post(`${base}/${k}`, { id: newId || uuid(), ...values });
    await refresh(true);
  };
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
  const titleCols: Column[] = [
    {
      key: "vehicle_no",
      title: "车辆编号",
      render: (r) => (
        <button
          className="link-button vehicle-link"
          onClick={() => setVehicle(r)}
        >
          {r.vehicle_no}
          <DownOutlined />
        </button>
      ),
    },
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
  const stageNames = [
    ...new Set([...d.work.map((r) => r.stage || "未分组"), ...extraStages]),
  ];
  const activeVehicle = vehicle && d.vehicles.find((v) => v.id === vehicle.id);
  const activeIssue = issue && d.issues.find((v) => v.id === issue.id);
  return (
    <>
      <div className="project-page-heading">
      <Link className="back-link" to="/">
        <ArrowLeftOutlined />
        返回项目总览
      </Link>
      <PageTitle
        eyebrow={project.contract_no || "项目工作区"}
        title={project.name}
        description={`${project.customer || "客户待填写"} · ${d.vehicles.length} 台车辆`}
        actions={
          <>
            <Button
              icon={<HistoryOutlined />}
              onClick={() => navigate(`/history?project_id=${id}`)}
            >
              操作记录
            </Button>
            <Dropdown
              menu={{
                items: [
                  {
                    key: "status",
                    label: project.is_closed ? "设为进行中" : "结束项目",
                  },
                  { key: "edit", label: "编辑项目信息" },
                  { key: "export", label: "导出整个项目" },
                  ...(user.role === "admin"
                    ? [{ key: "delete", label: "删除项目", danger: true }]
                    : []),
                ],
                onClick: ({ key }) => {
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
                  if (key === "edit") {
                    Modal.info({
                      title: "项目信息",
                      width: 520,
                      content: (
                        <div className="project-edit-fields">
                          {["name", "customer", "contract_no", "note"].map(
                            (k) => (
                              <div key={k}>
                                <label>
                                  {
                                    (
                                      {
                                        name: "项目名称",
                                        customer: "客户",
                                        contract_no: "合同号",
                                        note: "备注",
                                      } as any
                                    )[k]
                                  }
                                </label>
                                <EditableCell
                                  label={k}
                                  value={project[k]}
                                  onSave={async (from, to) => {
                                    await patch(base, { [k]: { from, to } });
                                    await refresh(true);
                                  }}
                                />
                              </div>
                            ),
                          )}
                        </div>
                      ),
                      okText: "完成",
                    });
                  }
                  if (key === "delete")
                    Modal.confirm({
                      title: "删除整个项目？",
                      content: "项目会移入回收站，30 天内可恢复。",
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
              <Button aria-label="项目更多操作" icon={<MoreOutlined />} />
            </Dropdown>
          </>
        }
      />
      </div>
      {project.is_closed && (
        <Alert
          message="这个项目已结束，不再计入首页缺口。记录仍可查看和编辑。"
          type="info"
          showIcon
        />
      )}
      {error && <Alert type="warning" message={error} />}
      <section className="surface project-surface">
        <nav className="project-tabs" aria-label="项目内容">
          <Link className={kind === "plan" ? "active" : ""} aria-current={kind === "plan" ? "page" : undefined} to={`/projects/${id}/plan`}>事务</Link>
          <Link className={kind === "visits" ? "active" : ""} aria-current={kind === "visits" ? "page" : undefined} to={`/projects/${id}/visits`}>进退场<span>{d.site_visits?.length || 0}</span></Link>
          {kinds.map((k) => (
            <Link
              key={k}
              className={kind === k ? "active" : ""}
              aria-current={kind === k ? "page" : undefined}
              to={`/projects/${id}/${k}${only ? "?pending=1" : ""}`}
            >
              {labels[k]}
              <span>{d[k].length}</span>
            </Link>
          ))}
        </nav>
        {kind !== "plan" && kind !== "visits" && <Toolbar
          only={only}
          setOnly={(v) => setParams(v ? { pending: "1" } : {})}
          exportPath={`${base}/export.xlsx?kind=${kind}`}
          importPath={kind === "issues" ? undefined : `${base}/import/${kind}`}
          onRefresh={() => void refresh(true)}
          extra={
            kind === "vehicles" ? (
              <Dropdown
                menu={{
                  items: [
                    { key: "manage", label: "管理车辆环节" },
                    { key: "export", label: "导出生命周期表" },
                  ],
                  onClick: ({ key }) =>
                    key === "manage"
                      ? setManageSteps(true)
                      : download(`${base}/lifecycle.xlsx`),
                }}
              >
                <Button>
                  车辆工具 <DownOutlined />
                </Button>
              </Dropdown>
            ) : undefined
          }
        />}
        {kind === "plan" && <ProjectOutline key={id} data={d} files={namedFiles} onSave={save} onMark={setMark} onRefresh={() => void refresh(true)} />}
        {kind === "visits" && <SiteVisits key={id} snapshot={{ ...d, files: namedFiles }} projectId={id} onRefresh={() => refresh(true)} />}
        {kind === "vehicles" && (
          <>
            <div className="section-hint">
              点击车辆编号查看记录；点环节打勾，点其他格子直接修改。
              <ImportExcel
                label="导入生命周期表"
                path={`${base}/import/lifecycle`}
                onDone={() => void refresh(true)}
              />
            </div>
            <EditableGrid
              rows={d.vehicles.filter((v) => !only || incomplete(v))}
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
                only ? "所有车辆环节都已完成" : "还没有车辆，从下方输入编号添加"
              }
            />
            <div className="bulk-actions">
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
            </div>
          </>
        )}
        {kind === "vehicles" && d.steps.length > 0 && <div className="requirement-links">
          <span className="muted">环节要点与资料</span>
          {d.steps.map(s => <RequirementDetails key={s.id} row={s} documents={d.documents.filter(doc => doc.step_id === s.id)} files={namedFiles} vehicles={d.vehicles} projectId={id} onRefresh={() => void refresh(true)} />)}
        </div>}
        {kind === "work" && (
          <div className="work-groups">
            {stageNames.map((stage) => {
              const rows = d.work.filter(
                (r) => (r.stage || "未分组") === stage,
              );
              return (
                <section className="work-group" key={stage}>
                  <div className="group-title">
                    <EditableCell
                      label="阶段名称"
                      value={stage}
                      onSave={async (_, to) => {
                        if (rows.length) {
                          await post(`${base}/work-stages/rename`, { from: stage, to });
                          setExtraStages((x) => x.filter((s) => s !== stage));
                          await refresh(true);
                        } else {
                          setExtraStages(x => x.map(s => s === stage ? to : s));
                        }
                      }}
                    />
                    <Tag>
                      {rows.filter((r) => r.done).length} / {rows.length} 项完成
                    </Tag>
                  </div>
                  <EditableGrid
                    rows={rows.filter((r) => !only || !r.done)}
                    columns={[
                      { key: "name", title: "工作内容", wide: true },
                      { key: "requirements", title: "检查与资料", render: (r) => <RequirementDetails compact row={r} documents={d.documents.filter(doc => doc.work_id === r.id)} files={namedFiles} vehicles={d.vehicles} projectId={id} onRefresh={() => void refresh(true)} /> },
                      { key: "note", title: "备注" },
                      {
                        key: "done_by",
                        title: "完成人",
                        render: (r) =>
                          r.done ? (
                            <Tooltip title={dateText(r.done_at)}>
                              <span>
                                <Person
                                  name={r.done_by_name || personName(r.done_by)}
                                />
                              </span>
                            </Tooltip>
                          ) : (
                            <span className="muted">—</span>
                          ),
                      },
                    ]}
                    rowPrefix={(r) => (
                      <CheckButton
                        checked={r.done}
                        label={`完成 ${r.name}`}
                        by={r.done_by_name || personName(r.done_by)}
                        date={r.done_at}
                        onChange={(v) => save("work", r, "done", r.done, v)}
                      />
                    )}
                    onSave={(r, k, f, t) => save("work", r, k, f, t)}
                    onDelete={(r) => void del("work", r)}
                    onAdd={(name, newId) => add("work", { name, stage }, newId)}
                    addPlaceholder="输入工作内容，按回车添加"
                    onReorder={(f, t) => void reorder("work", d.work, f, t)}
                    empty="这一阶段没有未完成的工作"
                  />
                </section>
              );
            })}
            {!stageNames.length && (
              <div className="inline-empty">
                先添加一个阶段，再把要做的工作写下来。
              </div>
            )}
            <div className="new-stage">
              {addingStage ? (
                <Input
                  autoFocus
                  placeholder="阶段名称，回车确认"
                  value={stageName}
                  onChange={(e) => setStageName(e.target.value)}
                  onPressEnter={() => {
                    if (stageName.trim()) {
                      setExtraStages((x) => [...x, stageName.trim()]);
                      setStageName("");
                      setAddingStage(false);
                    }
                  }}
                />
              ) : (
                <Button
                  type="dashed"
                  icon={<PlusOutlined />}
                  onClick={() => setAddingStage(true)}
                >
                  新增阶段
                </Button>
              )}
            </div>
          </div>
        )}
        {kind === "issues" && (
          <>
            <div className="issue-quick">
              <AddRow
                placeholder="遇到什么问题？写一句话，回车上报"
                onAdd={(description, newId) =>
                  add("issues", { description }, newId)
                }
              />
            </div>
            <EditableGrid
              rows={d.issues.filter((r) => !only || !r.is_closed)}
              columns={[
                { key: "description", title: "问题描述", wide: true },
                {
                  key: "vehicle_id",
                  title: "关联车辆",
                  type: "select",
                  options: [
                    { value: "", label: "不关联" },
                    ...d.vehicles.map((v) => ({
                      value: v.id,
                      label: v.vehicle_no,
                    })),
                  ],
                },
                {
                  key: "is_closed",
                  title: "状态",
                  render: (r) => (
                    <button
                      className={`status-button ${r.is_closed ? "complete" : "missing"}`}
                      onClick={() =>
                        void save(
                          "issues",
                          r,
                          "is_closed",
                          r.is_closed,
                          !r.is_closed,
                        ).catch((e) => message.error(e.message))
                      }
                    >
                      {r.is_closed ? (
                        <>
                          <CheckOutlined />
                          已关
                        </>
                      ) : (
                        "没关"
                      )}
                    </button>
                  ),
                },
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
              empty={only ? "所有问题都已关闭" : "暂无问题，遇到情况随手记一条"}
            />
          </>
        )}
        {kind === "documents" && (
          <div className="documents-content">
            {!!d.site_visits?.length && <p className="muted">车辆参数、调度与地图备份，以及历次点检照片，按批次保存在 <Link to={`${base}/visits`}>进退场记录</Link> 中。</p>}
            <h3>
              要交的资料{" "}
              <span className="count-label">{d.documents.length}</span>
            </h3>
            {d.documents
              .filter((r) => !only || (r.required !== false && !fileFor(r.id).length))
              .map((r) => (
                <article className="document-row" key={r.id}>
                  <div className="document-heading">
                    <span
                      className={`document-status ${fileFor(r.id).length ? "complete" : "missing"}`}
                    >
                      {fileFor(r.id).length ? (
                        <>
                          <CheckOutlined />
                          已交
                        </>
                      ) : (
                        "没交"
                      )}
                    </span>
                    <EditableCell
                      label="资料名称"
                      value={r.name}
                      onSave={(f, t) => save("documents", r, "name", f, t)}
                    />
                    <Button
                      type="text"
                      icon={<DeleteOutlined />}
                      aria-label="删除资料要求"
                      onClick={() => void del("documents", r)}
                    />
                  </div>
                  <div className="document-context">
                    {r.chapter && <span>{r.number} · {r.chapter}</span>}
                    <Tag>{r.required === false ? "选交" : "必交"}</Tag>
                    {r.step_id && <Tag>车辆环节：{d.steps.find(s => s.id === r.step_id)?.name || '原环节'}</Tag>}
                    {r.work_id && <Tag>工作：{d.work.find(w => w.id === r.work_id)?.name || '原工作'}</Tag>}
                    {r.code && <span>资料编号 {r.code}</span>}
                    {r.template_no && <span>模板编号 {r.template_no}</span>}
                  </div>
                  <EditableCell
                    label="资料备注"
                    value={r.note}
                    onSave={(f, t) => save("documents", r, "note", f, t)}
                  />
                  <FileArea
                    compact
                    projectId={id}
                    ownerKind="document"
                    ownerId={r.id}
                    files={fileFor(r.id)}
                    onRefresh={() => void refresh(true)}
                  />
                </article>
              ))}
            {only && d.documents.every((r) => r.required === false || fileFor(r.id).length > 0) && (
              <div className="inline-empty">所有资料都交齐了</div>
            )}
            <AddRow
              placeholder="输入资料名称，按回车添加要求"
              onAdd={(name, newId) => add("documents", { name }, newId)}
            />
            <div className="other-files">
              <h3>其他文件</h3>
              <p className="muted">
                现场照片、参考材料，以及清单以外需要留下的文件。
              </p>
              <FileArea
                projectId={id}
                ownerKind="other"
                files={namedFiles.filter((f) => f.owner_kind === "other")}
                onRefresh={() => void refresh(true)}
              />
            </div>
          </div>
        )}
        {kind === "items" && <SiteItems snapshot={d} projectId={id} only={only} onRefresh={() => refresh(true)} />}
      </section>
      <div className="page-footnote">
        <span className="sync-dot" />
        自动保存 · 同步团队的修改
      </div>
      <Drawer
        title="车辆环节"
        open={manageSteps}
        onClose={() => setManageSteps(false)}
        width={480}
      >
        <p className="muted">环节只影响当前项目。拖动行可调整顺序。</p>
        <EditableGrid
          rows={d.steps}
          columns={[{ key: "name", title: "环节名称" }]}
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
            <p className="muted">
              故障、维修、保养和检查，按真实发生情况留一条记录。
            </p>
            <EditableGrid
              rows={d.vehicle_records.filter(
                (r) => r.vehicle_id === activeVehicle.id,
              )}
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
