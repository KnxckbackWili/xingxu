import { Fragment, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert, Button, Select, Tag, message } from "antd";
import { ReloadOutlined, UndoOutlined } from "@ant-design/icons";
import { api, post } from "../api/client";
import { dateText, labels, list, type Row } from "../api/types";
import { formatYuan } from "../api/money";
import { EmptyState, PageTitle } from "../components/Shared";
import Person from "../components/Person";
function HistoryChange({before, after}: {before: string; after: string}) {
  const change = <p className="history-change">
    <del>{before}</del><span aria-label="改为">→</span><span>{after}</span>
  </p>;
  if (Math.max(before.length, after.length) <= 120 && !/[\n].*[\n]/s.test(before + after)) return change;
  return <details className="history-long-change">
    <summary><span>查看完整变更</span><small>{after}</small></summary>
    {change}
  </details>;
}
export default function History() {
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState<Row[]>([]),
    [projects, setProjects] = useState<Row[]>([]),
    [people, setPeople] = useState<Row[]>([]),
    [more, setMore] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(true);
  const latestRequest = useRef(0);
  const project = params.get("project_id") || "",
    user = params.get("user_id") || "";
  const load = async (append = false) => {
    const request = ++latestRequest.current;
    setBusy(true);
    try {
      const query = new URLSearchParams(params);
      if (append && rows.length)
        query.set("before", String(rows[rows.length - 1].seq));
      const d = await api(`/history?${query}`);
      if (request !== latestRequest.current) return;
      const entries = list(d);
      setRows((x) => (append ? [...x, ...entries] : entries));
      setMore(d.has_more ?? entries.length === 100);
      setPeople((x) => {
        const map = new Map(x.map((u) => [u.id, u]));
        entries.forEach((r) =>
          map.set(r.user_id, { id: r.user_id, name: r.user_name }),
        );
        return [...map.values()];
      });
      setError("");
    } catch (e) {
      if (request === latestRequest.current) setError((e as Error).message);
    } finally {
      if (request === latestRequest.current) setBusy(false);
    }
  };
  useEffect(() => {
    let active = true;
    void api("/overview").then(d => { if (active) setProjects(d.projects || []); }).catch(() => {});
    void api("/people").then(d => {
      if (active) setPeople(current => {
        const all = new Map<string, Row>(list(d).map(row => [row.id, {id: row.id, name: row.display_name}]));
        current.forEach(row => { if (!all.has(row.id)) all.set(row.id, row); });
        return [...all.values()];
      });
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    setRows([]);
    setMore(false);
    void load();
    return () => { ++latestRequest.current; };
  }, [project, user]);
  const setFilter = (key: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(key, v);
    else next.delete(key);
    setParams(next);
  };
  const restore = async (r: Row) => {
    let path = "";
    if (r.kind === "files" || r.kind === "file")
      path = `/files/${r.row_id}/restore`;
    else if (["projects", "project"].includes(r.kind))
      path = `/projects/${r.row_id}/restore`;
    else if (
      ["vehicle-types", "vehicle_type", "vehicle_types"].includes(r.kind)
    )
      path = `/vehicle-types/${r.row_id}/restore`;
    else if (r.kind === "templates" || r.kind === "template")
      path = `/templates/${r.row_id}/restore`;
    else if (
      r.kind === "template_rows" ||
      r.kind === "template-row" ||
      r.kind === "template-rows"
    ) {
      const raw =
        typeof r.new_value === "string" ? JSON.parse(r.new_value) : r.new_value;
      path = `/templates/${raw?.template_id}/rows/${r.row_id}/restore`;
    } else
      path = `/projects/${r.project_id}/${r.kind.replace("_", "-")}/${r.row_id}/restore`;
    try {
      await post(path);
      message.success("记录已恢复");
      await load();
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  const display = (v: any, field: string, other: any) => {
    if (field === "amount_fen") return v == null ? "未填写" : "¥" + formatYuan(v);
    if (field === "personnel" && Array.isArray(v)) return v.join("、") || "未设置";
    if (field === "responsible_party") return v || "未指定";
    if (field === "visa_records" && Array.isArray(v)) {
      const changed = v.filter(record => !Array.isArray(other) || !other.some(same =>
        same.person === record.person && same.destination === record.destination &&
        same.status === record.status && same.valid_until === record.valid_until));
      return changed.map(record => [record.person, record.destination, record.status,
        record.valid_until && `有效至 ${record.valid_until}`].filter(Boolean).join(" · ")).join("；") || "未登记";
    }
    if (v === null || v === undefined || v === "") return "空";
    if (typeof v === "boolean") return v ? "是" : "否";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  };
  return (
    <>
      <PageTitle title="操作记录" actions={<Button icon={<ReloadOutlined />} loading={busy}
        onClick={() => void load()}>刷新</Button>} />
      <section className="surface history-surface">
        <div className="history-filters">
          <Select
            allowClear
            aria-label="按项目筛选记录"
            showSearch optionFilterProp="label"
            placeholder="全部项目"
            value={project || undefined}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => setFilter("project_id", v || "")}
          />
          <Select
            allowClear
            aria-label="按人员筛选记录"
            showSearch optionFilterProp="label"
            placeholder="全部人员"
            value={user || undefined}
            options={people.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => setFilter("user_id", v || "")}
          />
        </div>
        {error && <Alert type="error" message={error} />}
        <div className="history-list" aria-busy={busy}>
          {rows.map((r, index) => {
            const [day, time] = dateText(r.created_at).split(" ");
            return <Fragment key={r.seq}>
            {day !== "—" && (!index || day !== dateText(rows[index - 1].created_at).split(" ")[0]) &&
              <h2 className="history-day">{day}</h2>}
            <article className="history-row">
              <div className="history-avatar">
                <Person name={r.user_name} />
              </div>
              <div className="history-content">
                <div>
                  <Tag data-action={r.action}>
                    {(
                      {
                        create: "新增",
                        update: "修改",
                        delete: "删除",
                        restore: "恢复",
                        import: "导入",
                      } as any
                    )[r.action] || r.action}
                  </Tag>
                  <strong>{r.row_label || labels[r.kind] || r.kind}</strong>
                  {r.field && (
                    <span className="muted">
                      {" "}
                      · {labels[r.field] || r.field}
                    </span>
                  )}
                </div>
                {r.action === "update" && (
                  <HistoryChange before={display(r.old_value, r.field, r.new_value)}
                    after={display(r.new_value, r.field, r.old_value)} />
                )}
                <small>
                  {r.project_name ||
                    projects.find((p) => p.id === r.project_id)?.name ||
                    "系统资料"}{" "}
                  {time && <> · <time dateTime={r.created_at} title={dateText(r.created_at)}>{time}</time></>}
                </small>
              </div>
              {r.can_restore && (
                <Button icon={<UndoOutlined />} onClick={() => void restore(r)}>
                  恢复
                </Button>
              )}
            </article>
            </Fragment>;
          })}
        </div>
        {!rows.length && !busy && !error && (
          <EmptyState
            title={project || user ? "没有匹配的操作记录" : "这里还没有操作记录"}
            description={project || user ? "可更换项目、人员或清空筛选。" : "新建项目或修改记录后，会自动显示在这里。"}
          />
        )}
        {more && (
          <div className="load-more">
            <Button loading={busy} onClick={() => void load(true)}>
              加载更早记录
            </Button>
          </div>
        )}
      </section>
    </>
  );
}
