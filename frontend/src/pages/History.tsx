import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert, Button, Select, Tag, message } from "antd";
import { UndoOutlined } from "@ant-design/icons";
import { api, post } from "../api/client";
import { dateText, labels, list, type Row } from "../api/types";
import { formatYuan } from "../api/money";
import { EmptyState, PageTitle } from "../components/Shared";
import Person from "../components/Person";
export default function History() {
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState<Row[]>([]),
    [projects, setProjects] = useState<Row[]>([]),
    [people, setPeople] = useState<Row[]>([]),
    [more, setMore] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const project = params.get("project_id") || "",
    user = params.get("user_id") || "";
  const load = async (append = false) => {
    setBusy(true);
    try {
      const query = new URLSearchParams(params);
      if (append && rows.length)
        query.set("before", String(rows[rows.length - 1].seq));
      const d = await api(`/history?${query}`);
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
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void api("/overview").then((d) => setProjects(d.projects || []));
    void load();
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
      <PageTitle
        eyebrow="共同记录，清晰留痕"
        title="操作记录"
        description="每一次修改都有来源。删除的记录在 30 天内可以恢复。"
      />
      <section className="surface">
        <div className="history-filters">
          <Select
            allowClear
            placeholder="全部项目"
            value={project || undefined}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => setFilter("project_id", v || "")}
          />
          <Select
            allowClear
            placeholder="全部人员"
            value={user || undefined}
            options={people.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => setFilter("user_id", v || "")}
          />
          <Button loading={busy} onClick={() => void load()}>
            刷新
          </Button>
        </div>
        {error && <Alert type="error" message={error} />}
        <div className="history-list">
          {rows.map((r) => (
            <article className="history-row" key={r.seq}>
              <div className="history-avatar">
                <Person name={r.user_name} />
              </div>
              <div className="history-content">
                <div>
                  <Tag>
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
                  <p className="history-change">
                    <del>{display(r.old_value, r.field, r.new_value)}</del>
                    <span>→</span>
                    <span>{display(r.new_value, r.field, r.old_value)}</span>
                  </p>
                )}
                <small>
                  {r.project_name ||
                    projects.find((p) => p.id === r.project_id)?.name ||
                    "系统资料"}{" "}
                  · {dateText(r.created_at)}
                </small>
              </div>
              {r.can_restore && (
                <Button icon={<UndoOutlined />} onClick={() => void restore(r)}>
                  恢复
                </Button>
              )}
            </article>
          ))}
        </div>
        {!rows.length && !busy && (
          <EmptyState
            title="这里还没有操作记录"
            description="新建项目或修改记录后，会自动显示在这里。"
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
