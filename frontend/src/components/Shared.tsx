import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Modal,
  Spin,
  Tooltip,
  message,
} from "antd";
import {
  CheckOutlined,
  DownloadOutlined,
  UploadOutlined,
  FileOutlined,
  DeleteOutlined,
  CameraOutlined,
} from "@ant-design/icons";
import { api, download, filePreviewHref, remove, post } from "../api/client";
import { dateText, type Row } from "../api/types";
import Person from "./Person";
export function PageTitle({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="title-actions">{actions}</div>}
    </div>
  );
}
export function Loading({ error }: { error?: string }) {
  return error ? (
    <Alert type="error" showIcon message="暂时无法读取" description={error} />
  ) : (
    <div className="loading">
      <Spin />
      <p>正在读取项目…</p>
    </div>
  );
}
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <>
            <h3>{title}</h3>
            <p>{description}</p>
          </>
        }
      />
      {action}
    </div>
  );
}
export function CheckButton({
  checked,
  label,
  onChange,
  by,
  date,
}: {
  checked: boolean;
  label?: string;
  onChange: (value: boolean) => Promise<any>;
  by?: string;
  date?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Tooltip
      title={
        checked
          ? `${by || "已完成"} ${date ? dateText(date) : ""}`
          : label || "点击标为完成"
      }
    >
      <button
        className={`check-button ${checked ? "checked" : ""}`}
        aria-label={label || "完成状态"}
        aria-pressed={checked}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onChange(!checked);
          } catch (e) {
            message.error((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? (
          <Spin size="small" />
        ) : checked ? (
          <CheckOutlined />
        ) : (
          <span className="check-empty" />
        )}
      </button>
    </Tooltip>
  );
}
export type ExcelImportResult = {
  created_items?: { id: string; updated_at: string }[];
};
export function Toolbar({
  only,
  onlyLabel = "只看没做的",
  setOnly,
  exportPath,
  importPath,
  onRefresh,
  filters,
  actions,
}: {
  only: boolean;
  onlyLabel?: string;
  setOnly: (v: boolean) => void;
  exportPath: string;
  importPath?: string;
  onRefresh: (result: ExcelImportResult, filename: string) => void;
  filters?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="tab-toolbar">
      <div className="toolbar-filters" role="group" aria-label="筛选条件">
        <button
          type="button"
          role="switch"
          aria-checked={only}
          className="filter-switch"
          onClick={() => setOnly(!only)}
        >
          <span
            aria-hidden="true"
            className={`filter-switch-visual ${only ? "checked" : ""}`}
          >
            <i />
          </span>
          <span>{onlyLabel}</span>
        </button>
        {filters}
      </div>
      <div className="toolbar-actions">
        {importPath && <ImportExcel path={importPath} onDone={onRefresh} />}
        <Button
          icon={<DownloadOutlined />}
          onClick={() => download(exportPath)}
        >
          导出 Excel
        </Button>
        {actions}
      </div>
    </div>
  );
}
export function ImportExcel({
  path,
  onDone,
  label = "导入 Excel",
}: {
  path: string;
  onDone: (result: ExcelImportResult, filename: string) => void;
  label?: string;
}) {
  const [file, setFile] = useState<File>(),
    [preview, setPreview] = useState<any>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [models, setModels] = useState(true);
  const submit = async (confirm = false) => {
    if (!file) return;
    setBusy(true);
    setError("");
    const form = new FormData();
    form.append("file", file);
    try {
      const result = await api(
        `${path}?preview=${confirm ? 0 : 1}&add_models=${models ? "true" : "false"}${confirm && preview?.rev != null ? `&expected_rev=${preview.rev}` : ""}`,
        { method: "POST", body: form },
      );
      if (confirm) {
        message.success("导入完成");
        setFile(undefined);
        setPreview(undefined);
        onDone(result, file.name);
      } else setPreview(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <label className="file-button">
        <UploadOutlined />
        {label}
        <input
          type="file"
          accept=".xlsx"
          onChange={(e) => {
            setFile(e.target.files?.[0]);
            setPreview(undefined);
            setError("");
            e.target.value = "";
          }}
        />
      </label>
      <Modal
        title="导入 Excel"
        open={!!file}
        onCancel={() => setFile(undefined)}
        okText={preview ? "确认导入" : "预览导入"}
        confirmLoading={busy}
        onOk={() => void submit(!!preview)}
        okButtonProps={{ disabled: !!preview?.errors?.length }}
      >
        <p>{file?.name}</p>
        {!preview && (
          <p className="muted">
            先核对表头和内容，确认后才写入。支持 .xlsx 文件。
          </p>
        )}
        {preview && (
          <>
            <div className="import-counts">
              <span>
                新增{" "}
                <strong>
                  {preview.creates ?? preview.created ?? preview.new_count ?? 0}
                </strong>{" "}
                行
              </span>
              <span>
                更新 <strong>{preview.updates ?? preview.updated ?? 0}</strong>{" "}
                行
              </span>
              {preview.records != null && (
                <span>
                  车辆记录 <strong>{preview.records}</strong> 条
                </span>
              )}
            </div>
            {path.endsWith("/import/items") && <p className="muted">本次新标记为已到的物品，会按需求数量补足入库。</p>}
            {preview.unknown_models?.length > 0 && (
              <Checkbox
                checked={models}
                onChange={(e) => setModels(e.target.checked)}
              >
                添加新车型：{preview.unknown_models.join("、")}
              </Checkbox>
            )}
            {preview.errors?.length > 0 && (
              <Alert
                type="error"
                message="请修正后重新上传"
                description={preview.errors.map((e: any, i: number) => (
                  <p key={i}>
                    {typeof e === "string"
                      ? e
                      : `${e.row != null ? `第 ${e.row} 行：` : ""}${e.message || "内容有误，请核对后重试"}`}
                  </p>
                ))}
              />
            )}
          </>
        )}
        {error && <Alert type="error" message={error} />}
      </Modal>
    </>
  );
}
export async function compressPhoto(file: File): Promise<File> {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size < 600 * 1024
  )
    return file;
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * ratio);
  canvas.height = Math.round(bitmap.height * ratio);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.82),
  );
  return blob
    ? new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
        type: "image/jpeg",
      })
    : file;
}
function useProjectFileUpload(projectId: string, ownerKind: string, ownerId: string | undefined, onRefresh: () => void) {
  const [busy, setBusy] = useState(false);
  const uploading = useRef(false);

  const upload = async (selected: FileList | File[]) => {
    const files = Array.from(selected);
    if (uploading.current || !files.length) return;
    uploading.current = true;
    setBusy(true);
    let saved = 0;
    try {
      for (const input of files) {
        const file = await compressPhoto(input);
        const form = new FormData();
        form.append("file", file);
        form.append("owner_kind", ownerKind);
        if (ownerId) form.append("owner_id", ownerId);
        await api(`/projects/${projectId}/files`, { method: "POST", body: form });
        saved++;
      }
      message.success("文件已上传");
    } catch (error) {
      const reason = (error as Error).message;
      message.error(saved ? `已上传 ${saved} 个文件。「${files[saved].name}」上传失败，${reason}` : reason);
    } finally {
      try {
        if (saved) await onRefresh();
      } catch {
        message.warning("文件已保存，暂时无法刷新列表");
      }
      uploading.current = false;
      setBusy(false);
    }
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) void upload(event.target.files);
    event.target.value = "";
  };
  return { busy, upload, onFileChange };
}

export function DocumentUploadButton({ projectId, ownerId, onRefresh, label }: {
  projectId: string; ownerId: string; onRefresh: () => void; label: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const { busy, onFileChange } = useProjectFileUpload(projectId, "document", ownerId, onRefresh);
  return (
    <>
      <Button
        className="document-upload-button"
        aria-label={label}
        aria-busy={busy}
        icon={<UploadOutlined />}
        loading={busy}
        onClick={event => {
          event.stopPropagation();
          picker.current?.click();
        }}
      >
        上传
      </Button>
      <input hidden ref={picker} type="file" multiple disabled={busy} aria-label={label}
        onClick={event => event.stopPropagation()} onChange={onFileChange} />
    </>
  );
}

export function FileArea({
  projectId,
  files,
  ownerKind,
  ownerId,
  onRefresh,
  compact = false,
  readOnly = false,
}: {
  projectId: string;
  files: Row[];
  ownerKind: string;
  ownerId?: string;
  onRefresh: () => void;
  compact?: boolean;
  readOnly?: boolean;
}) {
  const { busy, upload, onFileChange } = useProjectFileUpload(projectId, ownerKind, ownerId, onRefresh);
  return (
    <div
      className={`file-area ${compact ? "compact" : ""}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!readOnly) void upload(e.dataTransfer.files);
      }}
    >
      {files.map((f) => (
        <div className="file-entry" key={f.id}>
          <FileOutlined />
          <div className="file-details">
            <a className="link-button" href={filePreviewHref("files", f.id)} target="_blank" rel="noopener">
              {f.filename}
            </a>
            <small>
              {Math.max(1, Math.round(f.size / 1024))} KB ·{" "}
              <Person
                name={f.created_by_name || f.uploader_name || f.created_by}
              />{" "}
              · {dateText(f.created_at)}
            </small>
          </div>
          <Button
            type="text"
            aria-label="下载文件"
            icon={<DownloadOutlined />}
            onClick={() => download(`/files/${f.id}`)}
          />
          {!readOnly && <Button
            type="text"
            aria-label="删除文件"
            icon={<DeleteOutlined />}
            onClick={async () => {
              try {
                await remove(`/files/${f.id}`);
                onRefresh();
                message.success({
                  content: (
                    <span>
                      文件已删除{" "}
                      <Button
                        type="link"
                        onClick={async () => {
                          await post(`/files/${f.id}/restore`);
                          onRefresh();
                          message.destroy();
                        }}
                      >
                        撤销
                      </Button>
                    </span>
                  ),
                  duration: 7,
                });
              } catch (e) {
                message.error((e as Error).message);
              }
            }}
          />}
        </div>
      ))}
      {!readOnly && <div className="file-upload-actions">
        <label className="file-button">
          <UploadOutlined />
          {busy ? "正在上传…" : "上传文件"}
          <input
            type="file"
            multiple
            disabled={busy}
            onChange={onFileChange}
          />
        </label>
        <label className="file-button camera-button">
          <CameraOutlined />
          拍照
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={busy}
            onChange={onFileChange}
          />
        </label>
        {!compact && (
          <span className="muted">也可拖放到这里 · 单个文件不超过 200 MB</span>
        )}
      </div>}
    </div>
  );
}
