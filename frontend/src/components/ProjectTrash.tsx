import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Spin, message } from "antd";
import { UndoOutlined } from "@ant-design/icons";
import { api, post } from "../api/client";
import { dateText, list, type Row } from "../api/types";

export default function ProjectTrash({ onRestored }: { onRestored?: () => void | Promise<unknown> }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [restoring, setRestoring] = useState("");
  const busy = useRef(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRows(list(await api("/trash/projects")));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const restore = async (row: Row) => {
    if (busy.current) return;
    busy.current = true;
    setRestoring(row.id);
    setError("");
    try {
      await post(`/projects/${row.id}/restore`);
      setRows(current => current.filter(item => item.id !== row.id));
      message.success("项目已恢复");
      await onRestored?.();
      await load();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      busy.current = false;
      setRestoring("");
    }
  };
  return <section aria-label="已删除项目">
    <p className="muted">项目删除后保留 30 天，所有成员均可恢复，超过期限由系统自动清理。</p>
    {error && <Alert type="error" message={error} action={<Button disabled={!!restoring || loading} onClick={() => void load()}>重新加载</Button>} />}
    {loading ? <div className="loading" role="status"><Spin /><p>正在读取回收站…</p></div> : <div className="backup-list">
      {rows.map(row => <article className="backup-row" aria-label={`已删除项目 ${row.name}`} key={row.id}>
        <div><strong>{row.name}</strong>{row.contract_no && <small>合同号 {row.contract_no}</small>}<small>删除于 {dateText(row.deleted_at)}</small></div>
        <Button icon={<UndoOutlined />} loading={restoring === row.id} disabled={!!restoring} onClick={() => void restore(row)}>恢复项目</Button>
      </article>)}
      {!rows.length && !error && <div className="inline-empty">回收站是空的</div>}
    </div>}
  </section>;
}
