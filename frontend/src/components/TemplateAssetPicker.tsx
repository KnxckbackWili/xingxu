import { useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox, Empty, Input, Modal, Radio, Spin } from "antd";
import { UploadOutlined } from "@ant-design/icons";
import { api, download, filePreviewHref } from "../api/client";
import type { Row } from "../api/types";

/** Select actual files from this template's library; uploads do not create submission requirements. */
export function TemplateAssetPicker({ templateId, title, selectedIds, multiple = true, onApply, onCancel }: {
  templateId: string;
  title: string;
  selectedIds: string[];
  multiple?: boolean;
  onApply: (assets: Row[]) => void;
  onCancel: () => void;
}) {
  const [assets, setAssets] = useState<Row[]>([]);
  const [selected, setSelected] = useState(selectedIds);
  const [keyword, setKeyword] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api<Row[]>(`/templates/${templateId}/assets`)
      .then((value) => { if (active) { setAssets(value); setLoaded(true); } })
      .catch((e) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [templateId, attempt]);
  const upload = async (files: FileList | null) => {
    if (!loaded || loading || uploading || !files?.length) return;
    setUploading(true);
    setError("");
    try {
      for (const file of Array.from(files)) {
        const body = new FormData();
        body.append("file", file);
        const asset = await api<Row>(`/templates/${templateId}/assets`, { method: "POST", body });
        setAssets((old) => [...old, asset]);
        setSelected((old) => multiple ? [...old, asset.id] : [asset.id]);
      }
    } catch (e) { setError((e as Error).message); }
    finally { setUploading(false); if (fileInput.current) fileInput.current.value = ""; }
  };
  const visible = assets.filter((asset) => asset.filename.toLowerCase().includes(keyword.trim().toLowerCase()));
  const toggle = (id: string, checked: boolean) => setSelected((old) => multiple
    ? checked ? [...old, id] : old.filter((value) => value !== id)
    : [id]);
  return <Modal open title={title} okText={multiple ? `使用所选资料（${selected.length}）` : "使用此文件"}
    cancelText="取消" onCancel={uploading ? undefined : onCancel} closable={!uploading} maskClosable={!uploading}
    okButtonProps={{ disabled: !loaded || loading || uploading || selected.some((id) => !assets.some((asset) => asset.id === id)) || (!multiple && !selected.length) }}
    cancelButtonProps={{ disabled: uploading }}
    onOk={() => onApply(assets.filter((asset) => selected.includes(asset.id)))}>
    <div className="template-asset-picker">
      <p className="item-empty">从本模板的资料库选择文件，也可以上传新文件。</p>
      <div className="asset-library-tools">
        <Input aria-label="搜索资料库" placeholder="按文件名搜索" value={keyword} onChange={(e) => setKeyword(e.target.value)} allowClear />
        <Button icon={<UploadOutlined />} loading={uploading} disabled={!loaded || loading} onClick={() => fileInput.current?.click()}>上传文件</Button>
        <input ref={fileInput} type="file" multiple={multiple} hidden aria-label="上传模板资料" onChange={(e) => void upload(e.target.files)} />
      </div>
      {error && <Alert type="error" showIcon message={error} action={!loaded && <Button disabled={loading} onClick={() => setAttempt((value) => value + 1)}>重新加载</Button>} />}
      {loading ? <Spin /> : <div className="asset-library-list">
        {!visible.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={assets.length ? "没有匹配的文件" : "资料库还没有文件"} />}
        {visible.map((asset) => <div className="asset-library-row" key={asset.id}>
          {multiple ? <Checkbox aria-label={asset.filename} checked={selected.includes(asset.id)} onChange={(e) => toggle(asset.id, e.target.checked)} />
            : <Radio aria-label={asset.filename} checked={selected.includes(asset.id)} onChange={() => toggle(asset.id, true)} />}
          <a className="asset-library-name" href={filePreviewHref("template-assets", asset.id)} target="_blank" rel="noopener">{asset.filename}</a>
          <Button type="link" onClick={() => download(`/template-assets/${asset.id}`)}>下载</Button>
        </div>)}
      </div>}
    </div>
  </Modal>;
}
