import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Drawer, Input, Select, Tag } from 'antd';
import { CarOutlined, DownOutlined, RightOutlined, SearchOutlined } from '@ant-design/icons';
import { collectDocumentFiles } from './documentFiles';
import { dateText, type Row, type Snapshot } from '../api/types';
import { post } from '../api/client';
import { CheckButton, EmptyState } from './Shared';
import Person from './Person';
import { AddRow, EditableCell } from './EditableGrid';
import TransactionTools, { useTransactionGuard } from './TransactionTools';
import { DocumentRequirement, RequirementChecks, RequirementContent } from './RequirementDetails';
import { projectOutline, transactionCategory, flattenTasks, type ListedTask, type ProjectNode } from './projectOutlineModel';
import './project-outline.css';
export { projectOutline } from './projectOutlineModel';
export type { ProjectNode } from './projectOutlineModel';

const foldOptions = [
  { mode: 'auto', label: '收起完成' },
  { mode: 'closed', label: '全部收起' },
  { mode: 'open', label: '全部展开' },
] as const;
type FoldMode = typeof foldOptions[number]['mode'];
type CategoryMode = FoldMode | 'documents' | 'items';
type ListView = { mode: FoldMode; categories: Map<string, CategoryMode> };
const collapsedView: ListView = { mode: 'closed', categories: new Map() };
const matchingView: ListView = { mode: 'open', categories: new Map() };

const kindLabels = { work: '项目一次', step: '每车一次', item: '历史物品', document: '历史资料', group: '分类' };
const completionName = (row: Row, users?: Row[]) => row.done_by_name || users?.find(user => user.id === row.done_by)?.display_name;
function CompletionInfo({ row, users, showDone = false }: { row: Row; users?: Row[]; showDone?: boolean }) {
  return <div className="transaction-completion" aria-label="完成记录">{showDone && <span className="transaction-done-label">已办理</span>}<span><span className="completion-label">完成人</span> <Person name={completionName(row, users)} fallback="未记录" /></span><span><span className="completion-label">完成时间</span> <time dateTime={row.done_at || undefined}>{row.done_at ? dateText(row.done_at) : '未记录'}</time></span></div>;
}

export default function ProjectOutline({ data, files, onSave, onMark, onRefresh }: {
  data: Snapshot; files: Row[];
  onSave: (kind: string, row: Row, field: string, from: any, to: any) => Promise<void>;
  onMark: (vehicle: string, step: string, done: boolean) => Promise<void>;
  onRefresh: () => Promise<unknown>;
}) {
  const listed = useMemo(() => flattenTasks(projectOutline(data)), [data]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [params, setParams] = useSearchParams();
  const pendingOnly = params.get('pending') === '1';
  const scope = ['project', 'vehicle'].includes(params.get('scope') || '') ? params.get('scope')! : '';
  const [selectedKey, setSelectedKey] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [detailSection, setDetailSection] = useState('');
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [browseView, setBrowseView] = useState(collapsedView);
  const [searchView, setSearchView] = useState<{ query: string; view: ListView }>();
  const [dirtyTasks, setDirtyTasks] = useState(new Map<string, ListedTask>());
  const [quickDirty, setQuickDirty] = useState(new Set<string>());
  const quickCategories = useRef(new Map<string, { name: string; chapter: string }>());
  const [toolsDirty, setToolsDirty] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const lastFocusedRow = useRef<{ row: HTMLElement; category: HTMLElement }>();
  useLayoutEffect(() => {
    const previous = lastFocusedRow.current;
    if (!previous || previous.row.isConnected) return;
    lastFocusedRow.current = undefined;
    if (document.activeElement !== document.body) return;
    const groupButton = previous.category.isConnected && previous.category.querySelector<HTMLButtonElement>('.transaction-category-toggle');
    const target = groupButton || listRef.current?.parentElement?.querySelector<HTMLButtonElement>('.project-outline-filters button[aria-pressed=true]');
    target?.focus({ preventScroll: true });
  }, [data, files, dirtyTasks]);
  const busyRef = useRef(false);
  const writing = useRef(0);
  const selectedSnapshot = useRef<ProjectNode>();
  const guard = useTransactionGuard(!!dirtyTasks.size || !!quickDirty.size || toolsDirty, busyRef, () => { setDirtyTasks(new Map()); setQuickDirty(new Set()); quickCategories.current.clear(); setEditorVersion(value => value + 1); });
  const updateFilter = (key: string, value: string) => setParams(old => { const next = new URLSearchParams(old); value ? next.set(key, value) : next.delete(key); return next; }, { replace: true });
  const clearFilters = () => { setKeyword(''); setParams(old => { const next = new URLSearchParams(old); next.delete('scope'); next.delete('pending'); return next; }, { replace: true }); };
  const withWrite = async (action: () => Promise<unknown>) => {
    writing.current += 1; busyRef.current = true;
    try { await action(); } finally { writing.current -= 1; busyRef.current = writing.current > 0; }
  };
  // Each editing row stays in its original group through filtering and polling.
  const entries = listed.map(entry => {
    const editing = dirtyTasks.get(entry.node.key);
    return editing ? { ...editing, node: entry.node } : entry;
  });
  for (const [key, entry] of dirtyTasks) if (!entries.some(row => row.node.key === key)) entries.push(entry);
  useEffect(() => {
    const root = listRef.current; if (!root) return;
    const observer = new MutationObserver(() => setDirtyTasks(previous => {
      const next = new Map(previous);
      for (const key of next.keys()) {
        const row = [...root.querySelectorAll<HTMLElement>('[data-task-key]')].find(element => element.dataset.taskKey === key);
        if (row && !row.querySelector('.edit-cell.editing')) next.delete(key);
      }
      return next.size === previous.size ? previous : next;
    }));
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  const { submissions } = useMemo(() => collectDocumentFiles(data, files), [data, files]);
  const submittedFiles = [...submissions.values()].flat();
  const hasSubmission = (doc: Row) => submissions.has(doc.id);
  const vehicleDone = (node: ProjectNode) => data.vehicles.filter(vehicle => data.marks.some(mark => mark.vehicle_id === vehicle.id && mark.step_id === node.row?.id && !mark.deleted_at)).length;
  const stateFor = (node: ProjectNode) => {
    const required = node.documents.filter(doc => doc.required !== false);
    const docs = required.filter(doc => !hasSubmission(doc)).length;
    const items = node.items.filter(item => !item.arrived).length;
    const pending = node.kind === 'work' ? !node.row?.done : node.kind === 'step' ? !data.vehicles.length || vehicleDone(node) < data.vehicles.length : node.kind === 'item' ? !node.row?.arrived : docs > 0;
    return { docs, required: required.length, items, executionPending: pending, pending: pending || docs > 0 || items > 0 };
  };
  const inScope = (node: ProjectNode) => !scope || node.kind === (scope === 'project' ? 'work' : 'step');
  const term = keyword.trim().toLowerCase();
  // Search and pending filters reveal their matches without changing the normal list.
  const query = term || pendingOnly ? JSON.stringify([term, pendingOnly, scope]) : '';
  const view = query ? (searchView?.query === query ? searchView.view : matchingView) : browseView;
  const changeView = (next: ListView) => {
    if (query) setSearchView({ query, view: next });
    else setBrowseView(next);
  };
  const setCategory = (key: string, mode: CategoryMode) => {
    const categories = new Map(view.categories);
    if (view.mode === mode || categories.get(key) === mode) categories.delete(key);
    else categories.set(key, mode);
    const apply = () => changeView({ ...view, categories });
    const editingHere = quickDirty.has(key) || [...dirtyTasks.values()].some(task => task.categoryKey === key);
    if (mode === 'closed' && editingHere) guard(apply);
    else apply();
  };
  const matches = ({ node, category }: ListedTask) => !term || [
    node.name, node.number, category, node.row?.note,
    ...node.documents.map(doc => doc.name), ...node.items.map(item => item.name),
    ...(node.row?.reference_docs || []).map((ref: Row) => ref.name),
    ...(node.row?.checks || []).map((check: Row) => `${check.name} ${check.description || ''}`),
  ].join(' ').toLowerCase().includes(term);
  const evaluated = entries.map(entry => ({ ...entry, state: stateFor(entry.node) }));
  const scoped = evaluated.filter(entry => inScope(entry.node));
  const count = scoped.length;
  const pendingCount = scoped.filter(entry => entry.state.pending).length;
  const groups = new Map<string, { name: string; chapter: string; rows: typeof evaluated }>();
  for (const entry of evaluated) {
    if (!groups.has(entry.categoryKey)) groups.set(entry.categoryKey, { name: entry.category, chapter: entry.chapter, rows: [] });
    if (dirtyTasks.has(entry.node.key) || inScope(entry.node) && matches(entry) && (!pendingOnly || entry.state.pending)) groups.get(entry.categoryKey)!.rows.push(entry);
  }
  if (!entries.length) groups.set('uncategorized', { name: '', chapter: '', rows: [] });
  for (const key of quickDirty) if (!groups.has(key)) groups.set(key, { name: quickCategories.current.get(key)?.name || '', chapter: quickCategories.current.get(key)?.chapter || '', rows: [] });
  const visibleGroups = [...groups].filter(([key, group]) => group.rows.length || quickDirty.has(key) || !entries.length);
  const groupLabel = (group: { name: string; chapter: string }) => [...groups.values()].filter(other => other.name === group.name).length > 1 ? group.chapter || group.name : group.name;
  const jumpToCategory = (key: string) => {
    const heading = document.getElementById(`transaction-category-${key}`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'start' });
  };
  const selected = listed.find(entry => entry.node.key === selectedKey)?.node || (selectedSnapshot.current?.key === selectedKey ? selectedSnapshot.current : undefined);
  const openDetails = (node: ProjectNode, section = '') => guard(() => { selectedSnapshot.current = node; setSelectedKey(node.key); setDetailSection(section); setDrawerOpen(true); });
  useEffect(() => {
    if (!drawerOpen || !detailSection) return;
    const id = window.setTimeout(() => document.querySelector(`.transaction-detail-content [aria-label="${detailSection}"]`)?.scrollIntoView?.({ block: 'start' }), 250);
    return () => window.clearTimeout(id);
  }, [drawerOpen, detailSection, selectedKey]);
  const toggleVehicles = (key: string) => setExpanded(old => { const next = new Set(old); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const vehiclesFor = (node: ProjectNode) => <div className="transaction-vehicle-grid" aria-label={`${node.name}逐车进度`}>{data.vehicles.length ? data.vehicles.map(vehicle => {
    const mark = data.marks.find(row => row.vehicle_id === vehicle.id && row.step_id === node.row?.id && !row.deleted_at);
    return <div key={vehicle.id}><span>{vehicle.vehicle_no}</span><CheckButton checked={!!mark} label={`${vehicle.vehicle_no} ${node.name}`} by={mark && completionName(mark, data.users)} date={mark?.done_at} onChange={done => onMark(vehicle.id, node.row!.id, done)} />{mark && <CompletionInfo row={mark} users={data.users} />}</div>;
  }) : <p className="muted">还没有车辆。<Link to={`/projects/${data.project.id}/vehicles`}>添加车辆</Link></p>}</div>;
  const summary = (node: ProjectNode, state: ReturnType<typeof stateFor>, gapsOnly: boolean) => {
    const references = node.row?.reference_docs?.length || 0;
    return <div className="transaction-summary">
      {node.kind === 'step' && <Button type="text" className="transaction-vehicle-toggle"
        aria-label={`${expanded.has(node.key) ? '收起' : '展开'}${node.name}逐车执行`} aria-expanded={expanded.has(node.key)}
        onClick={() => toggleVehicles(node.key)}>
        逐车已做 {vehicleDone(node)}/{data.vehicles.length} 台 <DownOutlined aria-hidden />
      </Button>}
      {!gapsOnly && references > 0 && <Button type="text" onClick={() => openDetails(node, '可查看资料')}>参考资料 {references}</Button>}
      {node.documents.length > 0 && (!gapsOnly || state.docs > 0) && <Button type="text" className={state.docs ? 'has-gap' : ''} onClick={() => openDetails(node, '待提交资料')}>{state.docs ? `资料待交 ${state.docs}` : `资料已交 ${node.documents.filter(hasSubmission).length}/${node.documents.length}`}</Button>}
      {node.items.length > 0 && (!gapsOnly || state.items > 0) && <Button type="text" className={state.items ? 'has-gap' : ''} onClick={() => openDetails(node, '采购物品')}>{state.items ? `待到货 ${state.items}` : `已到货 ${node.items.length}`}</Button>}
    </div>;
  };
  return <div className="project-transactions">
    <TransactionTools data={data} selected={selected} actionsTarget={actionsTarget} onDeleted={() => setDrawerOpen(false)} onRefresh={onRefresh} beforeOpen={guard} onDirty={setToolsDirty} busyRef={busyRef} onCreated={key => { clearFilters(); setSelectedKey(key); setDrawerOpen(true); }}>
      {(openAdd, openTools) => <>
        <div className="transaction-filters">
          <Input aria-label="查找项目事务" prefix={<SearchOutlined />} value={keyword} onChange={event => { const value = event.target.value; guard(() => setKeyword(value)); }} allowClear placeholder="搜事务、资料、物品" />
          <Button type="primary" onClick={openAdd}>添加事务</Button>
          <div className="project-outline-filters" role="group" aria-label="筛选事务状态">
            <button aria-pressed={!pendingOnly} onClick={() => guard(() => updateFilter('pending', ''))}>全部 <span>{count}</span></button>
            <button aria-pressed={pendingOnly} title="包含尚未执行、缺少必交资料或采购未到货的事务" onClick={() => guard(() => updateFilter('pending', '1'))}>待完成 <span>{pendingCount}</span></button>
          </div>
          <Button type="text" className="transaction-filter-toggle" aria-expanded={filtersOpen} aria-controls="transaction-filter-options" aria-label="筛选与工具" onClick={() => setFiltersOpen(!filtersOpen)}>
            {scope === 'project' ? '仅项目事务' : scope === 'vehicle' ? '仅逐车事务' : '筛选与工具'} <DownOutlined aria-hidden />
          </Button>
        </div>
        {filtersOpen && <div id="transaction-filter-options" className="transaction-filter-options">
          <Select aria-label="事务执行范围" value={scope} onChange={value => guard(() => updateFilter('scope', value))} options={[{value:'',label:'全部执行范围'},{value:'project',label:'项目做一次'},{value:'vehicle',label:'每台车做一次'}]} />
          {visibleGroups.length > 1 && <div className="transaction-jump">
            <select aria-label="定位分类" value="" onChange={event => jumpToCategory(event.target.value)}>
              <option value="" disabled>定位分类</option>
              {visibleGroups.map(([key, group]) => <option key={key} value={key}>{groupLabel(group) || '未分类'}</option>)}
            </select>
            <DownOutlined aria-hidden />
          </div>}
          <Button onClick={openTools}>导入、导出与整理</Button>
        </div>}
      </>}
    </TransactionTools>
    {visibleGroups.length > 0 && <div className="transaction-fold-toolbar" role="group" aria-label="分类显示">
      <span>分类显示</span>
      <div>{foldOptions.map(option => <button type="button" key={option.mode}
        aria-pressed={view.mode === option.mode && !view.categories.size}
        onClick={() => {
          const apply = () => changeView({ mode: option.mode, categories: new Map() });
          if (option.mode === 'closed' && (dirtyTasks.size > 0 || quickDirty.size > 0)) guard(apply);
          else apply();
        }}>
        {option.label}
      </button>)}</div>
    </div>}
    <div className="transaction-categories" ref={listRef} onFocusCapture={event => {
      const row = event.target.closest<HTMLElement>('[data-task-key]');
      const category = row?.closest<HTMLElement>('.transaction-category');
      lastFocusedRow.current = row && category ? { row, category } : undefined;
    }}>
      {visibleGroups.map(([key, group]) => {
        const label = groupLabel(group) || '未分类';
        const mode = view.categories.get(key) || view.mode;
        const totals = group.rows.reduce((sum, { node, state }) => {
          sum.done += Number(!state.executionPending);
          sum.required += state.required;
          sum.docsMissing += state.docs;
          sum.itemsMissing += state.items;
          sum.optional += node.documents.length - state.required;
          sum.optionalSent += node.documents.filter(doc => doc.required === false && hasSubmission(doc)).length;
          return sum;
        }, { done: 0, required: 0, docsMissing: 0, itemsMissing: 0, optional: 0, optionalSent: 0 });
        const visibleRows = group.rows.filter(({ node, state }) => {
          if (dirtyTasks.has(node.key)) return true;
          switch (mode) {
            case 'closed': return false;
            case 'open': return true;
            case 'documents': return state.docs > 0;
            case 'items': return state.items > 0;
            case 'auto': return state.executionPending;
          }
        });
        const isOpen = visibleRows.length > 0 || quickDirty.has(key) || (!group.rows.length && mode !== 'closed');
        const rowsId = `transaction-rows-${encodeURIComponent(key)}`;
        const showMore = isOpen && visibleRows.length < group.rows.length;
        return <section className="transaction-category" aria-label={`分类 ${label}`} key={`${key}:${editorVersion}`}>
          <header className="transaction-category-header">
            <h2 id={`transaction-category-${key}`} tabIndex={-1}>
              <button type="button" className="transaction-category-toggle" aria-expanded={isOpen}
                aria-label={`${isOpen ? '收起' : '展开'}分类 ${label}`} aria-controls={rowsId}
                onClick={() => setCategory(key, isOpen ? 'closed' : 'open')}>
                <RightOutlined aria-hidden />{label}
              </button>
            </h2>
            <div className="transaction-group-progress">
              {showMore ? <button className="transaction-category-progress" type="button" title="展开此分类的全部事务"
                onClick={() => setCategory(key, 'open')}>已办理 {totals.done}/{group.rows.length}<DownOutlined aria-hidden /></button>
                : <span>已办理 {totals.done}/{group.rows.length}</span>}
            </div>
            <div className="transaction-category-status">
              {totals.required > 0 && <span>必交资料已交 {totals.required - totals.docsMissing}/{totals.required}</span>}
              {totals.optional > 0 && <span>选交资料已交 {totals.optionalSent}/{totals.optional}</span>}
              {!totals.required && !totals.optional && !isOpen && <span>无提交要求</span>}
              {totals.docsMissing > 0 && <button type="button" className="transaction-gap-toggle" aria-pressed={mode === 'documents'}
                aria-controls={rowsId} onClick={() => setCategory(key, 'documents')}>资料待交 {totals.docsMissing}</button>}
              {totals.itemsMissing > 0 && <button type="button" className="transaction-gap-toggle" aria-pressed={mode === 'items'}
                aria-controls={rowsId} onClick={() => setCategory(key, 'items')}>待到货 {totals.itemsMissing}</button>}
            </div>
          </header>
          <div id={rowsId}>
            {visibleRows.map(entry => {
              const { node, state } = entry;
              const { row } = node;
              const transaction = !!row && (node.kind === 'work' || node.kind === 'step');
              const kind = node.kind === 'step' ? 'steps' : 'work';
              const followUp = node.kind === 'work' && row?.done && state.pending && !term;
              return <article className={`transaction-row${followUp ? ' transaction-followup' : ''}`} aria-label={`事务 ${node.name}`} data-task-key={node.key} key={node.key}
                onChangeCapture={event => { if ((event.target as HTMLElement).closest('.edit-cell')) setDirtyTasks(old => new Map(old).set(node.key, entry)); }}>
                <div className="transaction-check">
                  {node.kind === 'work' && row
                    ? <CheckButton checked={!!row.done} label={`完成 ${row.name}`} by={completionName(row, data.users)} date={row.done_at} onChange={done => onSave('work', row, 'done', row.done, done)} />
                    : node.kind === 'step' ? <CarOutlined aria-label={kindLabels.step} title={kindLabels.step} /> : <span className="transaction-scope">{kindLabels[node.kind]}</span>}
                </div>
                <div className="transaction-name">
                  {transaction ? <EditableCell label="事务名称" value={row.name} onSave={(from,to) => withWrite(() => onSave(kind, row, 'name', from, to))} /> : <strong>{node.name}</strong>}
                  {node.kind === 'work' && row?.done && !followUp && <span className="transaction-done-label">已办理</span>}
                </div>
                {transaction && <div className="transaction-note">
                  <EditableCell label="办理说明" placeholder="＋说明" value={row.note || ''} onSave={(from,to) => withWrite(() => onSave(kind, row, 'note', from, to))} />
                </div>}
                <Button type="text" className="transaction-details" aria-label={`查看详情 ${node.name}`} title="查看详情" onClick={() => openDetails(node)}>
                  <span>详情</span><RightOutlined aria-hidden />
                </Button>
                <div className="transaction-row-foot">
                  {summary(node, state, followUp)}
                  {node.kind === 'work' && row?.done && <CompletionInfo row={row} users={data.users} showDone={followUp} />}
                </div>
                <RequirementChecks checks={row?.checks} inline ariaHidden={drawerOpen || undefined} />
                {node.kind === 'step' && expanded.has(node.key) && <div className="transaction-inline-vehicles">{vehiclesFor(node)}</div>}
              </article>;
            })}
          </div>
          <div className="transaction-quick-add" hidden={!isOpen} onChangeCapture={event => { const value = (event.target as HTMLInputElement).value; if (value) quickCategories.current.set(key, { name: group.name, chapter: group.chapter }); else quickCategories.current.delete(key); setQuickDirty(old => { const next = new Set(old); value ? next.add(key) : next.delete(key); return next; }); }}>
            <AddRow placeholder={`添加${group.name ? `「${group.name}」` : ''}事务，回车保存`} onAdd={async (name,id) => {
              await withWrite(async () => { await post(`/projects/${data.project.id}/work`, {id,name,stage:group.name,chapter:group.chapter,note:''}); await onRefresh(); });
              // Clearing a search after adding must keep this category available for the next entry.
              if (query) setBrowseView(previous => {
                const mode = previous.categories.get(key) ?? previous.mode;
                if (mode === 'open' || mode === 'auto') return previous;
                return { ...previous, categories: new Map(previous.categories).set(key, 'open') };
              });
              quickCategories.current.delete(key); setQuickDirty(old => { const next = new Set(old); next.delete(key); return next; }); clearFilters();
            }} />
          </div>
        </section>;
      })}
    </div>
    {!visibleGroups.length && <EmptyState title={term ? '没有匹配的事务' : pendingOnly ? '当前没有待完成事务' : '当前范围没有事务'} description="可调整搜索、执行范围或切换到全部事务。" />}
    <Drawer title={selected ? selected.name : '事务详情'} open={drawerOpen} onClose={() => guard(() => setDrawerOpen(false))} width={780} rootClassName="transaction-detail-drawer" destroyOnClose>
      {selected && <div className="transaction-detail-content" aria-label="当前事务内容"><div className="transaction-detail-meta"><Tag>{kindLabels[selected.kind]}</Tag><span>{selected.row && (selected.kind === 'work' || selected.kind === 'step') ? transactionCategory(selected.row, selected.kind) || '未分类' : '历史记录'}</span></div>{selected.row?.note && <p className="requirement-note">{selected.row.note}</p>}
        {selected.kind === 'work' && selected.row?.done && <CompletionInfo row={selected.row} users={data.users} />}
        {selected.kind === 'step' && <section><h3>逐车执行 · 已做 {vehicleDone(selected)}/{data.vehicles.length} 台</h3>{vehiclesFor(selected)}</section>}
        <div data-detail-section="requirements">{(selected.kind === 'work' || selected.kind === 'step' || selected.kind === 'item') && selected.row && <RequirementContent row={{...selected.row,chapter:'',note:''}} documents={selected.documents} files={submittedFiles} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} items={selected.items} onItemArrival={(item,arrived) => onSave('items',item,'arrived',item.arrived,arrived)} />}{selected.kind === 'document' && <section aria-label="待提交资料">{selected.documents.map(doc => <DocumentRequirement key={doc.id} doc={doc} files={submittedFiles} vehicles={data.vehicles} projectId={data.project.id} onRefresh={onRefresh} />)}</section>}</div>
        {selected.kind === 'item' && <Link to={`/projects/${data.project.id}/items`}>打开物品台账与流转记录</Link>}
        <div ref={setActionsTarget} className="transaction-detail-settings" />
      </div>}
    </Drawer>
  </div>;
}
