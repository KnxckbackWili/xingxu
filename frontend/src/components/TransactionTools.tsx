import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { useBlocker } from 'react-router-dom';
import { Alert, AutoComplete, Button, Drawer, Input, Modal, Select, message } from 'antd';
import { ApiError, download, patch, post, put, remove } from '../api/client';
import { uuid, type Row, type Snapshot } from '../api/types';
import { ImportExcel } from './Shared';
import { projectOutline, flattenTasks, transactionCategory, type ProjectNode } from './projectOutlineModel';

export function useTransactionGuard(dirty: boolean, busy: MutableRefObject<boolean>, discard: () => void = () => {}) {
  const state = useRef({ dirty, discard }); state.current = { dirty, discard };
  const blocker = useBlocker(({ currentLocation, nextLocation }) => (state.current.dirty || busy.current) && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (busy.current) { blocker.reset(); message.info('正在保存，请稍候。'); return; }
    const modal = Modal.confirm({ title: '放弃未保存的事务内容？', okText: '放弃并离开', cancelText: '继续填写', onOk: () => blocker.proceed(), onCancel: () => blocker.reset() });
    return () => modal.destroy();
  }, [blocker, busy]);
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => { if (state.current.dirty || busy.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [busy]);
  return (action: () => void) => {
    if (busy.current) { message.info('正在保存，请稍候。'); return; }
    if (!state.current.dirty) { action(); return; }
    Modal.confirm({ title: '放弃未保存的事务内容？', okText: '放弃填写', cancelText: '继续填写', onOk: () => { state.current.discard(); action(); } });
  };
}

type CategoryOption = { name: string; chapter: string; label: string };
type Draft = { categories: CategoryOption[]; id: string; name: string; category: string; scope: 'work' | 'steps'; note: string; initialCategory: string };
type CategoryDraft = { categories: CategoryOption[]; row: Row; kind: 'work' | 'step'; value: string; initialValue: string };
export default function TransactionTools({ data, selected, onRefresh, onCreated, beforeOpen, onDirty, busyRef, actionsTarget, onDeleted }: {
  data: Snapshot; selected?: ProjectNode; actionsTarget?: HTMLElement | null; onRefresh: () => Promise<unknown>;
  onCreated: (key: string) => void; beforeOpen: (action: () => void) => void;
  onDirty: (dirty: boolean) => void; busyRef: MutableRefObject<boolean>;
  onDeleted?: () => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [categoryDraft, setCategoryDraft] = useState<CategoryDraft>();
  const [conflict, setConflict] = useState<Row>();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [deleted, setDeleted] = useState<{ id: string; kind: string; name: string }>();
  const base = `/projects/${data.project.id}`;
  const categoryMap = new Map<string, { name: string; chapter: string }>();
  for (const entry of flattenTasks(projectOutline(data))) {
    if (entry.category && !categoryMap.has(entry.chapter)) categoryMap.set(entry.chapter, { name: entry.category, chapter: entry.chapter });
  }
  const categories = [...categoryMap.values()].map(entry => ({ ...entry, label: [...categoryMap.values()].filter(other => other.name === entry.name).length > 1 ? entry.chapter : entry.name }));
  const availableCategories = draft?.categories || categoryDraft?.categories || categories;
  const categoryOptions = availableCategories.map(entry => ({ value: entry.chapter, label: entry.label }));
  const categoryInput = (input: string) => availableCategories.find(entry => entry.chapter === input)?.label || input.slice(0, 200);
  const resolveCategory = (input: string) => {
    const value = input.trim();
    const exact = availableCategories.find(entry => entry.chapter === value);
    if (exact) return exact;
    const matching = availableCategories.filter(entry => entry.label === value || entry.name === value);
    if (matching.length > 1) { setError('存在多个同名分类，请选择带路径的分类，或填写不同的新名称。'); return undefined; }
    return matching[0] || { name: value, chapter: value };
  };
  const draftChanged = !!draft && (!!draft.name || !!draft.note || draft.scope !== 'work' || draft.category !== draft.initialCategory);
  const categoryChanged = !!categoryDraft && categoryDraft.value !== categoryDraft.initialValue;
  const dirty = draftChanged || categoryChanged;
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  const run = async (action: () => Promise<unknown>, done?: () => void) => {
    if (busyRef.current) return;
    if (!navigator.onLine) { setError('没有网络，填写内容已保留，联网后可重试。'); return; }
    busyRef.current = true; setBusy(true); setError('');
    try { await action(); done?.(); await onRefresh(); }
    catch (failure) { setError((failure as Error).message); throw failure; }
    finally { busyRef.current = false; setBusy(false); }
  };
  const close = (action: () => void) => {
    if (busyRef.current) return;
    if (!dirty) { action(); setError(''); setConflict(undefined); return; }
    Modal.confirm({ title: '放弃未保存的事务内容？', okText: '放弃填写', cancelText: '继续填写', onOk: () => { action(); setError(''); setConflict(undefined); } });
  };
  const selectedCategoryName = selected?.kind === 'group' ? selected.name : selected?.row && (selected.kind === 'work' || selected.kind === 'step') ? transactionCategory(selected.row, selected.kind) : '';
  const selectedCategory = categories.find(entry => entry.chapter === (selected?.row?.chapter || selectedCategoryName))?.label || selectedCategoryName;
  const task = selected && selected.row && (selected.kind === 'work' || selected.kind === 'step') ? selected : undefined;
  const saveCategory = async (original = categoryDraft?.row) => {
    if (!categoryDraft || !original) return;
    if (!categoryChanged) { setCategoryDraft(undefined); setError(''); setConflict(undefined); return; }
    const category = resolveCategory(categoryDraft.value);
    if (!category) return;
    try {
      await run(() => patch(`${base}/${categoryDraft.kind === 'work' ? 'work' : 'steps'}/${original.id}`, {
        chapter: { from: original.chapter || '', to: category.chapter },
        ...(categoryDraft.kind === 'work' ? { stage: { from: original.stage || '', to: category.name } } : {}),
      }), () => { setCategoryDraft(undefined); setConflict(undefined); });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && ['stage', 'chapter'].includes(failure.detail?.field)) setConflict({ ...original, [failure.detail.field]: failure.detail.current });
    }
  };
  const move = async (kind: 'work' | 'steps', rows: Row[], index: number, offset: number) => {
    const ids = rows.map(row => row.id), target = index + offset;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try { await run(() => put(`${base}/${kind}/order`, { ids })); } catch { /* Shown in drawer. */ }
  };
  return <>
    <div className="project-transaction-toolbar"><div><Button type="primary" onClick={() => beforeOpen(() => { setError(''); setDraft({ categories, id: uuid(), name: '', category: selectedCategory, scope: 'work', note: '', initialCategory: selectedCategory }); })}>添加事务</Button><span className="muted">待完成包含执行、必交资料与到货。</span></div><Button onClick={() => beforeOpen(() => { setError(''); setToolsOpen(true); })}>导入、导出与整理</Button></div>
    {deleted && <Alert className="project-transaction-alert" type="success" message={`已删除「${deleted.name}」，资料和物品仍保留。`} action={<Button disabled={busy} onClick={() => void run(() => post(`${base}/${deleted.kind}/${deleted.id}/restore`), () => setDeleted(undefined)).catch(() => {})}>撤销删除</Button>} />}
    {error && !draft && !categoryDraft && !toolsOpen && <Alert type="error" message={error} />}
    {task && actionsTarget && createPortal(<div className="project-transaction-actions"><span>当前事务：{task.name}</span><Button onClick={() => beforeOpen(() => { setError(''); setConflict(undefined); setCategoryDraft({ categories, row: { ...task.row! }, kind: task.kind as 'work' | 'step', value: selectedCategory, initialValue: selectedCategory }); })}>修改分类</Button><Button danger onClick={() => beforeOpen(() => Modal.confirm({ title: `删除事务「${task.name}」？`, content: '该事务将从办理列表移除；关联资料和物品继续保留。30 天内可撤销，恢复后会重新关联。', okText: '删除事务', cancelText: '保留', okButtonProps: { danger: true }, onOk: () => run(() => remove(`${base}/${task.kind === 'step' ? 'steps' : 'work'}/${task.row!.id}`), () => { setDeleted({ id: task.row!.id, kind: task.kind === 'step' ? 'steps' : 'work', name: task.name }); onDeleted?.(); }) }))}>删除事务</Button></div>, actionsTarget)}
    <Modal title="添加事务" open={!!draft} okText="添加并打开事务" confirmLoading={busy} onCancel={() => close(() => setDraft(undefined))} onOk={() => {
      if (!draft?.name.trim()) { setError('请填写事务名称。'); return; }
      const category = resolveCategory(draft.category);
      if (!category) return;
      void run(() => post(`${base}/${draft.scope}`, { id: draft.id, name: draft.name.trim(), chapter: category.chapter, ...(draft.scope === 'work' ? { stage: category.name } : {}), note: draft.note }), () => { onCreated(`${draft.scope === 'work' ? 'work' : 'step'}:${draft.id}`); setDraft(undefined); }).catch(() => {});
    }}><div className="project-transaction-form">{draft && <><label>事务名称<Input aria-label="新增事务名称" maxLength={200} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label><label>所属分类<AutoComplete filterOption={(input, option) => String(option?.value || '').toLowerCase().includes(input.trim().toLowerCase())} aria-label="新增事务分类" value={draft.category} options={categoryOptions} onChange={category => setDraft({ ...draft, category: categoryInput(category) })} placeholder="选择已有分类或填写新名称，可留空" /></label><label>执行范围<Select aria-label="新增事务执行范围" value={draft.scope} options={[{value:'work',label:'项目做一次'},{value:'steps',label:'每台车做一次'}]} onChange={scope => setDraft({ ...draft, scope })} /></label><label>办理说明<Input.TextArea aria-label="新增事务说明" value={draft.note} onChange={event => setDraft({ ...draft, note: event.target.value })} autoSize={{minRows:3,maxRows:8}} /></label></>}{error && <Alert type="error" message={error} />}</div></Modal>
    <Modal title="修改事务分类" open={!!categoryDraft} okText="保存分类" confirmLoading={busy} okButtonProps={{disabled:!!conflict}} onCancel={() => close(() => setCategoryDraft(undefined))} onOk={() => void saveCategory()}><div className="project-transaction-form">{categoryDraft && <><p>修改「{categoryDraft.row.name}」的所属分类，执行范围与已有进度保留。</p><AutoComplete filterOption={(input, option) => String(option?.value || '').toLowerCase().includes(input.trim().toLowerCase())} aria-label="事务所属分类" value={categoryDraft.value} options={categoryOptions} onChange={value => setCategoryDraft({...categoryDraft,value:categoryInput(value)})} placeholder="选择或填写分类，留空为未分类" /></>}{error && <Alert type="error" message={error} />}{conflict && <div><p>分类被同事修改，你的填写已保留。</p><Button onClick={() => { setCategoryDraft(undefined); setConflict(undefined); void onRefresh(); }}>放弃填写并刷新</Button><Button onClick={() => void saveCategory(conflict)}>用我的分类重试</Button></div>}</div></Modal>
    <Drawer title="导入、导出与整理" open={toolsOpen} onClose={() => setToolsOpen(false)} width={520} rootClassName="project-transaction-drawer"><div className="project-transaction-transfer"><ImportExcel path={`${base}/import/work`} label="导入项目事务" onDone={() => void onRefresh()} /><Button onClick={() => download(`${base}/export.xlsx?kind=work`)}>导出项目事务</Button><Button onClick={() => download(`${base}/export.xlsx`)}>导出整个项目</Button></div><p className="muted">项目事务使用分类与名称匹配导入。每车事务随车辆执行表导出。</p>{error && <Alert type="error" message={error} />}{(['work','steps'] as const).map(kind => <section className="project-transaction-sort" key={kind}><h3>{kind === 'work' ? '项目事务顺序' : '每车事务顺序'}</h3><p className="muted">同分类内按此顺序显示，分类与历史编号保持不变。</p>{data[kind].map((row,index,rows) => <div key={row.id}><span><strong>{row.name}</strong><small>{transactionCategory(row,kind === 'work' ? 'work' : 'step') || '未分类'}</small></span><Button aria-label={`上移${row.name}`} disabled={!index || busy} onClick={() => void move(kind,rows,index,-1)}>↑</Button><Button aria-label={`下移${row.name}`} disabled={index === rows.length - 1 || busy} onClick={() => void move(kind,rows,index,1)}>↓</Button></div>)}</section>)}</Drawer>
  </>;
}
