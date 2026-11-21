import { useState } from 'react';
import { Button, Drawer, Select, Tag } from 'antd';
import { DownloadOutlined, FileTextOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { download, filePreviewHref } from '../api/client';
import type { Row } from '../api/types';
import { CheckButton, FileArea } from './Shared';
import './requirements.css';

export default function RequirementDetails({ row, documents, files, vehicles, projectId, onRefresh, compact = false }: {
  row: Row; documents: Row[]; files: Row[]; vehicles: Row[]; projectId: string;
  onRefresh: () => void; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const checks: Row[] = row.checks || [];
  return <>
    <Button type={compact ? 'text' : 'default'} icon={<FileTextOutlined />} onClick={() => setOpen(true)}>
      {compact ? `${checks.length} 要点 · ${documents.length} 份资料` : `${row.number ? row.number + ' ' : ''}${row.name}`}
    </Button>
    <Drawer open={open} width={680} onClose={() => setOpen(false)} title={`${row.number || ''} ${row.name}`.trim()}>
      <RequirementContent row={row} documents={documents} files={files} vehicles={vehicles} projectId={projectId} onRefresh={onRefresh} />
    </Drawer>
  </>;
}

export function RequirementContent({ row, documents, files, vehicles, projectId, onRefresh, columns = false, items, onItemArrival }: {
  row: Row; documents: Row[]; files: Row[]; vehicles: Row[]; projectId: string;
  onRefresh: () => void; columns?: boolean; items?: Row[];
  onItemArrival?: (item: Row, arrived: boolean) => Promise<void>;
}) {
  const [vehicleId, setVehicleId] = useState('');
  const checks: Row[] = row.checks || [];
  const references: Row[] = row.reference_docs || [];
  const supportingFiles = new Set([...references.map(ref => ref.file_id), ...documents.map(doc => doc.blank_file_id)].filter(Boolean));
  const submittedFiles = files.filter(file => !file.deleted_at && !supportingFiles.has(file.id));
  const selected = documents.filter(d => !vehicleId || !d.vehicle_id || d.vehicle_id === vehicleId);
  const hasRequirements = references.length > 0 || checks.length > 0 || documents.length > 0 || !!items?.length;
  const submittedCount = documents.filter(doc => submittedFiles.some(file => file.owner_kind === 'document' && file.owner_id === doc.id)).length;
  return <div className="requirement-details">
    {row.chapter && <p className="muted">{row.chapter}</p>}
    {row.note && <p className="requirement-note">{row.note}</p>}
    {!hasRequirements && <p className="requirement-empty">此事务没有额外的资料、采购或检查要求。</p>}
    {hasRequirements && <div className={columns ? 'requirements-columns' : 'requirements-stack'}>
      {documents.length > 0 && <section aria-label="待提交资料" className="requirement-submissions">
        <div className="requirement-section-heading"><h3>提交资料 <span className="count-label">{documents.length}</span></h3><span>已提交 {submittedCount} / {documents.length}</span></div>
        {documents.some(d => d.vehicle_id) && <Select aria-label="筛选资料车辆" className="requirement-vehicle" value={vehicleId} onChange={setVehicleId} options={[
          { value: '', label: '全部车辆' }, ...vehicles.map(v => ({ value: v.id, label: v.vehicle_no }))
        ]} />}
        {!selected.length && <p className="requirement-empty">该车辆没有需提交的资料。</p>}
        {selected.map(doc => <DocumentRequirement key={doc.id} doc={doc} files={submittedFiles} vehicles={vehicles} projectId={projectId} onRefresh={onRefresh} />)}
      </section>}
      {!!items?.length && <section aria-label="采购物品" className="requirement-purchases">
        <div className="requirement-section-heading"><h3>采购物品 <span className="count-label">{items.length}</span></h3><span>已到货 {items.filter(item => item.arrived).length} / {items.length}</span></div>
        {items.map(item => <article key={item.id} className="requirement-purchase">
          <div className="requirement-doc-title"><strong>{item.name}</strong>{onItemArrival ? <CheckButton checked={!!item.arrived} label={`到货 ${item.name}`} by={item.arrived_by_name} date={item.arrived_at} onChange={arrived => onItemArrival(item, arrived)} /> : <Tag>{item.arrived ? '已到货' : '待到货'}</Tag>}</div>
          <p>需求 {item.quantity ?? '待定'} {item.unit || '件'} · {item.arrived ? '已到货' : '待到货'}</p>
          {item.spec && <p className="muted">{item.spec}</p>}
          <p className="muted">现场库存 {item.stock_quantity ?? 0} {item.unit || '件'} · 借出未还 {item.borrowed_quantity ?? 0} {item.unit || '件'}</p>
          <Link to={`/projects/${projectId}/items`}>查看库存与流转记录</Link>
        </article>)}
      </section>}
      {references.length > 0 && <section aria-label="可查看资料" className="transaction-resources">
        <h3>可查看资料 <span className="count-label">{references.length}</span></h3>
        <ul className="requirement-references">{references.map(ref => <li key={ref.id}>
          {ref.file_id ? <>
            <Button type="link" href={filePreviewHref('files', ref.file_id)} target="_blank" rel="noopener" icon={<FileTextOutlined aria-hidden />}>{ref.name || '参考资料'}</Button>
            <Button type="text" icon={<DownloadOutlined aria-hidden />} aria-label={`下载${ref.name || '参考资料'}`} onClick={() => download(`/files/${encodeURIComponent(ref.file_id)}`)} />
          </> : <strong>{ref.name || '参考资料'}</strong>}
          {ref.note && <p className="requirement-note">{ref.note}</p>}
        </li>)}</ul>
      </section>}
      <RequirementChecks checks={checks} />
    </div>}
  </div>;
}

export function RequirementChecks({ checks, inline, ariaHidden }: {
  checks?: Row[]; inline?: boolean; ariaHidden?: boolean;
}) {
  if (!checks?.length) return null;
  return <section aria-label="检查要求" aria-hidden={ariaHidden} className={inline ? 'transaction-inline-checks' : undefined}>
    <h3>检查要点 <span className="count-label">{checks.length}</span></h3>
    <ol className="requirement-checks">
      {checks.map((check, index) => <li key={check.id || index}>
        <strong>{check.name}</strong>
        {check.safety && <Tag className="requirement-safety">安全</Tag>}
        <Tag>{check.required === false ? '选做' : '必做'}</Tag>
        {check.description?.trim() && <p>{check.description}</p>}
      </li>)}
    </ol>
  </section>;
}

export function DocumentRequirement({ doc, files, vehicles, projectId, onRefresh }: {
  doc: Row; files: Row[]; vehicles: Row[]; projectId: string; onRefresh: () => void;
}) {
  const submissions = files.filter(file => !file.deleted_at && file.owner_kind === 'document' && file.owner_id === doc.id && file.id !== doc.blank_file_id);
  return <article className="requirement-document">
    <div className="requirement-doc-title"><strong>{doc.code && `${doc.code} · `}{doc.name}</strong><div className="requirement-doc-badges"><Tag>{doc.required === false ? '选交' : '必交'}</Tag><span className={`requirement-submission-state ${submissions.length ? 'is-submitted' : doc.required === false ? 'is-optional' : 'is-pending'}`}>{submissions.length ? '已提交' : doc.required === false ? '未提交（选交）' : '待提交'}</span></div></div>
    <p className="muted">{doc.vehicle_id ? vehicles.find(v => v.id === doc.vehicle_id)?.vehicle_no || '每台车一份' : '项目交一份'}{doc.template_no ? ` · 模板编号：${doc.template_no}` : ''}</p>
    {doc.note && <p className="requirement-note">{doc.note}</p>}
    {doc.blank_file_id && <div className="requirement-file-actions">
      <Button className="requirement-blank" href={filePreviewHref('files', doc.blank_file_id)} target="_blank" rel="noopener" icon={<FileTextOutlined aria-hidden />}>查看空白模板</Button>
      <Button type="text" aria-label="下载空白模板" icon={<DownloadOutlined aria-hidden />} onClick={() => download(`/files/${encodeURIComponent(doc.blank_file_id)}`)} />
    </div>}
    <FileArea compact projectId={projectId} ownerKind="document" ownerId={doc.id} files={submissions} onRefresh={onRefresh} />
  </article>;
}
