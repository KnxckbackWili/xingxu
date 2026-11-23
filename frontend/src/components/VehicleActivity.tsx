import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { PlusOutlined } from "@ant-design/icons";
import type { Row } from "../api/types";

export type VehicleActivity = {
  issues: Row[];
  open: number;
  records: Row[];
};

export function vehicleActivityById(issues: Row[], records: Row[]) {
  const index = new Map<string, VehicleActivity>();
  const bucket = (vehicleId: string) => {
    let activity = index.get(vehicleId);
    if (!activity) {
      activity = {issues: [], open: 0, records: []};
      index.set(vehicleId, activity);
    }
    return activity;
  };
  for (const issue of issues) {
    if (!issue.vehicle_id) continue;
    const activity = bucket(issue.vehicle_id);
    activity.issues.push(issue);
    if (!issue.is_closed) activity.open++;
  }
  for (const record of records) bucket(record.vehicle_id).records.push(record);
  const recent = (a: Row, b: Row) => (b.created_at || "").localeCompare(a.created_at || "") || b.id.localeCompare(a.id);
  const recordDay = (r: Row) => r.recorded_on || r.created_at?.slice(0, 10) || "";
  for (const activity of index.values()) {
    activity.issues.sort((a, b) => Number(!!a.is_closed) - Number(!!b.is_closed) || recent(a, b));
    activity.records.sort((a, b) => recordDay(b).localeCompare(recordDay(a)) || recent(a, b));
  }
  return index;
}

export type VehicleIssueClosing = {
  close: (id: string) => void;
  states: Record<string, {saving?: boolean; error?: string} | undefined>;
};

function IssueList({issues, closing}: {issues: Row[]; closing: VehicleIssueClosing}) {
  if (!issues.length) return null;
  return <ul className="vehicle-entries" aria-label="问题列表">{issues.map(issue =>
    <li key={issue.id}>
      <span className={`vehicle-entry-tag ${issue.is_closed ? "closed" : "pending"}`}>{issue.is_closed ? "已关闭" : "待处理"}</span>
      <div className="vehicle-entry-content"><span>{issue.description}</span>
        {issue.responsible_party && <small>责任方 · {issue.responsible_party}</small>}
        {issue.resolution?.trim() && <small>处理结果 · {issue.resolution}</small>}
      </div>
      {!issue.is_closed && <button type="button" className="vehicle-close-issue" aria-label="关闭问题"
        disabled={closing.states[issue.id]?.saving} onClick={() => closing.close(issue.id)}>
        {closing.states[issue.id]?.saving ? "关闭中…" : "关闭问题"}
      </button>}
      {!issue.is_closed && closing.states[issue.id]?.error && <span role="alert" className="vehicle-close-error">
        {closing.states[issue.id]?.error}
      </span>}
    </li>
  )}</ul>;
}

export function VehicleActivityList({vehicleNo, activity, onAdd, closing, children}: {
  vehicleNo: string; activity?: VehicleActivity; onAdd: () => void; closing: VehicleIssueClosing; children?: ReactNode;
}) {
  const issues = activity?.issues ?? [];
  return <section className="vehicle-activity-list" aria-label={`${vehicleNo} 的问题`}>
    <div className="vehicle-activity-actions">
      {issues.length > 0 && <strong>问题 {issues.length} 项{activity?.open ? ` · 待处理 ${activity.open} 项` : ""}</strong>}
      {!children && <button type="button" className="vehicle-add-issue" aria-label={`给 ${vehicleNo} 添加问题`} onClick={onAdd}>
        <PlusOutlined aria-hidden />添加问题
      </button>}
    </div>
    {children}
    <IssueList issues={issues} closing={closing} />
  </section>;
}

export function VehicleIssues({activity, issuePath, onNavigate, closing, children}: {
  activity?: VehicleActivity; issuePath: string; onNavigate: () => void; closing: VehicleIssueClosing; children: ReactNode;
}) {
  const issues = activity?.issues ?? [];
  return <section className="vehicle-issue-section" aria-label="本车问题">
    <div className="vehicle-issue-heading"><h3>本车问题 <small>{issues.length} 项</small></h3>
      <Link to={issuePath} onClick={onNavigate}>办理本车问题</Link></div>
    {children}
    <IssueList issues={issues} closing={closing} />
  </section>;
}
