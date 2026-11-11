import { useState } from 'react';
import { Button, Drawer, Empty, Select, Tag } from 'antd';
import { FileTextOutlined } from '@ant-design/icons';
import type { Row } from '../api/types';
import { FileArea } from './Shared';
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

export function RequirementContent({ row, documents, files, vehicles, projectId, onRefresh, columns = false }: {
  row: Row; documents: Row[]; files: Row[]; vehicles: Row[]; projectId: string;
  onRefresh: () => void; columns?: boolean;
}) {
  const [vehicleId, setVehicleId] = useState('');
  const checks: Row[] = row.checks || [];
  const selected = documents.filter(d => !vehicleId || !d.vehicle_id || d.vehicle_id === vehicleId);
  return <div className="requirement-details">
    {row.chapter && <p className="muted">{row.chapter}</p>}
    {row.note && <p className="requirement-note">{row.note}</p>}
    <div className={columns ? 'requirements-columns' : undefined}>
      <section aria-label="检查要求">
        <h3>检查要点</h3>
        {checks.length ? <ol className="requirement-checks">{checks.map((check, index) => <li key={check.id || index}>
          <div><strong>{check.name}</strong> {check.safety && <Tag color="orange">安全</Tag>} {check.required === false && <Tag>选做</Tag>}</div>
          {check.description && <p>{check.description}</p>}
        </li>)}</ol> : <p className="muted">没有单独的检查要点。</p>}
      </section>
      <section aria-label="事项资料">
        <h3>要交的资料 <span className="count-label">{documents.length}</span></h3>
        {documents.some(d => d.vehicle_id) && <Select aria-label="筛选资料车辆" className="requirement-vehicle" value={vehicleId} onChange={setVehicleId} options={[
          { value: '', label: '全部车辆' }, ...vehicles.map(v => ({ value: v.id, label: v.vehicle_no }))
        ]} />}
        {!selected.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这个事项没有资料要求" />}
        {selected.map(doc => <article className="requirement-document" key={doc.id}>
          <div className="requirement-doc-title"><strong>{doc.code && `${doc.code} · `}{doc.name}</strong><Tag>{doc.required === false ? '选交' : '必交'}</Tag></div>
          <p className="muted">{doc.vehicle_id ? vehicles.find(v => v.id === doc.vehicle_id)?.vehicle_no || '每台车一份' : '项目交一份'}{doc.template_no ? ` · 模板编号：${doc.template_no}` : ''}</p>
          {doc.note && <p className="requirement-note">{doc.note}</p>}
          <FileArea compact projectId={projectId} ownerKind="document" ownerId={doc.id} files={files.filter(f => f.owner_kind === 'document' && f.owner_id === doc.id)} onRefresh={onRefresh} />
        </article>)}
      </section>
    </div>
  </div>;
}
