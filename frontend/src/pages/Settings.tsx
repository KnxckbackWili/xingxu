import { useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Select, Tag, message } from "antd";
import {
  PlusOutlined,
  DownloadOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  DatabaseOutlined,
  CloudDownloadOutlined,
  UndoOutlined,
} from "@ant-design/icons";
import { api, download, patch, post, put } from "../api/client";
import { dateText, list, type Row } from "../api/types";
import EditableGrid from "../components/EditableGrid";
import { CheckButton, PageTitle } from "../components/Shared";
export default function Settings() {
  const [tab, setTab] = useState("users");
  return (
    <>
      <PageTitle
        eyebrow="系统管理"
        title="设置"
        description="管理团队账号，妥善备份，保持系统更新。"
      />
      <section className="surface settings-surface">
        <nav className="project-tabs">
          {[
            ["users", "账号"],
            ["backup", "备份"],
            ["updates", "软件更新"],
            ["trash", "已删除项目"],
          ].map(([k, l]) => (
            <button
              key={k}
              className={tab === k ? "active" : ""}
              onClick={() => setTab(k)}
            >
              {l}
            </button>
          ))}
        </nav>
        {tab === "users" ? (
          <Users />
        ) : tab === "backup" ? (
          <Backups />
        ) : tab === "updates" ? (
          <Updates />
        ) : (
          <Trash />
        )}
      </section>
    </>
  );
}
function Users() {
  const [rows, setRows] = useState<Row[]>([]),
    [error, setError] = useState(""),
    [open, setOpen] = useState(false),
    [reset, setReset] = useState<Row>(),
    [password, setPassword] = useState("");
  const [form] = Form.useForm();
  const load = () =>
    api("/users")
      .then((x) => setRows(list(x)))
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  const save = async (r: Row, k: string, _f: any, t: any) => {
    await patch(`/users/${r.id}`, { [k]: t });
    await load();
  };
  return (
    <>
      <div className="settings-toolbar">
        <p className="muted">员工可编辑全部项目；管理员还可以使用系统设置。</p>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setOpen(true)}
        >
          新建账号
        </Button>
      </div>
      {error && <Alert type="error" message={error} />}
      <EditableGrid
        rows={rows}
        columns={[
          {
            key: "username",
            title: "用户名",
            render: (r) => <strong>{r.username}</strong>,
          },
          { key: "display_name", title: "姓名" },
          {
            key: "role",
            title: "角色",
            type: "select",
            options: [
              { value: "employee", label: "员工" },
              { value: "admin", label: "管理员" },
            ],
          },
          {
            key: "is_active",
            title: "启用",
            render: (r) => (
              <CheckButton
                checked={r.is_active}
                label={`${r.username} 启用`}
                onChange={(v) => save(r, "is_active", r.is_active, v)}
              />
            ),
          },
          {
            key: "reset",
            title: "密码",
            render: (r) => (
              <Button type="text" onClick={() => setReset(r)}>
                重置密码
              </Button>
            ),
          },
        ]}
        onSave={save}
      />
      <Modal
        title="新建账号"
        open={open}
        okText="创建"
        onCancel={() => setOpen(false)}
        onOk={async () => {
          try {
            const v = await form.validateFields();
            await post("/users", v);
            form.resetFields();
            setOpen(false);
            await load();
          } catch (e) {
            if (e instanceof Error) message.error(e.message);
          }
        }}
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ role: "employee" }}
        >
          <Form.Item
            name="username"
            label="用户名"
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="display_name"
            label="姓名"
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="password"
            label="初始密码"
            rules={[{ required: true }, { min: 8, message: "至少 8 个字符" }]}
          >
            <Input.Password />
          </Form.Item>
          <Form.Item name="role" label="角色">
            <Select
              options={[
                { value: "employee", label: "员工" },
                { value: "admin", label: "管理员" },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={`重置 ${reset?.display_name || ""} 的密码`}
        open={!!reset}
        okText="重置密码"
        onCancel={() => setReset(undefined)}
        onOk={async () => {
          try {
            await post(`/users/${reset!.id}/reset-password`, {
              password,
              new_password: password,
            });
            setReset(undefined);
            setPassword("");
            message.success("密码已重置，原登录设备已失效");
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        <p>重置后，该账号原来登录的设备会立即退出。</p>
        <Input.Password
          placeholder="新密码，至少 8 个字符"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Modal>
    </>
  );
}
function Backups() {
  const [data, setData] = useState<any>(),
    [error, setError] = useState(""),
    [pass, setPass] = useState(""),
    [passOpen, setPassOpen] = useState(false),
    [restoreFile, setRestoreFile] = useState<File>(),
    [restorePass, setRestorePass] = useState(""),
    [busy, setBusy] = useState(false);
  const load = () =>
    api("/system/backups")
      .then(setData)
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="settings-content">
      <div className="settings-intro">
        <DatabaseOutlined />
        <div>
          <h2>把项目好好保存下来</h2>
          <p>备份包含数据库和项目文件，下载后请放在独立、安全的位置。</p>
        </div>
      </div>
      {error && <Alert type="error" message={error} />}
      <div className="settings-actions">
        <Button
          type="primary"
          loading={busy}
          icon={<PlusOutlined />}
          onClick={async () => {
            setBusy(true);
            try {
              await post("/system/backups", { label: "manual" });
              await load();
              message.success("备份已生成");
            } catch (e) {
              message.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          立即备份
        </Button>
        <Button
          icon={<SafetyCertificateOutlined />}
          onClick={() => setPassOpen(true)}
        >
          设置备份口令
        </Button>
        <label className="file-button">
          <UndoOutlined />
          从备份恢复
          <input
            type="file"
            accept=".agvenc,.zip"
            onChange={(e) => {
              setRestoreFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {data?.restore_pending && (
        <Alert type="warning" message="恢复已准备好，请重启服务以应用备份。" />
      )}
      <div className="backup-list">
        {(data?.items || []).map((r: Row) => (
          <div className="backup-row" key={r.filename}>
            <DatabaseOutlined />
            <div>
              <strong>{r.filename}</strong>
              <small>
                {dateText(r.created_at)} · {(r.size / 1024 / 1024).toFixed(2)}{" "}
                MB · {r.encrypted ? "已加密" : "备份文件"}
              </small>
            </div>
            <Button
              icon={<DownloadOutlined />}
              onClick={() =>
                download(`/system/backups/${encodeURIComponent(r.filename)}`)
              }
            >
              下载
            </Button>
          </div>
        ))}
        {data && !data.items?.length && (
          <div className="inline-empty">
            还没有备份，点击「立即备份」生成第一份。
          </div>
        )}
      </div>
      <Modal
        title="设置备份口令"
        open={passOpen}
        okText="保存口令"
        onCancel={() => setPassOpen(false)}
        onOk={async () => {
          try {
            await put("/system/backup-encryption", { passphrase: pass });
            setPass("");
            setPassOpen(false);
            await load();
            message.success("备份口令已设置");
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        <p>恢复加密备份需要对应口令，请妥善保存。</p>
        <Input.Password
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          placeholder="备份口令"
        />
      </Modal>
      <Modal
        title="从备份恢复"
        open={!!restoreFile}
        okText="确认恢复"
        okButtonProps={{ danger: true }}
        onCancel={() => setRestoreFile(undefined)}
        onOk={async () => {
          try {
            const form = new FormData();
            form.append("file", restoreFile!);
            form.append("passphrase", restorePass);
            const r = await api("/system/restore?confirm=RESTORE", {
              method: "POST",
              body: form,
            });
            setRestoreFile(undefined);
            setRestorePass("");
            await load();
            message.success(r.message || "恢复文件已准备好，请重启服务");
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        <Alert
          type="warning"
          message="恢复将替换当前数据"
          description="确认已经另存当前备份。恢复完成后按系统提示重启服务。"
        />
        <p>{restoreFile?.name}</p>
        <Input.Password
          value={restorePass}
          onChange={(e) => setRestorePass(e.target.value)}
          placeholder="此备份的加密口令"
        />
      </Modal>
    </div>
  );
}
function Updates() {
  const [data, setData] = useState<any>(),
    [check, setCheck] = useState<any>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const load = () =>
    api("/system/updates")
      .then(setData)
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="settings-content">
      <div className="settings-intro">
        <CloudDownloadOutlined />
        <div>
          <h2>行序 4.0</h2>
          <p>更简单的记录方式，让项目有序向前。</p>
        </div>
        <Tag>当前版本 4.0.0</Tag>
      </div>
      {error && <Alert type="warning" message={error} />}
      <p className="muted">更新通过受管部署服务执行，更新前会创建加密备份。</p>
      {data?.runner && !data.runner.online && (
        <Alert
          type="info"
          message="当前未连接更新服务"
          description="本地预览可以检查版本。正式部署连接受管更新服务后，即可一键更新。"
        />
      )}
      {data?.job && (
        <Alert
          type="info"
          message={`更新进度：${data.job.message || data.job.status}`}
        />
      )}
      {data && (data.message || data.reason || data.unsupported_reason) && (
        <Alert
          type="info"
          message={data.message || data.reason || data.unsupported_reason}
        />
      )}
      <div className="settings-actions">
        <Button
          type="primary"
          icon={<ReloadOutlined />}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              const r = await post("/system/updates/check", {
                source_revision: data?.source?.revision,
              });
              setCheck(r);
              await load();
              message.success("检查完成");
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          检查新版本
        </Button>
        {(check?.check?.id || data?.check?.id) && (
          <Button
            onClick={() =>
              Modal.confirm({
                title: "安装新版本？",
                content: "系统将先备份，再执行更新，期间可能短暂无法访问。",
                okText: "开始更新",
                cancelText: "取消",
                onOk: async () => {
                  try {
                    await post("/system/updates/install", {
                      check_id: check?.check?.id || data?.check?.id,
                      confirm: true,
                    });
                    await load();
                    message.success("更新任务已提交");
                  } catch (e) {
                    setError((e as Error).message);
                  }
                },
              })
            }
          >
            一键更新
          </Button>
        )}
      </div>
      {check && (
        <Alert
          type="info"
          message={
            check.message ||
            check.summary ||
            `可用版本：${check.check?.version || check.current?.version || "已完成"}`
          }
        />
      )}
    </div>
  );
}
function Trash() {
  const [rows, setRows] = useState<Row[]>([]),
    [error, setError] = useState("");
  const load = () =>
    api("/trash/projects")
      .then((x) => setRows(list(x)))
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="settings-content">
      <p className="muted">项目删除后保留 30 天，超过期限由系统自动清理。</p>
      {error && <Alert type="error" message={error} />}
      <div className="backup-list">
        {rows.map((r) => (
          <div className="backup-row" key={r.id}>
            <div>
              <strong>{r.name}</strong>
              <small>删除于 {dateText(r.deleted_at)}</small>
            </div>
            <Button
              icon={<UndoOutlined />}
              onClick={async () => {
                try {
                  await post(`/projects/${r.id}/restore`);
                  await load();
                  message.success("项目已恢复");
                } catch (e) {
                  message.error((e as Error).message);
                }
              }}
            >
              恢复项目
            </Button>
          </div>
        ))}
        {!rows.length && <div className="inline-empty">回收站是空的</div>}
      </div>
    </div>
  );
}
