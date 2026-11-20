import { Link } from "react-router-dom";
import type { Row } from "../api/types";

type VehicleActivity = {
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

export function VehicleActivityPreview({activity, onOpen}: {activity?: VehicleActivity; onOpen: () => void}) {
  if (!activity) return null;
  const {issues, open, records} = activity;
  const relevantIssues = issues.slice(0, open ? Math.min(open, 2) : 1);
  const latest = records[0];
  const fault = records.find(record => record.category === "故障");
  return <button type="button" className="vehicle-activity-preview" onClick={onOpen}>
    {!!issues.length && <span className="vehicle-activity-group">
      <span className={open ? "vehicle-activity-label pending" : "vehicle-activity-label"}>
        {open ? `待处理 ${open} 项` : `已关闭 ${issues.length} 项`}</span>
      {relevantIssues.map(issue => <span key={issue.id} className="vehicle-activity-snippet">{issue.description}</span>)}
    </span>}
    {fault && <span className="vehicle-activity-group">
      <span className="vehicle-activity-label">故障记录</span>
      <span className="vehicle-activity-snippet">{fault.content}</span>
    </span>}
    {latest && latest !== fault && <span className="vehicle-activity-group">
      <span className="vehicle-activity-label">最近车辆记录</span>
      <span className="vehicle-activity-snippet">{latest.content}</span>
    </span>}
  </button>;
}

export function VehicleIssues({activity, issuePath, onNavigate}: {activity?: VehicleActivity; issuePath: string; onNavigate: () => void}) {
  const issues = activity?.issues || [];
  return <section className="vehicle-issue-section" aria-label="本车问题">
    <div className="vehicle-issue-heading"><h3>本车问题 <small>{issues.length} 项</small></h3>
      <Link to={issuePath} onClick={onNavigate}>办理本车问题</Link></div>
    {issues.length > 0 && <ul>{issues.map(issue => <li key={issue.id}>
      <span className={issue.is_closed ? "vehicle-activity-label" : "vehicle-activity-label pending"}>{issue.is_closed ? "已关闭" : "待处理"}</span>
      <div><span>{issue.description}</span>{issue.resolution?.trim() && <small>处理结果 · {issue.resolution}</small>}</div>
    </li>)}</ul>}
  </section>;
}
