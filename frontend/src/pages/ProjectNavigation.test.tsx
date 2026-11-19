import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigProvider, Modal } from 'antd';
import ProjectPage from './Project';
import Home from './Home';
import type { Snapshot } from '../api/types';
import { api, patch, post, remove } from '../api/client';

const mockSnapshot = vi.hoisted(() => vi.fn());
vi.mock('../sync/useSnapshot', () => ({ useSnapshot: mockSnapshot }));
vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), api: vi.fn(), patch: vi.fn(), post: vi.fn(), remove: vi.fn() }));
vi.mock('../components/ProjectOutline', () => ({ default: () => <div>事务办理区域</div> }));

const sample: Snapshot = {
  project: { id: 'p1', name: '入口验收', customer: '', contract_no: '', note: '', is_closed: false, rev: 1 },
  rev: 1, vehicles: [], work: [{ id: 'w1', name: '部署调度', done: false }], steps: [],
  marks: [], vehicle_records: [], issues: [], documents: [], items: [], files: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockReset().mockResolvedValue([]);
  vi.mocked(post).mockReset().mockResolvedValue({});
  vi.mocked(remove).mockReset().mockResolvedValue({});
});
afterEach(() => vi.restoreAllMocks());

it('已有项目备注跨页签可见，保存后页头与编辑窗口显示同一份备注', async () => {
  const existing = "首批到场\n核对外观记录";
  let saved = existing;
  mockSnapshot.mockImplementation(function useTestSnapshot() {
    const [note, setNote] = useState(existing);
    return { data: {...sample, project: {...sample.project, note}}, loading: false, error: '',
      refresh: async () => setNote(saved) };
  });
  vi.mocked(patch).mockImplementation(async (_path, changes) => { saved = changes.note.to; return {}; });
  const router = createMemoryRouter([{ path: '/projects/:id/:tab?', element: <ProjectPage user={{ id: 'u', username: 'user', display_name: '成员', role: 'employee' }} /> }], {
    initialEntries: ['/projects/p1/plan'],
  });
  render(<ConfigProvider theme={{token:{motion:false}}}><RouterProvider router={router}/></ConfigProvider>);
  const header = within(screen.getByRole('banner'));
  expect(header.getByText('首批到场 核对外观记录').textContent).toBe(existing);
  fireEvent.click(screen.getByRole('link', {name: '资料'}));
  expect(header.getByText('项目备注')).toBeVisible();
  fireEvent.click(header.getByRole('button', {name: '项目更多操作'}));
  fireEvent.click(await screen.findByText('编辑项目信息'));
  const dialog = within(await screen.findByRole('dialog', {name: '项目信息'}));
  fireEvent.click(dialog.getByRole('button', {name: '编辑项目备注'}));
  const input = dialog.getByRole('textbox', {name: '项目备注'});
  expect(input).toHaveValue(existing);
  const edited = existing.replace('核对', '已核对');
  fireEvent.change(input, {target:{value:edited}});
  fireEvent.keyDown(input, {key:'Enter', isComposing:true});
  expect(fireEvent.keyDown(input, {key:'Enter', shiftKey:true})).toBe(true);
  expect(patch).not.toHaveBeenCalled();
  fireEvent.keyDown(input, {key:'Enter'});
  expect((await header.findByText('首批到场 已核对外观记录')).textContent).toBe(edited);
  expect(dialog.getByRole('button', {name: '编辑项目备注'}).textContent).toBe(edited);
  expect(patch).toHaveBeenCalledWith('/projects/p1', {note:{from:existing, to:edited}});
  fireEvent.click(dialog.getByRole('button', {name: '编辑项目备注'}));
  fireEvent.change(dialog.getByRole('textbox', {name:'项目备注'}), {target:{value:'草稿'}});
  fireEvent.keyDown(dialog.getByRole('textbox', {name:'项目备注'}), {key:'Escape'});
  expect(dialog.getByRole('button', {name:'编辑项目备注'}).textContent).toBe(edited);
  expect(patch).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog.getByRole('button', {name: '编辑项目备注'}));
  fireEvent.change(dialog.getByRole('textbox', {name:'项目备注'}), {target:{value:''}});
  fireEvent.blur(dialog.getByRole('textbox', {name:'项目备注'}));
  await waitFor(() => expect(header.queryByText('项目备注')).not.toBeInTheDocument());
});

it('旧工作书签保留查询条件转入事务，并且项目只有一个事务入口', async () => {
  mockSnapshot.mockReturnValue({ data: sample, loading: false, error: '', refresh: vi.fn(), setData: vi.fn() });
  const router = createMemoryRouter([{ path: '/projects/:id/:tab?', element: <ProjectPage user={{ id: 'u1', username: 'user', display_name: '成员', role: 'employee' }} /> }], {
    initialEntries: ['/projects/p1/work?pending=1&source=bookmark'],
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p1/plan'));
  const search = new URLSearchParams(router.state.location.search);
  expect(search.get('pending')).toBe('1');
  expect(search.get('scope')).toBe('project');
  expect(search.get('source')).toBe('bookmark');
  const nav = screen.getByRole('navigation', { name: '项目内容' });
  expect(within(nav).getAllByRole('link', { name: '事务' })).toHaveLength(1);
  expect(within(nav).queryByRole('link', { name: /工作|项目事务/ })).not.toBeInTheDocument();
  expect(within(nav).getByRole('link', { name: /车辆/ })).toHaveAttribute('href', '/projects/p1/vehicles?pending=1');
  expect(within(nav).queryByRole('link', { name: /进退场/ })).not.toBeInTheDocument();
});

it('首页项目事务缺口直接进入项目一次的待办筛选', () => {
  mockSnapshot.mockReturnValue({ data: { projects: [{ ...sample.project, gaps: { work: 1 }, totals: {}, details: { work: [{ id: 'w1', label: '部署调度' }] } }] }, loading: false, error: '', refresh: vi.fn(), setData: vi.fn() });
  const router = createMemoryRouter([{ path: '/', element: <Home /> }]);
  render(<RouterProvider router={router} />);
  const links = screen.getAllByRole('link', { name: /1\s*项待执行/ });
  for (const link of links) expect(link).toHaveAttribute('href', '/projects/p1/plan?pending=1&scope=project');
  expect(screen.getAllByText('项目事务').length).toBeGreaterThan(0);
});

it('普通成员可以删除项目，确认前不发送删除请求，成功后返回总览', async () => {
  const confirm=vi.spyOn(Modal,'confirm').mockReturnValue({destroy:vi.fn(),update:vi.fn()});
  mockSnapshot.mockReturnValue({ data: sample, loading: false, error: '', refresh: vi.fn(), setData: vi.fn() });
  const router = createMemoryRouter([
    { path: '/projects/:id/:tab?', element: <ProjectPage user={{ id: 'u1', username: 'user', display_name: '成员', role: 'employee' }} /> },
    { path: '/', element: <div>返回了项目总览</div> },
  ], { initialEntries: ['/projects/p1/plan'] });
  render(<ConfigProvider theme={{token:{motion:false}}}><RouterProvider router={router} /></ConfigProvider>);
  fireEvent.click(screen.getByRole('button', { name: '项目更多操作' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除项目' }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({title:'删除整个项目？',content:expect.stringContaining('项目总览 → 回收站'),okText:'删除项目'}));
  expect(remove).not.toHaveBeenCalled();
  await act(async () => { await confirm.mock.calls[0][0].onOk?.(); });
  await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith('/projects/p1'));
  await waitFor(() => expect(router.state.location.pathname).toBe('/'));
});

it('总览回收站加载时不误报空列表，恢复只提交一次并立即刷新首页', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  mockSnapshot.mockReturnValue({ data: {projects:[]}, loading:false, error:'', refresh, setData:vi.fn() });
  let resolveLoad!: (value: unknown) => void;
  let resolveRestore!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(() => new Promise(resolve => { resolveLoad = resolve; }));
  vi.mocked(post).mockImplementationOnce(() => new Promise(resolve => { resolveRestore = resolve; }));
  const router=createMemoryRouter([{path:'/',element:<Home />}]);
  render(<ConfigProvider theme={{token:{motion:false}}}><RouterProvider router={router}/></ConfigProvider>);
  fireEvent.click(screen.getByRole('button',{name:/回收站/}));
  const trash=await screen.findByRole('dialog',{name:'项目回收站'});
  expect(await within(trash).findByText('正在读取回收站…')).toBeVisible();
  expect(within(trash).queryByText('回收站是空的')).not.toBeInTheDocument();
  expect(api).toHaveBeenCalledWith('/trash/projects');
  await act(async()=>resolveLoad({items:[{id:'p1',name:'误删的项目',contract_no:'HT-1',deleted_at:'2026-11-15T10:00:00Z'}]}));
  const row=within(trash).getByRole('article',{name:'已删除项目 误删的项目'});
  expect(within(row).getByText('合同号 HT-1')).toBeVisible();
  const restore=within(row).getByRole('button',{name:/恢复项目/});
  fireEvent.click(restore);
  fireEvent.click(restore);
  expect(restore).toBeDisabled();
  expect(post).toHaveBeenCalledExactlyOnceWith('/projects/p1/restore');
  await act(async()=>resolveRestore({ok:true}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledExactlyOnceWith(true));
  expect(await within(trash).findByText('回收站是空的')).toBeVisible();
  expect(within(trash).queryByText('误删的项目')).not.toBeInTheDocument();
});

it('回收站读取失败显示重试入口，重试后可以恢复项目', async () => {
  mockSnapshot.mockReturnValue({data:{projects:[]},loading:false,error:'',refresh:vi.fn(),setData:vi.fn()});
  vi.mocked(api).mockRejectedValueOnce(new Error('暂时无法连接')).mockResolvedValueOnce({items:[{id:'p1',name:'保留的项目'}]});
  const router=createMemoryRouter([{path:'/',element:<Home />}]);
  render(<ConfigProvider theme={{token:{motion:false}}}><RouterProvider router={router}/></ConfigProvider>);
  fireEvent.click(screen.getByRole('button',{name:/回收站/}));
  const trash=await screen.findByRole('dialog',{name:'项目回收站'});
  expect(await within(trash).findByText('暂时无法连接')).toBeVisible();
  expect(within(trash).queryByText('回收站是空的')).not.toBeInTheDocument();
  fireEvent.click(within(trash).getByRole('button',{name:'重新加载'}));
  expect(await within(trash).findByText('保留的项目')).toBeVisible();
  expect(within(trash).queryByText('暂时无法连接')).not.toBeInTheDocument();
  fireEvent.click(within(trash).getByRole('button',{name:/恢复项目/}));
  await waitFor(()=>expect(post).toHaveBeenCalledExactlyOnceWith('/projects/p1/restore'));
});
