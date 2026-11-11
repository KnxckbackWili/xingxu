import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import ProjectOutline, { projectOutline } from './ProjectOutline';
import type { Snapshot } from '../api/types';

const sample: Snapshot = {
  project: { id: 'p1', name: '项目', contract_no: '', customer: '', note: '', is_closed: false, rev: 1 },
  rev: 1, work: [{ id: 'w1', number: '1.1', chapter: '1 实施准备', name: '现场确认', done: false }],
  steps: [{ id: 's1', number: '1.1.1', chapter: '1 实施准备 / 1.1 现场确认', name: '激光标定', checks: [{id:'c1',name:'停车距离验证',required:true}] }],
  vehicles: [{id:'v1',vehicle_no:'AGV-001'},{id:'v2',vehicle_no:'AGV-002'}],
  documents: [
    {id:'d1',number:'1.1.1',chapter:'1 实施准备 / 1.1 现场确认',name:'标定报告 · AGV-001',step_id:'s1',vehicle_id:'v1'},
    {id:'d2',number:'1.1.1',chapter:'1 实施准备 / 1.1 现场确认',name:'标定报告 · AGV-002',step_id:'s1',vehicle_id:'v2'},
    {id:'d3',number:'1.1.1.1',chapter:'1 实施准备 / 1.1 现场确认 / 1.1.1 激光标定',name:'复核记录',step_id:'s1'},
  ],
  marks: [], items: [], issues: [], files: [], vehicle_records: [],
};

it('项目独立快照重建父子层级，每车资料归在对应事项而不会复制成多个事项', () => {
  const tree = projectOutline(sample);
  expect(tree).toHaveLength(1);
  expect(tree[0].name).toBe('实施准备');
  const work = tree[0].children[0];
  expect(work.name).toBe('现场确认');
  const step = work.children[0];
  expect(step.name).toBe('激光标定');
  expect(step.documents.map(d => d.id)).toEqual(['d1','d2']);
  expect(step.children.map(n => [n.number,n.name])).toEqual([['1.1.1.1','复核记录']]);
});

it('资料清单保留模板名称，项目文件名中的分隔符不会被当成车辆后缀', () => {
  const data = {...sample, documents:[
    {id:'a',number:'2.1',chapter:'2 发车前 / 2.1 发车与进场资料',name:'图纸'},
    {id:'b',number:'2.1',chapter:'2 发车前 / 2.1 发车与进场资料',name:'报告 · 机械'},
    {id:'c',number:'2.2',chapter:'2 发车前',name:'报告 · 机械'},
  ]};
  const tree = projectOutline(data);
  const shipping = tree.find(n => n.number === '2')!;
  expect(shipping.children.map(n => n.name)).toEqual(['发车与进场资料','报告 · 机械']);
  expect(shipping.children[0].documents).toHaveLength(2);
});

it('同屏切换事项、查看检查与关联资料并提交指定车辆进度', async () => {
  const save = vi.fn().mockResolvedValue(undefined), mark = vi.fn().mockResolvedValue(undefined);
  render(<MemoryRouter><ProjectOutline data={sample} files={[]} onSave={save} onMark={mark} onRefresh={vi.fn()} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', {name:'查看事项 1.1.1 激光标定'}));
  const content = screen.getByRole('region', {name:'当前事项内容'});
  expect(within(content).getByText('停车距离验证')).toBeVisible();
  expect(within(content).getByText('标定报告 · AGV-001')).toBeVisible();
  expect(within(content).getByText('标定报告 · AGV-002')).toBeVisible();
  fireEvent.click(within(content).getByRole('button', {name:'AGV-002 激光标定'}));
  await waitFor(() => expect(mark).toHaveBeenCalledWith('v2','s1',true));
  fireEvent.click(screen.getByRole('button', {name:'查看事项 1.1 现场确认'}));
  fireEvent.click(screen.getByRole('button', {name:'完成 现场确认'}));
  await waitFor(() => expect(save).toHaveBeenCalledWith('work', sample.work[0], 'done', false, true));
});

it('搜索资料保留上级路径，并兼容项目里手工补充的无编号记录', () => {
  const data = {...sample, work:[...sample.work,{id:'manual',name:'现场补充工作',done:false}]};
  render(<MemoryRouter><ProjectOutline data={data} files={[]} onSave={vi.fn()} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByRole('button', {name:'查看事项 现场补充工作'})).toBeVisible();
  fireEvent.change(screen.getByRole('textbox',{name:'查找项目事项'}),{target:{value:'标定报告'}});
  const outline = screen.getByRole('complementary',{name:'项目事项大纲'});
  expect(within(outline).getByRole('button',{name:'查看事项 1 实施准备'})).toBeVisible();
  expect(within(outline).getByRole('button',{name:'查看事项 1.1.1 激光标定'})).toBeVisible();
  expect(within(outline).queryByText('现场补充工作')).not.toBeInTheDocument();
});
