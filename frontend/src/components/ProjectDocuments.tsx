import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Drawer, Input } from "antd";
import {
  CheckCircleOutlined, DownOutlined, DownloadOutlined, FileTextOutlined,
  PaperClipOutlined, RightOutlined, SearchOutlined, SettingOutlined,
} from "@ant-design/icons";
import { download, filePreviewHref } from "../api/client";
import type { Row, Snapshot } from "../api/types";
import { AddRow, EditableCell } from "./EditableGrid";
import { DocumentUploadButton, FileArea, ImportExcel } from "./Shared";
import DocumentResources from "./DocumentResources";
import { collectDocumentFiles } from "./documentFiles";
import { transactionCategory } from "./projectOutlineModel";
import "./project-documents.css";

type Props = {
  snapshot: Snapshot;
  files: Row[];
  only: boolean;
  onOnlyChange: (value: boolean) => void;
  onSave: (row: Row, field: string, from: string, to: string) => Promise<void>;
  onAdd: (name: string, id: string) => Promise<void>;
  onDelete: (row: Row) => Promise<void>;
  onRefresh: () => Promise<unknown>;
};
type View = "list" | "resources" | "other";
type Status = "all" | "pending" | "submitted";

function documentGroups(snapshot: Snapshot, submissions: Map<string, Row[]>) {
  const work = new Map(snapshot.work.map(row => [row.id, row]));
  const steps = new Map(snapshot.steps.map(row => [row.id, row]));
  const vehicles = new Map(snapshot.vehicles.map(row => [row.id, row.vehicle_no]));
  const groups = new Map<string, { key: string; title: string; category: string; rows: ReturnType<typeof entry>[] }>();
  function entry(doc: Row) {
    const vehicle = vehicles.get(doc.vehicle_id);
    const suffix = vehicle && ` · ${vehicle}`;
    const name = suffix && doc.name.endsWith(suffix) ? doc.name.slice(0, -suffix.length) : doc.name;
    const attachments = submissions.get(doc.id) || [];
    return {
      doc, name, attachments,
      scope: vehicle || (doc.vehicle_id ? "关联车辆" : "整个项目"),
      pending: !attachments.length && doc.required !== false,
    };
  }
  for (const doc of snapshot.documents) {
    if (doc.deleted_at) continue;
    const kind = doc.work_id ? "work" : "step";
    const ownerId = doc.work_id || doc.step_id;
    const owner = (kind === "work" ? work : steps).get(ownerId);
    const key = ownerId ? `${kind}:${ownerId}` : `chapter:${doc.chapter || ""}`;
    let group = groups.get(key);
    if (!group) {
      const category = owner ? transactionCategory(owner, kind) : "";
      const title = owner?.name || doc.chapter || (ownerId ? "原事务资料" : "项目补充资料");
      group = { key, title, category: category === title ? "" : category, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(entry(doc));
  }
  return [...groups.values()];
}

export default function ProjectDocuments({ snapshot, files, only, onOnlyChange, onSave, onAdd, onDelete, onRefresh }: Props) {
  const [view, setView] = useState<View>("list");
  const [query, setQuery] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [showSubmitted, setShowSubmitted] = useState(false);
  const [manage, setManage] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [fold, setFold] = useState<{ filter: string; open: Map<string, boolean> }>();
  const [otherQuery, setOtherQuery] = useState("");
  const status: Status = only ? "pending" : showSubmitted ? "submitted" : "all";
  const base = `/projects/${snapshot.project.id}`;
  const ledger = useMemo(() => collectDocumentFiles(snapshot, files), [snapshot, files]);
  const groups = useMemo(() => documentGroups(snapshot, ledger.submissions), [snapshot, ledger]);
  const all = groups.flatMap(group => group.rows);
  const required = all.filter(row => row.doc.required !== false);
  const pending = required.filter(row => row.pending).length;
  const term = query.trim().toLowerCase();
  const scopedGroups = groups.map(group => ({
    ...group,
    rows: group.rows.filter(({ doc, scope, attachments }) =>
      (!vehicle || (vehicle === "project" ? !doc.vehicle_id : doc.vehicle_id === vehicle)) &&
      (!term || [doc.name, doc.code, doc.template_no, doc.number, doc.note, scope, group.title,
        group.category, ...attachments.map(file => file.filename)].join(" ").toLowerCase().includes(term))
    ),
  }));
  const scoped = scopedGroups.flatMap(group => group.rows);
  const shown = scopedGroups.map(group => ({
    ...group,
    rows: group.rows.filter(row => status === "all" || (status === "pending" ? row.pending : row.attachments.length > 0)),
  })).filter(group => group.rows.length);
  const filter = JSON.stringify([term, vehicle, status]);
  const isOpen = (key: string) => (fold?.filter === filter ? fold.open.get(key) : undefined)
    ?? Boolean(term || vehicle || status !== "all");
  const allOpen = shown.length > 0 && shown.every(group => isOpen(group.key));
  const toggleGroup = (key: string) => {
    const open = new Map(fold?.filter === filter ? fold.open : undefined);
    open.set(key, !isOpen(key));
    setFold({ filter, open });
  };
  const setStatus = (next: Status) => {
    setShowSubmitted(next === "submitted");
    if (only !== (next === "pending")) onOnlyChange(next === "pending");
  };
  // A successful submission can remove a row from a filtered list while its drawer stays open.
  const selectedGroup = groups.find(group => group.rows.some(row => row.doc.id === selectedId));
  const selected = selectedGroup?.rows.find(row => row.doc.id === selectedId);
  const blank = selected?.doc.blank_file_id
    ? ledger.resources.find(resource => resource.id === selected.doc.blank_file_id)
    : undefined;
  const hasSelected = Boolean(selected);
  useEffect(() => {
    if (selectedId && !hasSelected) setSelectedId("");
  }, [selectedId, hasSelected]);
  const editor = useRef<HTMLDetailsElement>(null);
  const saving = useRef(new Set<Promise<void>>());
  const saveField = async (row: Row, field: string, from: string, to: string) => {
    const request = onSave(row, field, from, to);
    saving.current.add(request);
    try { await request; }
    finally { saving.current.delete(request); }
  };
  const close = async () => {
    if (document.activeElement instanceof HTMLElement && editor.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    try { await Promise.all(saving.current); }
    catch { return; } // The inline editor keeps the draft and reports the save error.
    if (!editor.current?.querySelector(".edit-cell.editing.error")) setSelectedId("");
  };
  const otherFiles = ledger.other.filter(file => String(file.filename).toLowerCase().includes(otherQuery.trim().toLowerCase()));
  const visits = !!snapshot.site_visits?.length;
  const views = [
    { id: "list" as const, label: "资料清单", count: all.length },
    { id: "resources" as const, label: "参考与样表", count: ledger.resources.length },
    { id: "other" as const, label: "其他文件", count: ledger.other.length },
  ];

  return <div className="project-documents">
    <div className="doc-view-bar">
      <nav aria-label="资料视图">{views.map(item =>
        <button key={item.id} type="button" aria-pressed={view === item.id} aria-label={item.label}
          onClick={() => setView(item.id)}>{item.label}<small>{item.count}</small></button>
      )}</nav>
      {view === "list" && <button className="doc-tools-toggle" type="button" aria-label="清单工具"
        aria-expanded={manage} aria-controls="doc-tools" title="清单工具" onClick={() => setManage(!manage)}>
        <SettingOutlined aria-hidden /><span>清单工具</span>
      </button>}
    </div>
    <section className="doc-management" id="doc-tools" hidden={!manage || view !== "list"} aria-label="清单工具">
      <AddRow placeholder="输入资料名称，按回车添加要求" onAdd={async (name, id) => {
        await onAdd(name, id);
        setQuery(""); setVehicle(""); setStatus("all"); setSelectedId(id);
      }} />
      <div><ImportExcel path={`${base}/import/documents`} onDone={() => void onRefresh()} />
        <Button icon={<DownloadOutlined />} onClick={() => download(`${base}/export.xlsx?kind=documents`)}>导出 Excel</Button></div>
    </section>
    {view === "list" && <>
      <div className="doc-filter-bar">
        <Input allowClear aria-label="搜索资料" placeholder="搜资料、编号或文件名" prefix={<SearchOutlined />}
          value={query} onChange={event => setQuery(event.target.value)} />
        <div className="doc-status-filters" role="group" aria-label="提交状态">
          {([
            ["all", "全部", scoped.length],
            ["pending", "待交", scoped.filter(row => row.pending).length],
            ["submitted", "已交", scoped.filter(row => row.attachments.length).length],
          ] as const).map(([key, label, count]) =>
            <button type="button" key={key} aria-label={label} aria-pressed={status === key} onClick={() => setStatus(key)}>
              {label}<small>{count}</small>
            </button>)}
        </div>
        <label className="doc-scope-select"><select value={vehicle} aria-label="资料归属" onChange={event => setVehicle(event.target.value)}>
          <option value="">项目和车辆</option><option value="project">整个项目</option>
          {snapshot.vehicles.map(row => <option key={row.id} value={row.id}>{row.vehicle_no}</option>)}
        </select><DownOutlined aria-hidden /></label>
      </div>
      <div className="doc-summary">
        <span>项目必交资料已交 <strong>{required.length - pending} / {required.length}</strong></span>
        {shown.length > 0 && <button type="button" onClick={() => setFold({ filter, open: new Map(shown.map(group => [group.key, !allOpen])) })}>
          {allOpen ? "全部收起" : "全部展开"}</button>}
      </div>
      <div className="doc-groups">
        {shown.map(group => {
          const open = isOpen(group.key);
          const missing = group.rows.filter(row => row.pending).length;
          const groupId = `doc-group-${encodeURIComponent(group.key)}`;
          return <section className="doc-group" key={group.key} aria-label={`事务资料 ${group.title}`}>
            <h3><button type="button" className="doc-group-button" aria-expanded={open} aria-controls={groupId}
              onClick={() => toggleGroup(group.key)}>
              <RightOutlined aria-hidden /><span className="doc-group-title">{group.title}
                {group.category && <small>{group.category}</small>}</span>
              <span className="doc-group-total">{group.rows.length} 项</span>
              {missing > 0 && <span className="doc-group-gap">待交 {missing}</span>}
            </button></h3>
            <div id={groupId} hidden={!open}>
              {open && group.rows.map(({ doc, name, scope, pending: isPending, attachments }) => (
                <article className="doc-list-row" key={doc.id} aria-label={`资料 ${doc.name}`}>
                  <span className={`doc-glyph ${attachments.length ? "submitted" : ""}`} aria-hidden="true">
                    {attachments.length ? <CheckCircleOutlined /> : <FileTextOutlined />}</span>
                  <button type="button" className="doc-record-link" aria-label={`查看资料 ${doc.name}`} onClick={() => setSelectedId(doc.id)}>
                    <strong>{name}</strong><small>{scope}{doc.code && ` · ${doc.code}`}{doc.required === false && " · 选交"}</small>
                  </button>
                  <span className={`doc-state ${attachments.length ? "submitted" : isPending ? "pending" : ""}`}>
                    {attachments.length ? "已交" : isPending ? "待交" : "选交未交"}
                  </span>
                  {attachments.length === 1 && <a className="doc-attachments" aria-label={`预览 ${attachments[0].filename}`}
                    href={filePreviewHref("files", attachments[0].id)} target="_blank" rel="noopener">
                    <PaperClipOutlined aria-hidden />预览文件
                  </a>}
                  {attachments.length > 1 && <button className="doc-attachments" type="button" aria-label={`查看${doc.name}的 ${attachments.length} 个文件`}
                    onClick={() => setSelectedId(doc.id)}><PaperClipOutlined aria-hidden />{attachments.length} 个文件</button>}
                  {!attachments.length && <DocumentUploadButton projectId={snapshot.project.id} ownerId={doc.id} onRefresh={onRefresh} label={`上传${doc.name}`} />}
                </article>
              ))}
            </div>
          </section>;
        })}
        {!shown.length && <div className="doc-empty">
          {term || vehicle ? "没有符合筛选条件的资料" : status === "pending" ? "当前没有待交的必交资料" : status === "submitted" ? "还没有已交资料" : "尚未添加资料要求"}
          {(term || vehicle) && <Button type="link" onClick={() => { setQuery(""); setVehicle(""); }}>清除搜索和归属筛选</Button>}
          {!all.length && !manage && <Button type="link" onClick={() => setManage(true)}>添加资料要求</Button>}
        </div>}
      </div>
    </>}
    {view === "resources" && <DocumentResources resources={ledger.resources} />}
    {view === "other" && <section className="doc-other" aria-label="其他文件列表">
      {ledger.other.length > 0 && <Input allowClear aria-label="搜索其他文件" placeholder="搜索文件名" prefix={<SearchOutlined />}
        value={otherQuery} onChange={event => setOtherQuery(event.target.value)} />}
      <FileArea projectId={snapshot.project.id} ownerKind="other" files={otherFiles} onRefresh={onRefresh} />
      {!otherFiles.length && <p className="doc-empty">{otherQuery ? "没有匹配的文件" : "暂无清单以外的文件"}</p>}
    </section>}
    {visits && <Link className="doc-visit-link" to={`${base}/vehicles`}>到车辆页查看进退场备份与点检照片 <RightOutlined /></Link>}
    <Drawer title={selected?.doc.name || "资料详情"} open={!!selected} onClose={close} width={560}
      rootClassName="doc-detail-drawer" destroyOnClose>
      {selected && <div key={selected.doc.id} className="doc-detail">
        <div className="doc-detail-context"><span>{selectedGroup?.title}</span><span>{selected.scope}</span>
          <span>{selected.doc.required === false ? "选交" : "必交"}</span></div>
        {(selected.doc.code || selected.doc.template_no || selected.doc.number) && <p className="doc-detail-codes">
          {[selected.doc.code && `资料编号 ${selected.doc.code}`, selected.doc.template_no && `模板编号 ${selected.doc.template_no}`, selected.doc.number && `清单编号 ${selected.doc.number}`].filter(Boolean).join(" · ")}
        </p>}
        {!!selected.doc.note && <p className="doc-detail-note">{selected.doc.note}</p>}
        {blank && (blank.file ? <div className="doc-blank-actions">
          <Button href={filePreviewHref("files", blank.id)} target="_blank" rel="noopener" icon={<FileTextOutlined aria-hidden />}>查看空白样表</Button>
          <Button type="text" aria-label="下载空白样表" icon={<DownloadOutlined aria-hidden />} onClick={() => download(`/files/${blank.id}`)} />
        </div> : <Button disabled>空白样表文件不可用</Button>)}
        <section className="doc-submissions"><h3>提交文件 <small>{selected.attachments.length}</small></h3>
          <FileArea compact projectId={snapshot.project.id} ownerKind="document" ownerId={selected.doc.id}
            files={selected.attachments} onRefresh={onRefresh} />
        </section>
        <details className="doc-detail-edit" ref={editor}><summary>编辑资料要求</summary>
          <div><label>资料名称</label><EditableCell label="资料名称" value={selected.doc.name} onSave={(f,t) => saveField(selected.doc, "name", f, t)} /></div>
          <div><label>资料备注</label><EditableCell label="资料备注" value={selected.doc.note} onSave={(f,t) => saveField(selected.doc, "note", f, t)} /></div>
          <Button danger type="text" onClick={() => void onDelete(selected.doc)}>删除资料要求</Button>
        </details>
      </div>}
    </Drawer>
  </div>;
}
