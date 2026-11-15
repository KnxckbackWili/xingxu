import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import ProjectOutline, { projectOutline } from './ProjectOutline';
import type { Snapshot } from '../api/types';
import { download } from '../api/client';

vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), download: vi.fn() }));

const sample: Snapshot = {
  project: { id: 'p1', name: '项目', contract_no: '', customer: '', note: '', is_closed: false, rev: 1 },
  rev: 1, work: [{ id: 'w1', number: '1.1', chapter: '1 实施准备', name: '现场确认', done: false }],
  steps: [{ id: 's1', number: '1.2', chapter: '1 实施准备', name: '激光标定', checks: [{id:'c1',name:'停车距离验证',required:true}] }],
  vehicles: [{id:'v1',vehicle_no:'AGV-001'},{id:'v2',vehicle_no:'AGV-002'}],
  documents: [
    {id:'d1',number:'1.2',chapter:'1 实施准备',name:'标定报告 · AGV-001',step_id:'s1',vehicle_id:'v1'},
    {id:'d2',number:'1.2',chapter:'1 实施准备',name:'标定报告 · AGV-002',step_id:'s1',vehicle_id:'v2'},
    {id:'d3',number:'9.1.1',chapter:'9 原资料分组 / 9.1 原资料清单',name:'复核记录',step_id:'s1'},
  ],
  marks: [], items: [], issues: [], files: [], vehicle_records: [],
};

it('分类包含事务，关联资料与采购不因旧编号变成独立事务或空分类', () => {
  const tree = projectOutline({...sample, items: [{id:'i1',number:'8.1',chapter:'8 原采购分组',name:'标定板',step_id:'s1'}]});
  expect(tree).toHaveLength(1);
  expect(tree[0].name).toBe('实施准备');
  const work = tree[0].children[0];
  expect(work.name).toBe('现场确认');
  const step = tree[0].children[1];
  expect(step.name).toBe('激光标定');
  expect(step.documents.map(d => d.id)).toEqual(['d1','d2','d3']);
  expect(step.items.map(item => item.id)).toEqual(['i1']);
  expect(step.children).toEqual([]);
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

it('同屏切换事务、查看检查与关联资料并提交指定车辆进度', async () => {
  const save = vi.fn().mockResolvedValue(undefined), mark = vi.fn().mockResolvedValue(undefined);
  render(<MemoryRouter><ProjectOutline data={sample} files={[]} onSave={save} onMark={mark} onRefresh={vi.fn()} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', {name:'查看事务 1.2 激光标定'}));
  const content = screen.getByRole('region', {name:'当前事务内容'});
  expect(within(content).getByText('停车距离验证')).toBeVisible();
  expect(within(content).getByText('标定报告 · AGV-001')).toBeVisible();
  expect(within(content).getByText('标定报告 · AGV-002')).toBeVisible();
  fireEvent.click(within(content).getByRole('button', {name:'AGV-002 激光标定'}));
  await waitFor(() => expect(mark).toHaveBeenCalledWith('v2','s1',true));
  fireEvent.click(screen.getByRole('button', {name:'查看事务 1.1 现场确认'}));
  fireEvent.click(screen.getByRole('button', {name:'完成 现场确认'}));
  await waitFor(() => expect(save).toHaveBeenCalledWith('work', sample.work[0], 'done', false, true));
});

it('搜索资料保留上级路径，并兼容项目里手工补充的无编号记录', () => {
  const data = {...sample, work:[...sample.work,{id:'manual',name:'现场补充工作',done:false}]};
  render(<MemoryRouter><ProjectOutline data={data} files={[]} onSave={vi.fn()} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByRole('button', {name:'查看事务 现场补充工作'})).toBeVisible();
  fireEvent.change(screen.getByRole('textbox',{name:'查找项目事务'}),{target:{value:'标定报告'}});
  const outline = screen.getByRole('complementary',{name:'项目分类与事务'});
  expect(within(outline).getByRole('button',{name:'查看分类 1 实施准备'})).toBeVisible();
  expect(within(outline).getByRole('button',{name:'查看事务 1.2 激光标定'})).toBeVisible();
  expect(within(outline).queryByText('现场补充工作')).not.toBeInTheDocument();
});

it('事务并列展示参考资料、提交要求和采购，参考与空白模板不会充当已交文件', async () => {
  const item = {id:'i1',work_id:'w1',name:'充电线',quantity:20,unit:'米',spec:'6平方',arrived:false,stock_quantity:5,borrowed_quantity:2};
  const data = {...sample, work:[{...sample.work[0],reference_docs:[{id:'r1',name:'安装指导书',file_id:'reference-file',note:'安装前阅读'}]}],
    documents:[{id:'d1',work_id:'w1',name:'现场检查表',required:true,blank_file_id:'blank-file'}], items:[item]};
  const files = [
    {id:'reference-file',filename:'参考.pdf',owner_kind:'document',owner_id:'d1'},
    {id:'blank-file',filename:'空表.xlsx',owner_kind:'document',owner_id:'d1'},
  ];
  const save = vi.fn().mockResolvedValue(undefined);
  render(<MemoryRouter><ProjectOutline data={data} files={files} onSave={save} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  const references = screen.getByRole('region',{name:'可查看资料'});
  fireEvent.click(within(references).getByRole('button',{name:'安装指导书'}));
  expect(download).toHaveBeenCalledWith('/files/reference-file');
  const documents = screen.getByRole('region',{name:'待提交资料'});
  fireEvent.click(within(documents).getByRole('button',{name:'下载空白模板'}));
  expect(download).toHaveBeenCalledWith('/files/blank-file');
  expect(within(documents).queryByText('参考.pdf')).not.toBeInTheDocument();
  expect(within(documents).queryByText('空表.xlsx')).not.toBeInTheDocument();
  expect(within(documents).getByText('待提交')).toBeVisible();
  expect(within(documents).queryByText('已提交')).not.toBeInTheDocument();
  expect(documents.querySelectorAll('.file-entry')).toHaveLength(0);
  const purchases = screen.getByRole('region',{name:'采购物品'});
  expect(within(purchases).getByText('需求 20 米 · 待到货')).toBeVisible();
  expect(within(purchases).getByText('现场库存 5 米 · 借出未还 2 米')).toBeVisible();
  expect(within(purchases).getByRole('link',{name:'查看库存与流转记录'})).toHaveAttribute('href','/projects/p1/items');
  fireEvent.click(within(purchases).getByRole('button',{name:'到货 充电线'}));
  await waitFor(() => expect(save).toHaveBeenCalledWith('items',item,'arrived',false,true));
  expect(within(screen.getByRole('complementary',{name:'项目分类与事务'})).queryByText('充电线')).not.toBeInTheDocument();
});

it('无归属历史物品仍可打开，搜索采购名称定位到所属事务', () => {
  const data = {...sample,items:[{id:'i1',work_id:'w1',name:'安装支架'},{id:'i2',name:'现场工具箱'}]};
  render(<MemoryRouter><ProjectOutline data={data} files={[]} onSave={vi.fn()} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  expect(screen.getByRole('button',{name:'查看物品 现场工具箱'})).toBeVisible();
  fireEvent.change(screen.getByRole('textbox',{name:'查找项目事务'}),{target:{value:'安装支架'}});
  const nav = screen.getByRole('complementary',{name:'项目分类与事务'});
  expect(within(nav).getByRole('button',{name:'查看事务 1.1 现场确认'})).toBeVisible();
  expect(within(nav).queryByText('现场工具箱')).not.toBeInTheDocument();
});

it('列表显示工作状态和逐车完成数，待完成筛选保留分类且不会修改项目', () => {
  const data = {...sample, work:[{...sample.work[0],done:true}], documents:[], marks:[
    {id:'mark1',vehicle_id:'v1',step_id:'s1'},
    {id:'removed',vehicle_id:'v2',step_id:'s1',deleted_at:'2026-11-15'},
  ]};
  const save = vi.fn(), mark = vi.fn();
  render(<MemoryRouter><ProjectOutline data={data} files={[]} onSave={save} onMark={mark} onRefresh={vi.fn()} /></MemoryRouter>);
  const nav = screen.getByRole('complementary',{name:'项目分类与事务'});
  expect(within(within(nav).getByRole('button',{name:'查看事务 1.1 现场确认'})).getByText('已完成')).toBeVisible();
  expect(within(within(nav).getByRole('button',{name:'查看事务 1.2 激光标定'})).getByText('已做 1 / 2 台')).toBeVisible();
  fireEvent.click(within(nav).getByRole('button',{name:'待完成 1'}));
  expect(within(nav).queryByRole('button',{name:'查看事务 1.1 现场确认'})).not.toBeInTheDocument();
  expect(within(nav).getByRole('button',{name:'查看分类 1 实施准备'})).toBeVisible();
  expect(screen.getByRole('progressbar',{name:'车辆完成进度'})).toHaveAttribute('aria-valuenow','1');
  expect(screen.getByRole('button',{name:'AGV-001 激光标定'})).toHaveAttribute('aria-pressed','true');
  expect(screen.getByRole('button',{name:'AGV-002 激光标定'})).toHaveAttribute('aria-pressed','false');
  fireEvent.click(within(nav).getByRole('button',{name:'全部 2'}));
  expect(within(nav).getByRole('button',{name:'查看事务 1.1 现场确认'})).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
});

it('执行完成后缺必交资料或采购仍在待完成中，选交资料不阻止完成', () => {
  const data = {...sample, steps:[], work:[
    {...sample.work[0],done:true},
    {id:'w2',name:'完成的工作',done:true},
    {id:'w3',name:'等待采购',done:true},
  ], documents:[
    {id:'required',work_id:'w1',name:'必交文件',blank_file_id:'blank'},
    {id:'optional',work_id:'w2',name:'可选文件',required:false},
  ], items:[{id:'purchase',work_id:'w3',name:'充电线',arrived:false}]};
  render(<MemoryRouter><ProjectOutline data={data} files={[{id:'blank',owner_kind:'document',owner_id:'required'}]} onSave={vi.fn()} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  const nav = screen.getByRole('complementary',{name:'项目分类与事务'});
  fireEvent.click(within(nav).getByRole('button',{name:'待完成 2'}));
  expect(within(nav).getByRole('button',{name:'查看事务 1.1 现场确认'})).toBeVisible();
  expect(within(nav).getByText('资料待交 1')).toBeVisible();
  expect(within(nav).getByRole('button',{name:'查看事务 等待采购'})).toBeVisible();
  expect(within(nav).queryByRole('button',{name:'查看事务 完成的工作'})).not.toBeInTheDocument();
});

it('独立历史物品到货但缺同编号资料时保留在待完成，提交后显示已提交', () => {
  const data = {...sample, work:[],steps:[],items:[{id:'legacy-item',number:'2.1',chapter:'2 历史物品',name:'工具包',arrived:true}],documents:[
    {id:'legacy-doc',number:'2.1',chapter:'2 历史物品',name:'到货验收单'},
  ]};
  const props = {data,onSave:vi.fn(),onMark:vi.fn(),onRefresh:vi.fn()};
  const {rerender} = render(<MemoryRouter><ProjectOutline {...props} files={[]} /></MemoryRouter>);
  const nav = screen.getByRole('complementary',{name:'项目分类与事务'});
  fireEvent.click(within(nav).getByRole('button',{name:'待完成 1'}));
  expect(within(nav).getByRole('button',{name:'查看物品 2.1 工具包'})).toBeVisible();
  expect(within(nav).getByText('资料待交 1')).toBeVisible();
  expect(screen.getByRole('link',{name:'打开物品台账与流转记录'})).toHaveAttribute('href','/projects/p1/items');
  expect(within(screen.getByRole('region',{name:'待提交资料'})).getByText('待提交')).toBeVisible();
  rerender(<MemoryRouter><ProjectOutline {...props} files={[{id:'submission',owner_kind:'document',owner_id:'legacy-doc',filename:'到货记录.pdf',size:1024}]} /></MemoryRouter>);
  expect(screen.getByText('当前没有待完成事务')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'全部 1'}));
  expect(within(screen.getByRole('region',{name:'待提交资料'})).getByText('已提交')).toBeVisible();
});

it('没有配置的事务用一句说明，配置区仅在有内容时展示', () => {
  const data = {...sample,steps:[],documents:[],items:[]};
  render(<MemoryRouter><ProjectOutline data={data} files={[]} onSave={vi.fn()} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  const content = screen.getByRole('region',{name:'当前事务内容'});
  expect(within(content).getByText('此事务没有额外的资料、采购或检查要求。')).toBeVisible();
  for (const name of ['可查看资料','检查要求','待提交资料','采购物品']) {
    expect(within(content).queryByRole('region',{name})).not.toBeInTheDocument();
  }
});

it('无匹配搜索仍保留筛选与搜索入口，并能恢复原来的事务列表', () => {
  render(<MemoryRouter><ProjectOutline data={sample} files={[]} onSave={vi.fn()} onMark={vi.fn()} onRefresh={vi.fn()} /></MemoryRouter>);
  const search = screen.getByRole('textbox',{name:'查找项目事务'});
  fireEvent.change(search,{target:{value:'不存在的事务'}});
  expect(screen.getByText('没有匹配的事务')).toBeVisible();
  expect(screen.getByRole('group',{name:'筛选事务状态'})).toBeVisible();
  fireEvent.change(search,{target:{value:''}});
  expect(screen.getByRole('button',{name:'查看事务 1.1 现场确认'})).toBeVisible();
});
