import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Input, Tag } from 'antd';
import { ArrowLeftOutlined, DownOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import type { Row, Snapshot } from '../api/types';
import { CheckButton, EmptyState, FileArea } from './Shared';
import { RequirementContent } from './RequirementDetails';
import './project-outline.css';

type NodeKind = 'group' | 'work' | 'step' | 'item' | 'document';
export type ProjectNode = {
  key: string; number: string; name: string; kind: NodeKind;
  row?: Row; fromPath?: boolean; documents: Row[]; children: ProjectNode[];
};
const numberPattern = /^\d+(?:\.\d+)*$/;

/** Reuse the project's copied numbers/paths; never read the live template. */
export function projectOutline(data: Snapshot): ProjectNode[] {
  const nodes = new Map<string, ProjectNode>();
  const owners = new Map<string, ProjectNode>();
  const ensure = (number: string, name?: string) => {
    const key = `number:${number}`;
    let node = nodes.get(key);
    if (!node) {
      node = { key, number, name: name || `事项 ${number}`, kind: 'group', documents: [], children: [] };
      nodes.set(key, node);
    } else if (name && node.kind === 'group') node.name = name;
    if (name) node.fromPath = true;
    return node;
  };
  const ancestors = (row: Row) => {
    const path = String(row.chapter || '');
    for (const match of path.matchAll(/(?:^| \/ )(\d+(?:\.\d+)*) (.*?)(?= \/ \d+(?:\.\d+)* |$)/g)) {
      ensure(match[1], match[2]);
    }
    if (numberPattern.test(row.number || '')) {
      const parts = row.number.split('.');
      for (let depth = 1; depth < parts.length; depth++) ensure(parts.slice(0, depth).join('.'));
    }
  };
  for (const [kind, rows] of [['work', data.work], ['step', data.steps], ['item', data.items]] as const) {
    for (const row of rows) {
      ancestors(row);
      const numbered = numberPattern.test(row.number || '');
      const node: ProjectNode = numbered ? ensure(row.number) : {
        key: `${kind}:${row.id}`, number: '', name: row.name, kind, documents: [], children: [],
      };
      Object.assign(node, { kind, row, name: row.name });
      nodes.set(node.key, node);
      if (kind === 'work' || kind === 'step') owners.set(row.id, node);
    }
  }
  const documentName = (doc: Row) => {
    const vehicle = data.vehicles.find(v => v.id === doc.vehicle_id);
    const suffix = vehicle && ` · ${vehicle.vehicle_no}`;
    return suffix && doc.name.endsWith(suffix) ? doc.name.slice(0, -suffix.length) : doc.name;
  };
  for (const doc of data.documents) {
    ancestors(doc);
    const numbered = numberPattern.test(doc.number || '');
    const owner = owners.get(doc.work_id || doc.step_id);
    // Files attached to a work item stay with that item. Explicit document
    // subitems with their own number keep their position in the outline.
    if (owner && (!numbered || owner.number === doc.number)) {
      owner.documents.push(doc);
      continue;
    }
    const node: ProjectNode = numbered ? ensure(doc.number) : {
      key: `document:${doc.id}`, number: '', name: doc.name,
      kind: 'document' as const, documents: [], children: [],
    };
    if (node.kind === 'group') {
      node.kind = 'document';
      if (!node.fromPath) node.name = documentName(doc);
    }
    node.documents.push(doc);
    if (node.kind === 'document' && !node.fromPath && node.documents.length > 1) {
      const names = new Set(node.documents.map(documentName));
      if (names.size > 1) node.name = '资料清单';
    }
    nodes.set(node.key, node);
  }
  const roots: ProjectNode[] = [];
  for (const node of nodes.values()) {
    const parentNumber = node.number.split('.').slice(0, -1).join('.');
    const parent = parentNumber && nodes.get(`number:${parentNumber}`);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sort = (rows: ProjectNode[]) => {
    rows.sort((a, b) => a.number && b.number ? a.number.localeCompare(b.number, undefined, { numeric: true }) : a.number ? -1 : b.number ? 1 : 0);
    rows.forEach(row => sort(row.children));
  };
  sort(roots);
  return roots;
}

const flatten = (nodes: ProjectNode[]): ProjectNode[] => nodes.flatMap(node => [node, ...flatten(node.children)]);
const kindLabels: Record<NodeKind, string> = { group: '分组', work: '项目做一次', step: '每台车做一次', item: '物品', document: '资料清单' };

export default function ProjectOutline({ data, files, onSave, onMark, onRefresh }: {
  data: Snapshot; files: Row[];
  onSave: (kind: string, row: Row, field: string, from: any, to: any) => Promise<void>;
  onMark: (vehicle: string, step: string, done: boolean) => Promise<void>;
  onRefresh: () => void;
}) {
  const roots = useMemo(() => projectOutline(data), [data]);
  const nodes = flatten(roots);
  const [selectedKey, setSelectedKey] = useState('');
  const [keyword, setKeyword] = useState('');
  const [mobileDetail, setMobileDetail] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const selected = nodes.find(n => n.key === selectedKey) || nodes.find(n => n.kind === 'work' || n.kind === 'step') || nodes[0];
  const select = (node: ProjectNode) => { setSelectedKey(node.key); setMobileDetail(true); };
  const term = keyword.trim().toLowerCase();
  const matches = (node: ProjectNode): boolean => !term || `${node.number} ${node.name} ${node.documents.map(d => d.name).join(' ')}`.toLowerCase().includes(term) || node.children.some(matches);
  const render = (items: ProjectNode[]) => items.filter(matches).map(node => <li key={node.key}>
    <div className={`project-outline-line ${selected?.key === node.key ? 'is-selected' : ''}`}>
      {node.children.length > 0 ? <button className="project-outline-toggle" aria-label={`${collapsed.has(node.key) ? '展开' : '收起'} ${node.name}`} onClick={() => setCollapsed(old => {
        const next = new Set(old); next.has(node.key) ? next.delete(node.key) : next.add(node.key); return next;
      })}>{collapsed.has(node.key) && !term ? <RightOutlined /> : <DownOutlined />}</button> : <span className="project-outline-spacer" />}
      <button className="project-outline-select" aria-label={`查看事项 ${node.number} ${node.name}`.trim()} aria-current={selected?.key === node.key ? 'true' : undefined} onClick={() => select(node)}>
        <span className="project-outline-number">{node.number}</span><span>{node.name}</span>
        {node.kind === 'step' && <small>每车</small>}
      </button>
    </div>
    {node.children.length > 0 && (!collapsed.has(node.key) || term) && <ul>{render(node.children)}</ul>}
  </li>);
  if (!selected) return <EmptyState title="还没有实施事项" description="从模板创建项目，或在工作、车辆和资料页添加内容。" action={<Link to={`/projects/${data.project.id}/work`}>添加工作</Link>} />;
  const row = selected.row;
  const documents = row && (selected.kind === 'work' || selected.kind === 'step')
    ? data.documents.filter(doc => selected.kind === 'work' ? doc.work_id === row.id : doc.step_id === row.id)
    : selected.documents;
  return <div className={`project-outline-workspace ${mobileDetail ? 'show-detail' : ''}`}>
    <aside className="project-outline-nav" aria-label="项目事项大纲">
      <div className="project-outline-search"><strong>实施事项</strong><Input aria-label="查找项目事项" prefix={<SearchOutlined />} value={keyword} onChange={e => setKeyword(e.target.value)} allowClear placeholder="查找事项或资料" /></div>
      <ul className="project-outline-tree">{render(roots)}</ul>
      {term && !roots.some(matches) && <p className="muted">没有找到匹配事项</p>}
    </aside>
    <section className="project-outline-detail" aria-label="当前事项内容" key={selected.key}>
      <Button className="project-outline-back" type="text" icon={<ArrowLeftOutlined />} onClick={() => setMobileDetail(false)}>返回事项大纲</Button>
      <div className="project-outline-title"><span className="muted">{selected.number}</span><h2>{selected.name}</h2><Tag>{kindLabels[selected.kind]}</Tag></div>
      {row?.chapter && <p className="project-outline-path">{row.chapter}</p>}
      {row?.note && <p className="requirement-note">{row.note}</p>}
      {row && selected.kind === 'work' && <div className="project-outline-status"><CheckButton checked={!!row.done} label={`完成 ${row.name}`} by={row.done_by_name} date={row.done_at} onChange={done => onSave('work', row, 'done', row.done, done)} /><span>{row.done ? '这件事已完成' : '完成后在这里打勾'}</span></div>}
      {row && selected.kind === 'step' && <section className="project-outline-vehicles" aria-label="逐车执行进度"><h3>执行进度</h3>{data.vehicles.length ? data.vehicles.map(vehicle => {
        const mark = data.marks.find(m => m.vehicle_id === vehicle.id && m.step_id === row.id);
        return <div key={vehicle.id}><span>{vehicle.vehicle_no}</span><CheckButton checked={!!mark} label={`${vehicle.vehicle_no} ${row.name}`} by={mark?.done_by_name} date={mark?.done_at} onChange={done => onMark(vehicle.id, row.id, done)} /></div>;
      }) : <p className="muted">还没有车辆。<Link to={`/projects/${data.project.id}/vehicles`}>添加车辆</Link></p>}</section>}
      {row && selected.kind === 'item' && <div className="project-outline-item"><p>需求 {row.quantity} {row.unit} · {row.spec || '规格未填写'}</p><p>现场库存 {row.stock_quantity || 0} · 借出未还 {row.borrowed_quantity || 0}</p><Link to={`/projects/${data.project.id}/items`}>打开物品台账与流转记录</Link></div>}
      {selected.children.length > 0 && <section className="project-outline-children"><h3>子事项</h3>{selected.children.map(child => <Button key={child.key} onClick={() => select(child)}>{child.number} {child.name}<RightOutlined /></Button>)}</section>}
      {(selected.kind === 'work' || selected.kind === 'step') && row && <RequirementContent row={{...row, chapter: '', note: ''}} documents={documents} files={files} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} columns />}
      {selected.kind === 'item' && documents.length > 0 && row && <RequirementContent row={{...row, chapter: '', note: ''}} documents={documents} files={files} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} columns />}
      {selected.kind === 'document' && <section className="project-outline-documents" aria-label="要交的资料">{documents.map(doc => <article className="requirement-document" key={doc.id}>
        <div className="requirement-doc-title"><strong>{doc.name}</strong><Tag>{doc.required === false ? '选交' : '必交'}</Tag></div>
        <p className="muted">{doc.vehicle_id ? data.vehicles.find(v => v.id === doc.vehicle_id)?.vehicle_no || '每台车一份' : '项目交一份'}{doc.code ? ` · ${doc.code}` : ''}{doc.template_no ? ` · ${doc.template_no}` : ''}</p>
        {doc.note && <p className="requirement-note">{doc.note}</p>}
        <FileArea compact projectId={data.project.id} ownerKind="document" ownerId={doc.id} files={files.filter(f => f.owner_kind === 'document' && f.owner_id === doc.id)} onRefresh={onRefresh} />
      </article>)}</section>}
    </section>
  </div>;
}
