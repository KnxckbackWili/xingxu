import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Input, Tag } from 'antd';
import { ArrowLeftOutlined, DownOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import type { Row, Snapshot } from '../api/types';
import { CheckButton, EmptyState } from './Shared';
import { DocumentRequirement, RequirementContent } from './RequirementDetails';
import './project-outline.css';

type NodeKind = 'group' | 'work' | 'step' | 'item' | 'document';
export type ProjectNode = {
  key: string; number: string; name: string; kind: NodeKind;
  row?: Row; fromPath?: boolean; documents: Row[]; items: Row[]; children: ProjectNode[];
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
      node = { key, number, name: name || `分类 ${number}`, kind: 'group', documents: [], items: [], children: [] };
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
  for (const [kind, rows] of [['work', data.work], ['step', data.steps]] as const) {
    for (const row of rows) {
      ancestors(row);
      const numbered = numberPattern.test(row.number || '');
      const node: ProjectNode = numbered ? ensure(row.number) : {
        key: `${kind}:${row.id}`, number: '', name: row.name, kind, documents: [], items: [], children: [],
      };
      Object.assign(node, { kind, row, name: row.name });
      nodes.set(node.key, node);
      owners.set(row.id, node);
    }
  }
  for (const row of data.items) {
    const owner = owners.get(row.work_id || row.step_id);
    if (owner) {
      owner.items.push(row);
      continue;
    }
    ancestors(row);
    const node: ProjectNode = numberPattern.test(row.number || '') ? ensure(row.number) : {
      key: `item:${row.id}`, number: '', name: row.name, kind: 'item', documents: [], items: [], children: [],
    };
    Object.assign(node, { kind: 'item', row, name: row.name });
    nodes.set(node.key, node);
  }
  const documentName = (doc: Row) => {
    const vehicle = data.vehicles.find(v => v.id === doc.vehicle_id);
    const suffix = vehicle && ` · ${vehicle.vehicle_no}`;
    return suffix && doc.name.endsWith(suffix) ? doc.name.slice(0, -suffix.length) : doc.name;
  };
  for (const doc of data.documents) {
    const owner = owners.get(doc.work_id || doc.step_id);
    // Association is authoritative: a file's old number never creates another transaction.
    if (owner) {
      owner.documents.push(doc);
      continue;
    }
    ancestors(doc);
    const numbered = numberPattern.test(doc.number || '');
    const node: ProjectNode = numbered ? ensure(doc.number) : {
      key: `document:${doc.id}`, number: '', name: doc.name,
      kind: 'document' as const, documents: [], items: [], children: [],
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
const kindLabels: Record<NodeKind, string> = { group: '分类', work: '项目做一次', step: '每台车做一次', item: '独立物品', document: '独立资料' };
const navigationLabel = (node: ProjectNode) => node.kind === 'group' ? '分类' : node.kind === 'item' ? '物品' : node.kind === 'document' ? '资料' : '事务';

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
  const [pendingOnly, setPendingOnly] = useState(false);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const supportingFiles = new Set([
    ...data.documents.map(doc => doc.blank_file_id),
    ...[...data.work, ...data.steps].flatMap(row => (row.reference_docs || []).map((ref: Row) => ref.file_id)),
  ].filter(Boolean));
  const submittedFiles = files.filter(file => !file.deleted_at && !supportingFiles.has(file.id));
  const hasSubmission = (doc: Row) => submittedFiles.some(file => file.owner_kind === 'document' && file.owner_id === doc.id);
  const stateFor = (node: ProjectNode) => {
    const pendingDocuments = node.documents.filter(doc => doc.required !== false && !hasSubmission(doc)).length;
    const pendingItems = node.items.filter(item => !item.arrived).length;
    const gaps = [pendingDocuments ? `资料待交 ${pendingDocuments}` : '', pendingItems ? `待到货 ${pendingItems}` : ''].filter(Boolean);
    if (node.kind === 'work') return { label: node.row?.done ? '已完成' : '待办', pending: !node.row?.done || !!gaps.length, gaps };
    if (node.kind === 'step') {
      const done = data.vehicles.filter(vehicle => data.marks.some(mark => mark.vehicle_id === vehicle.id && mark.step_id === node.row?.id && !mark.deleted_at)).length;
      return { label: data.vehicles.length ? `已做 ${done} / ${data.vehicles.length} 台` : '暂无车辆', pending: !data.vehicles.length || done < data.vehicles.length || !!gaps.length, gaps };
    }
    if (node.kind === 'item') return { label: node.row?.arrived ? '已到货' : '待到货', pending: !node.row?.arrived || !!pendingDocuments, gaps };
    if (node.kind === 'document') return { label: `已提交 ${node.documents.filter(hasSubmission).length} / ${node.documents.length}`, pending: !!pendingDocuments, gaps: [] };
    return { label: '', pending: false, gaps: [] };
  };
  const states = new Map(nodes.map(node => [node.key, stateFor(node)]));
  const pendingCount = nodes.filter(node => node.kind !== 'group' && states.get(node.key)?.pending).length;
  const actionableCount = nodes.filter(node => node.kind !== 'group').length;
  const select = (node: ProjectNode) => { setSelectedKey(node.key); setMobileDetail(true); };
  const term = keyword.trim().toLowerCase();
  const matches = (node: ProjectNode): boolean => !term || `${node.number} ${node.name} ${node.row?.chapter || ''} ${node.documents.map(d => d.name).join(' ')} ${node.items.map(item => item.name).join(' ')} ${(node.row?.reference_docs || []).map((ref: Row) => ref.name).join(' ')}`.toLowerCase().includes(term);
  const filterNodes = (items: ProjectNode[]): ProjectNode[] => items.flatMap(node => {
    const children = filterNodes(node.children);
    return (node.kind !== 'group' && matches(node) && (!pendingOnly || states.get(node.key)?.pending)) || children.length
      || (node.kind === 'group' && !pendingOnly && matches(node)) ? [{ ...node, children }] : [];
  });
  const visibleRoots = filterNodes(roots);
  const visibleNodes = flatten(visibleRoots);
  const selected = visibleNodes.find(node => node.key === selectedKey) || visibleNodes.find(node => node.kind !== 'group') || visibleNodes[0];
  const render = (items: ProjectNode[]) => items.map(node => <li key={node.key}>
    <div className={`project-outline-line ${selected?.key === node.key ? 'is-selected' : ''}`}>
      {node.children.length > 0 ? <button className="project-outline-toggle" aria-label={`${collapsed.has(node.key) ? '展开' : '收起'} ${node.name}`} onClick={() => setCollapsed(old => {
        const next = new Set(old); next.has(node.key) ? next.delete(node.key) : next.add(node.key); return next;
      })}>{collapsed.has(node.key) && !term ? <RightOutlined /> : <DownOutlined />}</button> : <span className="project-outline-spacer" />}
      <button className="project-outline-select" aria-label={`查看${navigationLabel(node)} ${node.number} ${node.name}`.replace(/\s+/g, ' ').trim()} aria-current={selected?.key === node.key ? 'true' : undefined} onClick={() => select(node)}>
        <span className="project-outline-node-name"><span className="project-outline-number">{node.number}</span><span>{node.name}</span></span>
        {node.kind !== 'group' && <span className={`project-outline-node-state ${states.get(node.key)?.pending ? 'is-pending' : 'is-complete'}`}>
          <span>{states.get(node.key)?.label}</span>{states.get(node.key)?.gaps.map(gap => <span key={gap}>{gap}</span>)}
        </span>}
      </button>
    </div>
    {node.children.length > 0 && (!collapsed.has(node.key) || term) && <ul>{render(node.children)}</ul>}
  </li>);
  if (!nodes.length) return <EmptyState title="还没有实施事务" description="从模板创建项目，或在工作、车辆和资料页添加内容。" action={<Link to={`/projects/${data.project.id}/work`}>添加工作</Link>} />;
  const row = selected?.row;
  const documents = selected?.documents || [];
  const completedVehicles = row ? data.vehicles.filter(vehicle => data.marks.some(mark => mark.vehicle_id === vehicle.id && mark.step_id === row.id && !mark.deleted_at)).length : 0;
  return <div className={`project-outline-workspace ${mobileDetail ? 'show-detail' : ''}`}>
    <aside className="project-outline-nav" aria-label="项目分类与事务">
      <div className="project-outline-search"><div className="project-outline-nav-heading"><strong>分类与事务</strong><span>{actionableCount} 项</span></div><Input aria-label="查找项目事务" prefix={<SearchOutlined />} value={keyword} onChange={e => setKeyword(e.target.value)} allowClear placeholder="查找事务、资料或物品" />
        <div className="project-outline-filters" role="group" aria-label="筛选事务状态">
          <button aria-pressed={!pendingOnly} onClick={() => setPendingOnly(false)}>全部 <span>{actionableCount}</span></button>
          <button aria-pressed={pendingOnly} onClick={() => setPendingOnly(true)}>待完成 <span>{pendingCount}</span></button>
        </div>
      </div>
      <ul className="project-outline-tree">{render(visibleRoots)}</ul>
      {!visibleRoots.length && <p className="project-outline-no-results">{term ? '没有找到匹配内容' : '所有事务均已完成'}</p>}
    </aside>
    {selected ? <section className="project-outline-detail" aria-label="当前事务内容" key={selected.key}>
      <Button className="project-outline-back" type="text" icon={<ArrowLeftOutlined />} onClick={() => setMobileDetail(false)}>返回分类与事务</Button>
      {row?.chapter && <p className="project-outline-path">{row.chapter}</p>}
      <div className="project-outline-title"><span className="project-outline-heading-number">{selected.number}</span><h2>{selected.name}</h2></div>
      <div className="project-outline-meta"><Tag>{kindLabels[selected.kind]}</Tag>{selected.kind !== 'group' && <span className={states.get(selected.key)?.pending ? 'project-state-pending' : 'project-state-complete'}>{states.get(selected.key)?.label}</span>}</div>
      {row?.note && <p className="requirement-note">{row.note}</p>}
      {row && selected.kind === 'work' && <div className={`project-outline-status ${row.done ? 'is-complete' : ''}`}><CheckButton checked={!!row.done} label={`完成 ${row.name}`} by={row.done_by_name} date={row.done_at} onChange={done => onSave('work', row, 'done', row.done, done)} /><div><strong>{row.done ? '事务已完成' : '确认完成事务'}</strong><span>{row.done ? '需要继续处理时，可取消勾选' : '完成这项工作后勾选，项目进度会同步更新'}</span></div></div>}
      {row && selected.kind === 'step' && <section className="project-outline-vehicles" aria-label="逐车执行进度"><div className="project-outline-section-heading"><h3>逐车执行</h3><span>已完成 <strong>{completedVehicles}</strong> / {data.vehicles.length} 台</span></div>{data.vehicles.length ? <>
        <div className="project-outline-progress" role="progressbar" aria-label="车辆完成进度" aria-valuenow={completedVehicles} aria-valuemin={0} aria-valuemax={data.vehicles.length}><span style={{width: `${completedVehicles / data.vehicles.length * 100}%`}} /></div>
        <div className="project-outline-vehicle-grid">{data.vehicles.map(vehicle => {
          const mark = data.marks.find(m => m.vehicle_id === vehicle.id && m.step_id === row.id && !m.deleted_at);
          return <div className={`project-outline-vehicle ${mark ? 'is-complete' : ''}`} key={vehicle.id}><div><strong>{vehicle.vehicle_no}</strong><span>{mark ? '已完成' : '待完成'}</span></div><CheckButton checked={!!mark} label={`${vehicle.vehicle_no} ${row.name}`} by={mark?.done_by_name} date={mark?.done_at} onChange={done => onMark(vehicle.id, row.id, done)} /></div>;
        })}</div>
      </> : <p className="muted">还没有车辆。<Link to={`/projects/${data.project.id}/vehicles`}>添加车辆</Link></p>}</section>}
      {row && selected.kind === 'item' && <div className="project-outline-item"><p>需求 {row.quantity} {row.unit} · {row.spec || '规格未填写'}</p><p>现场库存 {row.stock_quantity || 0} · 借出未还 {row.borrowed_quantity || 0}</p><Link to={`/projects/${data.project.id}/items`}>打开物品台账与流转记录</Link></div>}
      {selected.children.length > 0 && <section className="project-outline-children"><h3>{selected.kind === 'group' ? '分类内的事务' : '关联事务'}</h3>{selected.children.map(child => <Button key={child.key} onClick={() => select(child)}>{child.number} {child.name}<RightOutlined /></Button>)}</section>}
      {(selected.kind === 'work' || selected.kind === 'step') && row && <RequirementContent row={{...row, chapter: '', note: ''}} documents={documents} files={submittedFiles} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} items={selected.items} onItemArrival={(item, arrived) => onSave('items', item, 'arrived', item.arrived, arrived)} columns />}
      {selected.kind === 'item' && documents.length > 0 && row && <RequirementContent row={{...row, chapter: '', note: ''}} documents={documents} files={submittedFiles} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} columns />}
      {selected.kind === 'document' && <section className="project-outline-documents" aria-label="待提交资料">{documents.map(doc => <DocumentRequirement key={doc.id} doc={doc} files={submittedFiles} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} />)}</section>}
    </section> : <section className="project-outline-detail" aria-label="当前事务内容"><Button className="project-outline-back" type="text" icon={<ArrowLeftOutlined />} onClick={() => setMobileDetail(false)}>返回分类与事务</Button><EmptyState title={term ? '没有匹配的事务' : '当前没有待完成事务'} description={term ? '试试其他关键词，或切换到全部事务。' : '执行、必交资料和采购到货均已处理。'} /></section>}
  </div>;
}
