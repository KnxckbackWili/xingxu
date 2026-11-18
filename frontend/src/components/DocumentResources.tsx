import { useState } from "react";
import { Input } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { FileArea } from "./Shared";
import type { DocumentResource, DocumentResourceUse } from "./documentFiles";

function ResourceUse({ use }: { use: DocumentResourceUse }) {
  return <div className="document-resource-use">
    <span className="document-resource-kind">{use.kind}</span>
    <span>{[use.context, use.name].filter(Boolean).join(" · ")}</span>
    {use.note && <small>{use.note}</small>}
  </div>;
}

export default function DocumentResources({ resources }: { resources: DocumentResource[] }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = resources.flatMap(resource => {
    const fileMatches = !query || resource.file?.filename?.toLowerCase().includes(query);
    const uses = fileMatches ? resource.uses : resource.uses.filter(use =>
      [use.kind, use.name, use.context, use.note].join(" ").toLowerCase().includes(query));
    return uses.length ? [{ ...resource, uses }] : [];
  });

  return <section className="document-resources" aria-label="参考与样表">
    {resources.length > 0 && <Input className="document-resource-search" allowClear
      aria-label="搜索参考资料与样表" placeholder="搜索文件、事务或样表"
      prefix={<SearchOutlined aria-hidden />} value={search} onChange={event => setSearch(event.target.value)} />}
    {!matches.length && <p className="document-resource-empty">{resources.length ? "没有匹配的参考资料或样表" : "本项目暂无参考资料或空白样表"}</p>}
    <div className="document-resource-list">
      {matches.map(({id, file, uses}) => <article key={id} className="document-resource-row" aria-label={file?.filename || uses[0].name}>
        {file ? <FileArea compact readOnly projectId={file.project_id} ownerKind={file.owner_kind} files={[file]} onRefresh={() => {}} /> :
          <div className="document-resource-missing"><strong>{uses[0].name}</strong><span>文件不可用</span></div>}
        <div className="document-resource-uses">
          <ResourceUse use={uses[0]} />
          {uses.length > 1 && <details>
            <summary>其他 {uses.length - 1} 处用途</summary>
            {uses.slice(1).map((use, index) => <ResourceUse key={index} use={use} />)}
          </details>}
        </div>
      </article>)}
    </div>
  </section>;
}
