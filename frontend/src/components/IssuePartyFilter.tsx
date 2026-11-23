import { useState } from "react";
import { Link } from "react-router-dom";
import { Checkbox, Drawer } from "antd";
import type { OverviewProject, Row } from "../api/types";
import { getIssuePartyOptions } from "./issueParties";
import "./issue-party-filter.css";

export function matchesIssueParty(row: Row, party: string | null) {
  return party === null || (row.responsible_party || "") === party;
}

export function IssuePartyFilter({ rows, value, onChange }: {
  rows: Row[];
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const options = getIssuePartyOptions(rows);
  // A bookmarked or just-reassigned custom party can temporarily have no rows.
  if (value && !options.some(option => option.value === value)) options.push({ value, label: value });
  const counts = new Map<string, number>();
  for (const row of rows) {
    const party = row.responsible_party || "";
    counts.set(party, (counts.get(party) || 0) + 1);
  }
  return <label className="issue-party-filter">
    责任方
    <select aria-label="按责任方筛选" value={value === null ? "all" : `p:${value}`}
      onChange={event => onChange(event.target.value === "all" ? null : event.target.value.slice(2))}>
      <option value="all">全部责任方（{rows.length}）</option>
      {options.map(option => <option key={option.value} value={`p:${option.value}`}>
        {option.label}（{counts.get(option.value) || 0}）
      </option>)}
    </select>
  </label>;
}

export function IssuesOverview({ projects, onClose }: {
  projects: OverviewProject[];
  onClose: () => void;
}) {
  const [party, setParty] = useState<string | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const groups = projects.map(project => ({
    project,
    issues: [
      ...(project.details?.issues || []).map(issue => ({...issue, closed: false})),
      ...(onlyOpen ? [] : project.closed_issues || []).map(issue => ({...issue, closed: true})),
    ],
  }));
  const allIssues = groups.flatMap(group => group.issues);
  const visible = groups.map(group => ({...group, issues: group.issues.filter(row => matchesIssueParty(row, party))}))
    .filter(group => group.issues.length > 0);
  const query = new URLSearchParams();
  if (onlyOpen) query.set("pending", "1");
  if (party !== null) query.set("party", party);
  return <Drawer title="问题一览" open onClose={onClose} width={600} className="open-issue-overview">
    <div className="open-issue-filters">
      <div className="toolbar-filters" role="group" aria-label="筛选条件">
        <Checkbox checked={onlyOpen} onChange={event => setOnlyOpen(event.target.checked)}>只看未关闭</Checkbox>
        <IssuePartyFilter rows={allIssues} value={party} onChange={setParty} />
      </div>
      <span role="status">{visible.length} 个项目 · {visible.reduce((sum, group) => sum + group.issues.length, 0)} 条问题</span>
    </div>
    {visible.map(({project, issues}) => <section key={project.id} aria-label={project.name}>
      <h3><Link to={`/projects/${project.id}/issues${query.size ? `?${query}` : ""}`}>{project.name}</Link><small>{issues.length} 条</small></h3>
      <ul>{issues.map(issue => <li key={issue.id}>
        <span>{issue.label}</span><small>{issue.responsible_party || "未指定"}{!onlyOpen && (issue.closed ? " · 已关闭" : " · 未关闭")}</small>
      </li>)}</ul>
    </section>)}
    {!visible.length && <p>{onlyOpen ? "当前筛选下没有未关闭的问题。" : "当前筛选下没有问题。"}</p>}
  </Drawer>;
}
