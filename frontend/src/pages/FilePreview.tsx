import { productName } from "../brand";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { LeftOutlined, RightOutlined } from "@ant-design/icons";
import { api } from "../api/client";
import "./file-preview.css";

type Section = { title: string; lines?: string[]; rows?: string[][] };
type EmbeddedImage = { index: number; name: string };
type Preview = {
  filename: string;
  size: number;
  kind: "pdf" | "image" | "video" | "audio" | "document" | "spreadsheet" | "slides" | "text" | "archive" | "unsupported";
  sections?: Section[];
  images?: EmbeddedImage[];
  truncated?: boolean;
  reason?: string;
};

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function columnName(index: number) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

function SectionContent({ section, sheet }: { section: Section; sheet: boolean }) {
  const rows = section.rows ?? [];
  const columns = sheet ? rows.reduce((max, row) => Math.max(max, row.length), 0) : 0;
  return <>
    {!!section.lines?.length && <pre>{section.lines.join("\n")}</pre>}
    {rows.length > 0 && <div className="preview-table-scroll" tabIndex={0} aria-label={section.title || "表格"}>
      <table>
        {columns > 0 && <thead><tr><th scope="col" aria-label="行号" />
          {Array.from({length: columns}, (_, i) => <th key={i} scope="col">{columnName(i)}</th>)}
        </tr></thead>}
        <tbody>{rows.map((row, i) => <tr key={i}>
          {sheet && <th scope="row">{i + 1}</th>}
          {row.map((cell, j) => <td key={j}>{cell}</td>)}
        </tr>)}</tbody>
      </table>
    </div>}
    {!section.lines?.length && !rows.length && <p className="preview-muted">此部分没有可显示的内容。</p>}
  </>;
}

function PreviewSwitcher({label, names, index, onChange}: {
  label: string; names: string[]; index: number; onChange: (index: number) => void;
}) {
  return <div className="preview-switcher">
    <label>{label}<select value={index} onChange={e => onChange(Number(e.target.value))}>
      {names.map((name, i) => <option key={i} value={i}>{name}</option>)}
    </select></label>
    <div className="preview-paging">
      <button type="button" aria-label={`上一个${label}`} disabled={index === 0} onClick={() => onChange(index - 1)}><LeftOutlined /></button>
      <span aria-live="polite">{index + 1} / {names.length}</span>
      <button type="button" aria-label={`下一个${label}`} disabled={index === names.length - 1} onClick={() => onChange(index + 1)}><RightOutlined /></button>
    </div>
  </div>;
}

function EmbeddedPictures({ images, original }: { images: EmbeddedImage[]; original: string }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState<number>();
  const current = images[index];
  return <details className="preview-pictures" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>文件中的插图（{images.length}）</summary>
    {open && <div>
      {images.length > 1 && <PreviewSwitcher label="插图" names={images.map((img, i) => `${i + 1} · ${img.name}`)}
        index={index} onChange={setIndex} />}
      {failed === index ? <p>这张插图无法预览，可下载原文件查看。</p>
        : <img src={original + "/preview/images/" + current.index} alt={current.name}
            onError={() => setFailed(index)} />}
    </div>}
  </details>;
}

function FileContents({ data, original }: { data: Preview; original: string }) {
  const inlineUrl = original + "?preview=1";
  const [index, setIndex] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const sections = data.sections ?? [];
  const paged = data.kind === "spreadsheet" || data.kind === "slides";
  if (mediaError) return <p className="preview-notice">浏览器无法显示该媒体，可下载原文件查看。</p>;
  switch (data.kind) {
    case "pdf": return <iframe className="preview-pdf" title={data.filename} src={inlineUrl} />;
    case "image": return <div className="preview-media"><img src={inlineUrl} alt={data.filename} onError={() => setMediaError(true)} /></div>;
    case "video": return <div className="preview-media"><video src={inlineUrl} controls playsInline preload="metadata" onError={() => setMediaError(true)} /></div>;
    case "audio": return <div className="preview-media"><audio src={inlineUrl} controls preload="metadata" onError={() => setMediaError(true)} /></div>;
    case "unsupported": return <p className="preview-notice">{data.reason || "此格式暂不支持在线预览，请下载原文件查看。"}</p>;
  }
  const active = sections[index];
  return <>
    {!!data.images?.length && <EmbeddedPictures images={data.images} original={original} />}
    {paged && sections.length > 1 && <PreviewSwitcher label={data.kind === "slides" ? "幻灯片" : "工作表"}
      names={sections.map((section, i) => section.title || `第 ${i + 1} 页`)} index={index} onChange={setIndex} />}
    {data.truncated && <p className="preview-notice">预览仅显示部分内容，完整内容可下载原文件查看。</p>}
    <div className={`preview-paper preview-${data.kind}`}>
      {!sections.length && <p>没有可预览的内容。</p>}
      {(paged ? (active ? [active] : []) : sections).map((section, i) => <section key={paged ? index : i}>
        {section.title && (!paged || sections.length <= 1) && <h2>{section.title}</h2>}
        <SectionContent section={section} sheet={data.kind === "spreadsheet"} />
      </section>)}
    </div>
  </>;
}

function Reader({ path }: { path: string }) {
  const [data, setData] = useState<Preview>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError("");
    api<Preview>(path + "/preview", {signal: request.signal})
      .then(result => { if (!request.signal.aborted) setData(result); })
      .catch(failure => { if (!request.signal.aborted) setError(failure.message || "读取文件失败"); });
    return () => request.abort();
  }, [path, attempt]);
  useEffect(() => {
    const previous = document.title;
    document.title = (data ? data.filename + " · " : "") + "文件预览 · " + productName;
    return () => { document.title = previous; };
  }, [data]);
  const original = "/api" + path;
  const inlineUrl = original + "?preview=1";
  return <main className="file-preview-page">
    <header className="preview-header">
      <div className="preview-heading">
        <span className="preview-muted">文件预览{data && ` · ${fileSize(data.size)}`}</span>
        <h1>{data?.filename || (error ? "暂时无法预览" : "正在读取文件…")}</h1>
      </div>
      {data && <nav aria-label="文件操作">
        {data.kind === "pdf" && <a href={inlineUrl}>单独打开 PDF</a>}
        <a className="preview-download" href={original} download>下载原文件</a>
      </nav>}
    </header>
    {error && <div role="alert" className="preview-notice">{error} <button onClick={() => setAttempt(attempt + 1)}>重试</button></div>}
    {data && <FileContents data={data} original={original} />}
  </main>;
}

export default function FilePreview() {
  const { source, id } = useParams();
  if (!id || (source !== "files" && source !== "template-assets"))
    return <main className="file-preview-page"><p>文件链接无效。</p><Link to="/">返回项目总览</Link></main>;
  return <Reader key={source + id} path={`/${source}/${encodeURIComponent(id)}`} />;
}
