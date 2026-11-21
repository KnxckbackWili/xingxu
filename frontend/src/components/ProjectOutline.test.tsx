import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ConfigProvider, Modal } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ProjectOutline, { projectOutline } from './ProjectOutline';
import { dateText, type Snapshot } from '../api/types';
import { ApiError, download, patch, post, put, remove } from '../api/client';

vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), download: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), remove: vi.fn() }));

vi.mock('react-router-dom', async () => ({ ...await vi.importActual<any>('react-router-dom'), useBlocker: () => ({state:'unblocked'}) }));
beforeEach(() => { vi.mocked(post).mockReset().mockResolvedValue({}); vi.mocked(patch).mockReset().mockResolvedValue({}); vi.mocked(put).mockReset().mockResolvedValue({}); vi.mocked(remove).mockReset().mockResolvedValue({}); });
afterEach(() => vi.restoreAllMocks());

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

it('同编号项目与逐车事务分别保留，资料按类型与ID归属', () => {
  const tree = projectOutline({...sample, steps:[{...sample.steps[0],id:'w1',number:'1.1'}], documents:[{id:'dw',name:'项目报告',work_id:'w1'},{id:'ds',name:'车辆报告',step_id:'w1'}]});
  expect(tree[0].children.map(node => node.key)).toEqual(['work:w1','step:w1']);
  expect(tree[0].children.map(node => node.documents[0].name)).toEqual(['项目报告','车辆报告']);
});

it('旧嵌套编号祖先链接真实事务，不生成重复的同名分类', () => {
  const tree = projectOutline({...sample,work:[{id:'parent',name:'上位事务',number:'1.1',chapter:'1 安装',stage:'安装'}],steps:[{id:'child',name:'子环节',number:'1.1.1',chapter:'1 安装 / 1.1 上位事务'}],documents:[]});
  expect(tree[0].children).toHaveLength(1);
  expect(tree[0].children[0].key).toBe('work:parent');
  expect(tree[0].children[0].children[0].key).toBe('step:child');
  const root = projectOutline({...sample,work:[{id:'parent',name:'系统部署',number:'1',chapter:'',stage:'系统部署'},{id:'child',name:'准备环境',number:'1.1',chapter:'1 系统部署',stage:'系统部署'}],steps:[],documents:[]});
  expect(root).toHaveLength(1);
  expect(root[0].key).toBe('work:parent');
  expect(root[0].children[0].key).toBe('work:child');
});

it('已有章节保持模板分类，无章节的手工事务按stage分类，同名分类不误挂', () => {
  const tree = projectOutline({...sample,work:[{id:'old',name:'旧项目事务',number:'1.1.1',chapter:'1 实施 / 1.1 到场准备',stage:'现场实施'},{id:'manual',name:'补充工作',stage:'验收'}],steps:[{id:'s',name:'旧车辆事务',number:'1.1.2',chapter:'1 实施 / 1.1 到场准备'}],documents:[]});
  expect(tree[0].children[0].children.map(node => node.key)).toEqual(['work:old','step:s']);
  expect(tree.find(node => node.name === '验收')?.children[0].key).toBe('work:manual');
  const same = projectOutline({...sample,work:[{id:'a',name:'甲',number:'1.1',chapter:'1 同名'},{id:'b',name:'乙',number:'2.1',chapter:'2 同名'},{id:'c',name:'新增',stage:'同名'}],steps:[],documents:[]});
  expect(same.find(node => node.key === 'category:同名')?.children[0].key).toBe('work:c');
});

const CurrentLocation = () => <output aria-label="当前筛选地址">{useLocation().search}</output>;
const managedView = (data = sample, url = '/projects/p1/plan', save = vi.fn().mockResolvedValue(undefined), mark = vi.fn().mockResolvedValue(undefined)) => <ConfigProvider locale={zhCN} theme={{token:{motion:false}}}><MemoryRouter initialEntries={[url]}><CurrentLocation /><ProjectOutline data={data} files={data.files} onSave={save} onMark={mark} onRefresh={vi.fn().mockResolvedValue(undefined)} /></MemoryRouter></ConfigProvider>;
const renderManaged = (data = sample, url = '/projects/p1/plan', save = vi.fn().mockResolvedValue(undefined), mark = vi.fn().mockResolvedValue(undefined)) => render(managedView(data,url,save,mark));

function expandCategory(name: string) {
  fireEvent.click(screen.getByRole('button', {name: '展开分类 ' + name}));
}

it('展开已完成记录可查看人员和时间，取消完成后事务回到清单', async () => {
 const doneAt='2026-11-15T10:30:00Z';
 const data={...sample,users:[{id:'u1',display_name:'张工'}],work:[{...sample.work[0],done:true,done_by:'u1',done_at:doneAt}],marks:[{id:'m1',vehicle_id:'v1',step_id:'s1',done_by_name:'李工',done_at:doneAt}]};
 const save=vi.fn().mockResolvedValue(undefined);
 const view=renderManaged(data,undefined,save);
 expect(screen.queryByRole('article',{name:'事务 现场确认'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'全部展开'}));
 const row=screen.getByRole('article',{name:'事务 现场确认'});
 expect(within(row).getByText('张工')).toBeVisible();
 expect(within(row).getByText(dateText(doneAt))).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'查看详情 现场确认'}));
 const detail=await screen.findByRole('dialog',{name:'现场确认'});
 expect(within(detail).getByText('张工')).toBeVisible();
 expect(within(detail).getByText(dateText(doneAt))).toBeVisible();
 fireEvent.click(within(detail).getByRole('button',{name:'关闭'}));
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'现场确认'})).not.toBeInTheDocument());
 fireEvent.click(screen.getByRole('button',{name:'展开激光标定逐车执行'}));
 const vehicles=screen.getByLabelText('激光标定逐车进度');
 expect(within(vehicles).getByText('李工')).toBeVisible();
 expect(within(vehicles).getByText(dateText(doneAt))).toBeVisible();
 fireEvent.click(within(row).getByRole('button',{name:'完成 现场确认'}));
 await waitFor(()=>expect(save).toHaveBeenCalledWith('work',data.work[0],'done',true,false));
 view.rerender(managedView({...data,work:[{...data.work[0],done:false,done_by:null,done_at:null}],marks:[]}));
 const reopened=screen.getByRole('article',{name:'事务 现场确认'});
 expect(within(reopened).queryByText('张工')).not.toBeInTheDocument();
 expect(within(reopened).queryByText(dateText(doneAt))).not.toBeInTheDocument();
 const updatedVehicles = screen.getByLabelText('激光标定逐车进度');
 expect(within(updatedVehicles).queryByText('李工')).not.toBeInTheDocument();
 expect(within(updatedVehicles).queryByText(dateText(doneAt))).not.toBeInTheDocument();
});

it('完成的分类自动收起，仍可按汇总找到待交资料，搜索和待完成可直接查看命中行', async () => {
  const names = ['进厂前资料', '发车前车辆资料清单', '车辆确认', '充电机确认', '服务器确认', '现场流程梳理', '额外采购清单'];
  const work = names.map((name, i) => ({id: 'w' + i, stage: '入场前准备', name, done: true}));
  const documents = [
    {id: 'd0', name: '进场检查表', work_id: 'w0'},
    ...['车辆清单', '装箱清单', '发车照片', '设备说明'].map((name, i) => ({id: 'vehicle-' + i, name, work_id: 'w1'})),
    {id: 'd5', name: '现场流程图', work_id: 'w5'},
    {id: 'd6', name: '可选附件', work_id: 'w6', required: false},
  ];
  const view = renderManaged({...sample, work, steps: [], documents});
  const category = screen.getByRole('region', {name: '分类 入场前准备'});
  const group = within(category);
  expect(group.queryAllByRole('article')).toHaveLength(0);
  expect(group.getByRole('button', {name: '展开分类 入场前准备'})).toHaveAttribute('aria-expanded', 'false');
  expect(category).toHaveTextContent(/已办理\s*7\s*\/\s*7/);
  expect(category).toHaveTextContent(/必交资料已交\s*0\s*\/\s*6/);
  fireEvent.click(group.getByRole('button', {name: /资料待交\s*6/}));
  expect(group.getAllByRole('article')).toHaveLength(3);
  for (const [name, count] of [['进厂前资料', 1], ['发车前车辆资料清单', 4], ['现场流程梳理', 1]] as const) {
    const row = within(group.getByRole('article', {name: '事务 ' + name}));
    expect(row.getByRole('button', {name: '资料待交 ' + count})).toBeVisible();
  }
  const vehicleDocs = group.getByRole('article', {name: '事务 发车前车辆资料清单'});
  fireEvent.click(within(vehicleDocs).getByRole('button', {name: '资料待交 4'}));
  const drawer = await screen.findByRole('dialog', {name: '发车前车辆资料清单'});
  expect(within(drawer).getByText('装箱清单')).toBeVisible();
  expect(within(drawer).getAllByText('上传文件')).toHaveLength(4);
  fireEvent.click(within(drawer).getByRole('button', {name: '关闭'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  const files = [{id: 'f1', owner_id: 'd0', owner_kind: 'document', filename: '进场检查表.pdf'}];
  view.rerender(managedView({...sample, work, steps: [], documents, files}));
  fireEvent.click(screen.getByRole('button', {name: '收起完成'}));
  expect(category).toHaveTextContent(/必交资料已交\s*1\s*\/\s*6/);
  expect(group.getByRole('button', {name: /资料待交\s*5/})).toBeVisible();
  expect(group.queryAllByRole('article')).toHaveLength(0);
  const search = screen.getByRole('textbox', {name: '查找项目事务'});
  fireEvent.change(search, {target: {value: '充电机'}});
  expect(group.getByRole('article', {name: '事务 充电机确认'})).toBeVisible();
  fireEvent.change(search, {target: {value: ''}});
  expect(group.queryByRole('article', {name: '事务 充电机确认'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', {name: /待完成\s*2/}));
  expect(group.getAllByRole('article')).toHaveLength(2);
  expect(group.getByRole('article', {name: '事务 现场流程梳理'})).toBeVisible();
});

it('普通入口默认全部收起，可以展开单个或全部，重新进入时恢复收起', () => {
  const view = renderManaged(duplicateCategories);
  const first = screen.getByRole('region', {name: '分类 1 检查'});
  const second = screen.getByRole('region', {name: '分类 2 检查'});
  expect(screen.getByRole('button', {name: '全部收起'})).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  fireEvent.click(within(second).getByRole('button', {name: '展开分类 2 检查'}));
  expect(within(first).queryAllByRole('article')).toHaveLength(0);
  expect(within(second).getByRole('article', {name: '事务 第二项'})).toBeVisible();
  fireEvent.click(within(second).getByRole('button', {name: '收起分类 2 检查'}));
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', {name: '全部展开'}));
  expect(screen.getAllByRole('article')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', {name: '全部收起'}));
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  expandCategory('1 检查');
  view.unmount();
  renderManaged(duplicateCategories);
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  expect(screen.getAllByRole('button', {name: /^展开分类 /})).toHaveLength(2);
});

it('勾选成功后自动收起，逐车最后一台确认后即使采购待到货也收起', async () => {
  const item = {id: 'i1', step_id: 's1', name: '定位标尺', arrived: false};
  const data = {...sample, documents: [], items: [item], marks: [{id: 'm1', step_id: 's1', vehicle_id: 'v1'}]};
  const save = vi.fn().mockResolvedValue(undefined);
  const view = renderManaged(data, undefined, save);
  fireEvent.click(screen.getByRole('button', {name: '收起完成'}));
  const complete = screen.getByRole('button', {name: '完成 现场确认'});
  complete.focus();
  fireEvent.click(complete);
  await waitFor(() => expect(save).toHaveBeenCalledWith('work', data.work[0], 'done', false, true));
  const completedWork = {...data, work: [{...data.work[0], done: true}]};
  view.rerender(managedView(completedWork));
  expect(screen.queryByRole('article', {name: '事务 现场确认'})).not.toBeInTheDocument();
  expect(screen.getByRole('article', {name: '事务 激光标定'})).toBeVisible();
  const vehiclesDone = {...completedWork, marks: [...data.marks, {id: 'm2', step_id: 's1', vehicle_id: 'v2'}]};
  view.rerender(managedView(vehiclesDone));
  expect(screen.queryByRole('article', {name: '事务 激光标定'})).not.toBeInTheDocument();
  const category = screen.getByRole('region', {name: '分类 实施准备'});
  expect(category).toHaveTextContent(/待到货\s*1/);
  fireEvent.click(within(category).getByRole('button', {name: '展开分类 实施准备'}));
  expect(screen.getByRole('article', {name: '事务 激光标定'})).toBeVisible();
});

it('项目和逐车检查要点直接展示，可勾选办理和逐车展开，资料详情按需打开',async()=>{
 const save=vi.fn().mockResolvedValue(undefined), mark=vi.fn().mockResolvedValue(undefined);
 const data={...sample,work:[{...sample.work[0], checks:[{id:'c2',name:'现场通道畅通',description:'按现场预定路线检查通道净宽',required:true,safety:true}]}]};
 renderManaged(data,undefined,save,mark);
 expandCategory('实施准备');
 expect(screen.getByRole('region',{name:'分类 实施准备'})).toBeVisible();
 const workRow = within(screen.getByRole('article', {name:'事务 现场确认'}));
 expect(workRow.getByText('现场通道畅通')).toBeVisible();
 expect(workRow.getByText('按现场预定路线检查通道净宽')).toBeVisible();
 expect(workRow.getByText('安全')).toBeVisible();
 expect(within(screen.getByRole('article', {name:'事务 激光标定'})).getByText('停车距离验证')).toBeVisible();
 expect(screen.queryByText('标定报告 · AGV-001')).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'修改分类'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'完成 现场确认'}));
 await waitFor(()=>expect(save).toHaveBeenCalledWith('work',data.work[0],'done',false,true));
 fireEvent.click(screen.getByRole('button',{name:'展开激光标定逐车执行'}));
 fireEvent.click(screen.getByRole('button',{name:'AGV-002 激光标定'}));
 await waitFor(()=>expect(mark).toHaveBeenCalledWith('v2','s1',true));
 fireEvent.click(screen.getByRole('button',{name:'查看详情 激光标定'}));
 expect(within(await screen.findByRole('dialog', {name: '激光标定'})).getByText('停车距离验证')).toBeVisible();
 expect(screen.getByText('标定报告 · AGV-001')).toBeVisible();
 expect(await screen.findByRole('button',{name:'修改分类'})).toBeVisible();
});

it('已办理但缺资料仍留在待办，参考和空表不算提交，采购在详情办理',async()=>{
 const item={id:'i1',work_id:'w1',name:'充电线',quantity:20,unit:'米',arrived:false};
 const data={...sample,steps:[],work:[{...sample.work[0],done:true,reference_docs:[{id:'ref',name:'安装指导书',file_id:'ref-file'}]}],documents:[{id:'d1',work_id:'w1',name:'检查表',required:true,blank_file_id:'blank'}],items:[item],files:[{id:'ref-file',filename:'参考.pdf',owner_kind:'document',owner_id:'d1'},{id:'blank',filename:'空表.xlsx',owner_kind:'document',owner_id:'d1'}]};
 const save=vi.fn().mockResolvedValue(undefined);
 renderManaged(data,'/projects/p1/plan?pending=1',save);
 const row=screen.getByRole('article',{name:'事务 现场确认'});
 expect(within(row).getByText('已办理')).toBeVisible();
 expect(within(row).getByRole('button',{name:'资料待交 1'})).toBeVisible();
 expect(within(row).getByRole('button',{name:'待到货 1'})).toBeVisible();
 expect(screen.queryByText('检查表')).not.toBeInTheDocument();
 fireEvent.click(within(row).getByRole('button',{name:'资料待交 1'}));
 expect(await screen.findByText('检查表')).toBeVisible();
 expect(screen.getByRole('link',{name:'安装指导书'})).toHaveAttribute('href','/preview/files/ref-file');
 expect(screen.getByRole('link',{name:'查看空白模板'})).toHaveAttribute('href','/preview/files/blank');
 fireEvent.click(screen.getByRole('button',{name:'下载安装指导书'}));expect(download).toHaveBeenCalledWith('/files/ref-file');
 fireEvent.click(screen.getByRole('button',{name:'下载空白模板'}));expect(download).toHaveBeenCalledWith('/files/blank');
 expect(screen.queryByText('空表.xlsx')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'到货 充电线'}));
 await waitFor(()=>expect(save).toHaveBeenCalledWith('items',item,'arrived',false,true));
});

it('URL范围筛选与关联资料搜索作用于主清单',()=>{
 renderManaged(sample,'/projects/p1/plan?scope=project&pending=1');
 expect(screen.queryByRole('article',{name:'事务 激光标定'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'筛选与工具'}));
 fireEvent.mouseDown(screen.getByRole('combobox',{name:'事务执行范围'}));
 fireEvent.click(screen.getByText('全部执行范围',{selector:'.ant-select-item-option-content'}));
 expect(screen.getByRole('article',{name:'事务 激光标定'})).toBeVisible();
 expect(screen.getByLabelText('当前筛选地址')).toHaveTextContent('?pending=1');
 fireEvent.change(screen.getByRole('textbox',{name:'查找项目事务'}),{target:{value:'标定报告'}});
 expect(screen.getByRole('article',{name:'事务 激光标定'})).toBeVisible();
 expect(screen.queryByRole('article',{name:'事务 现场确认'})).not.toBeInTheDocument();
});

it('分类内回车新增失败保留UUID，可连续录三项不弹详情',async()=>{
 vi.mocked(post).mockRejectedValueOnce(new Error('暂时不可用')).mockResolvedValue({});
 renderManaged(sample,'/projects/p1/plan?scope=vehicle&pending=1');
 const input=screen.getByPlaceholderText('添加「实施准备」事务，回车保存');input.focus();
 fireEvent.change(input,{target:{value:'临时现场点检'}});fireEvent.keyDown(input,{key:'Enter',code:'Enter'});fireEvent.keyUp(input,{key:'Enter',code:'Enter'});
 expect(await screen.findByText('暂时不可用')).toBeVisible();expect(input).toHaveValue('临时现场点检');
 fireEvent.keyDown(input,{key:'Enter',code:'Enter'});fireEvent.keyUp(input,{key:'Enter',code:'Enter'});await waitFor(()=>expect(input).toHaveValue(''));
 const first=vi.mocked(post).mock.calls[0][1];
 expect(post).toHaveBeenLastCalledWith('/projects/p1/work',{id:first.id,name:'临时现场点检',stage:'实施准备',chapter:'1 实施准备',note:''});
 expect(input).toBeVisible();
 expect(input).toHaveFocus();
 for(const name of ['二次核对','复核参数']){fireEvent.change(input,{target:{value:name}});fireEvent.keyDown(input,{key:'Enter',code:'Enter'});fireEvent.keyUp(input,{key:'Enter',code:'Enter'});await waitFor(()=>expect(input).toHaveValue(''));}
 expect(post).toHaveBeenCalledTimes(4);expect(new Set(vi.mocked(post).mock.calls.map(call=>call[1].id)).size).toBe(3);
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(screen.getByLabelText('当前筛选地址').textContent).toBe('');
});

it.each(['work','steps'] as const)('完整新增 %s 失败后保留所有填写和UUID',async kind=>{
 vi.mocked(post).mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue({});renderManaged();
 fireEvent.click(screen.getByRole('button',{name:'添加事务'}));const modal=await screen.findByRole('dialog',{name:'添加事务'});
 fireEvent.change(within(modal).getByRole('textbox',{name:'新增事务名称'}),{target:{value:'新增事务'}});
 fireEvent.change(within(modal).getByRole('combobox',{name:'新增事务分类'}),{target:{value:'临时检查'}});
 fireEvent.change(within(modal).getByRole('textbox',{name:'新增事务说明'}),{target:{value:'记录现场状态'}});
 if(kind==='steps'){fireEvent.mouseDown(within(modal).getByRole('combobox',{name:'新增事务执行范围'}));fireEvent.click(screen.getByText('每台车做一次',{selector:'.ant-select-item-option-content'}));}
 fireEvent.click(within(modal).getByRole('button',{name:'添加并打开事务'}));await within(modal).findByText('保存失败');
 fireEvent.click(within(modal).getByRole('button',{name:'添加并打开事务'}));await waitFor(()=>expect(post).toHaveBeenCalledTimes(2));
 const body=vi.mocked(post).mock.calls[0][1];
 expect(post).toHaveBeenLastCalledWith(`/projects/p1/${kind}`,expect.objectContaining({id:body.id,name:'新增事务',chapter:'临时检查',note:'记录现场状态'}));expect(body.stage).toBe(kind==='work'?'临时检查':undefined);
});

it('详情内分类CAS冲突保留草稿并重试',async()=>{
 vi.mocked(patch).mockRejectedValueOnce(new ApiError(409,{field:'stage',current:'同事分类',message:'已被修改'})).mockResolvedValueOnce({});
 renderManaged({...sample,work:[{...sample.work[0],stage:'实施准备'}]});
 expandCategory('实施准备');
 fireEvent.click(screen.getByRole('button',{name:'查看详情 现场确认'}));
 fireEvent.click(await screen.findByRole('button',{name:'修改分类'}));await screen.findByText('修改事务分类');
 fireEvent.change(screen.getByRole('combobox',{name:'事务所属分类'}),{target:{value:'现场复核'}});fireEvent.click(screen.getByRole('button',{name:'保存分类'}));
 await screen.findByText('分类被同事修改，你的填写已保留。');expect(screen.getByRole('combobox',{name:'事务所属分类'})).toHaveValue('现场复核');
 fireEvent.click(screen.getByRole('button',{name:'用我的分类重试'}));
 await waitFor(()=>expect(patch).toHaveBeenLastCalledWith('/projects/p1/work/w1',{chapter:{from:'1 实施准备',to:'现场复核'},stage:{from:'同事分类',to:'现场复核'}}));
});

it('删除只在详情内，确认保留资料物品并能撤销',async()=>{
 const confirm=vi.spyOn(Modal,'confirm').mockReturnValue({destroy:vi.fn(),update:vi.fn()});renderManaged();
 expandCategory('实施准备');
 expect(screen.queryByRole('button',{name:'删除事务'})).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'查看详情 现场确认'}));
 fireEvent.click(await screen.findByRole('button',{name:'删除事务'}));
 expect(confirm).toHaveBeenCalledWith(expect.objectContaining({content:expect.stringContaining('关联资料和物品继续保留')}));
 await act(async()=>{await confirm.mock.calls[0][0].onOk?.();});expect(remove).toHaveBeenCalledWith('/projects/p1/work/w1');
 fireEvent.click(screen.getByRole('button',{name:'撤销删除'}));await waitFor(()=>expect(post).toHaveBeenCalledWith('/projects/p1/work/w1/restore'));
});

it('次级工具保留两种排序与项目事务导入导出',async()=>{
 renderManaged({...sample,work:[...sample.work,{id:'w2',name:'后续工作',stage:'实施准备'}]});fireEvent.click(screen.getByRole('button',{name:'筛选与工具'}));fireEvent.click(screen.getByRole('button',{name:'导入、导出与整理'}));
 expect(await screen.findByText('导入项目事务')).toBeVisible();fireEvent.click(screen.getByRole('button',{name:'导出项目事务'}));expect(download).toHaveBeenCalledWith('/projects/p1/export.xlsx?kind=work');
 fireEvent.click(screen.getByRole('button',{name:'上移后续工作'}));await waitFor(()=>expect(put).toHaveBeenCalledWith('/projects/p1/work/order',{ids:['w2','w1']}));expect(screen.getByRole('heading',{name:'每车事务顺序'})).toBeVisible();
});

it('轮询完成并移组时保留行内草稿，切换筛选先确认',async()=>{
 const confirm=vi.spyOn(Modal,'confirm').mockReturnValue({destroy:vi.fn(),update:vi.fn()});const data={...sample,documents:[]},url='/projects/p1/plan?pending=1&scope=project';
 const {rerender}=renderManaged(data,url);const row=screen.getByRole('article',{name:'事务 现场确认'});
 fireEvent.click(within(row).getByRole('button',{name:'编辑事务名称'}));fireEvent.change(within(row).getByRole('textbox',{name:'事务名称'}),{target:{value:'尚未保存名称'}});
 rerender(managedView({...data,work:[{...data.work[0],done:true,chapter:'新分类',stage:'新分类'}]},url));expect(screen.getByRole('textbox',{name:'事务名称'})).toHaveValue('尚未保存名称');
 fireEvent.click(screen.getByRole('button',{name:/全部 1/}));expect(confirm).toHaveBeenCalledWith(expect.objectContaining({title:'放弃未保存的事务内容？'}));
 expect(screen.getByRole('textbox',{name:'事务名称'})).toHaveValue('尚未保存名称');act(()=>{confirm.mock.calls[0][0].onOk?.();});expect(screen.queryByRole('textbox',{name:'事务名称'})).not.toBeInTheDocument();
});

it('行内名称说明保存失败保留内容和开始编辑的原值',async()=>{
 const save=vi.fn().mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue(undefined);renderManaged(sample,undefined,save);
 expandCategory('实施准备');
 const row=screen.getByRole('article',{name:'事务 现场确认'});fireEvent.click(within(row).getByRole('button',{name:'编辑事务名称'}));
 fireEvent.change(within(row).getByRole('textbox',{name:'事务名称'}),{target:{value:'修正名称'}});fireEvent.blur(within(row).getByRole('textbox',{name:'事务名称'}));
 expect(await within(row).findByText('保存失败')).toBeVisible();expect(within(row).getByRole('textbox',{name:'事务名称'})).toHaveValue('修正名称');
 fireEvent.click(within(row).getByRole('button',{name:'重试保存'}));await waitFor(()=>expect(within(row).queryByRole('textbox',{name:'事务名称'})).not.toBeInTheDocument());
 expect(save).toHaveBeenLastCalledWith('work',sample.work[0],'name','现场确认','修正名称');fireEvent.click(within(row).getByRole('button',{name:'编辑办理说明'}));
 fireEvent.change(within(row).getByRole('textbox',{name:'办理说明'}),{target:{value:'新的说明'}});fireEvent.blur(within(row).getByRole('textbox',{name:'办理说明'}));
 await waitFor(()=>expect(save).toHaveBeenLastCalledWith('work',sample.work[0],'note','','新的说明'));
});

it('分类最后一项被同事删除时快速新增草稿仍保留',()=>{
 const data={...sample,steps:[],documents:[]};const {rerender}=renderManaged(data);
 expandCategory('实施准备');
 const input=screen.getByPlaceholderText('添加「实施准备」事务，回车保存');fireEvent.change(input,{target:{value:'尚未提交的新事务'}});
 rerender(managedView({...data,work:[]}));expect(screen.getByPlaceholderText('添加「实施准备」事务，回车保存')).toHaveValue('尚未提交的新事务');
});

it.each([['1 检查','2 检查'],['1 发车 / 1.1 检查','2 到场 / 2.1 检查']])('同名旧分类 %s 内快速新增保留完整chapter，不生成第三个分类',async(firstPath,secondPath)=>{
 const data={...sample,steps:[],documents:[],work:[{id:'a',name:'第一项',number:firstPath.split(' / ').at(-1)!.split(' ')[0]+'.1',chapter:firstPath,stage:'检查',done:false},{id:'b',name:'第二项',number:secondPath.split(' / ').at(-1)!.split(' ')[0]+'.1',chapter:secondPath,stage:'检查',done:false}]};
 const {rerender}=renderManaged(data);
 expect(screen.getByRole('region',{name:`分类 ${firstPath}`})).toBeVisible();
 const second=screen.getByRole('region',{name:`分类 ${secondPath}`});
 expandCategory(secondPath);
 const input=within(second).getByPlaceholderText('添加「检查」事务，回车保存');input.focus();fireEvent.change(input,{target:{value:'第二分类新事务'}});
 fireEvent.keyDown(input,{key:'Enter',code:'Enter'});fireEvent.keyUp(input,{key:'Enter',code:'Enter'});
 await waitFor(()=>expect(input).toHaveValue(''));
 expect(post).toHaveBeenCalledWith('/projects/p1/work',expect.objectContaining({name:'第二分类新事务',stage:'检查',chapter:secondPath}));
 const body=vi.mocked(post).mock.calls[0][1];rerender(managedView({...data,work:[...data.work,{...body,number:'',done:false}]}));
 expect(screen.getAllByRole('region',{name:/^分类 /})).toHaveLength(2);
 expect(within(screen.getByRole('region',{name:`分类 ${secondPath}`})).getByRole('article',{name:'事务 第二分类新事务'})).toBeVisible();
 expect(screen.queryByRole('region',{name:'分类 检查'})).not.toBeInTheDocument();
});

const duplicateCategories = {...sample,steps:[],documents:[],work:[{id:'a',name:'第一项',number:'1.1',chapter:'1 检查',stage:'检查',done:false},{id:'b',name:'第二项',number:'2.1',chapter:'2 检查',stage:'检查',done:false}]};
it('旧分类未改直接保存不发送PATCH，也不改写历史chapter',async()=>{
 renderManaged(duplicateCategories);
 expandCategory('1 检查');
 fireEvent.click(screen.getByRole('button',{name:'查看详情 第一项'}));fireEvent.click(await screen.findByRole('button',{name:'修改分类'}));
 expect(await screen.findByRole('combobox',{name:'事务所属分类'})).toHaveValue('1 检查');
 fireEvent.click(screen.getByRole('button',{name:'保存分类'}));await waitFor(()=>expect(screen.queryByRole('combobox',{name:'事务所属分类'})).not.toBeInTheDocument());expect(patch).not.toHaveBeenCalled();
});

it('修改分类可区分同名选项，保留选中原路径且stage保持显示名',async()=>{
 renderManaged(duplicateCategories);
 expandCategory('1 检查');
 fireEvent.click(screen.getByRole('button',{name:'查看详情 第一项'}));fireEvent.click(await screen.findByRole('button',{name:'修改分类'}));
 const input=await screen.findByRole('combobox',{name:'事务所属分类'});fireEvent.change(input,{target:{value:''}});fireEvent.keyDown(input,{key:'ArrowDown',code:'ArrowDown'});
 expect(screen.getByText('1 检查',{selector:'.ant-select-item-option-content'})).toBeInTheDocument();
 fireEvent.click(screen.getByText('2 检查',{selector:'.ant-select-item-option-content'}));fireEvent.click(screen.getByRole('button',{name:'保存分类'}));
 await waitFor(()=>expect(patch).toHaveBeenCalledWith('/projects/p1/work/a',{chapter:{from:'1 检查',to:'2 检查'},stage:{from:'检查',to:'检查'}}));
});

it('定位同名分类时焦点到对应标题，保留其他分类的快速新增草稿', () => {
  renderManaged(duplicateCategories);
  const first = screen.getByRole('region', {name:'分类 1 检查'});
  const second = screen.getByRole('region', {name:'分类 2 检查'});
  expandCategory('1 检查');
  const input = within(first).getByPlaceholderText('添加「检查」事务，回车保存');
  fireEvent.change(input, {target:{value:'待补充'}});
  fireEvent.click(screen.getByRole('button',{name:'筛选与工具'}));
  const jump = screen.getByRole('combobox', {name:'定位分类'});
  const target = within(jump).getByRole('option', {name:'2 检查'}) as HTMLOptionElement;
  fireEvent.change(jump, {target:{value:target.value}});
  expect(within(second).getByRole('heading')).toHaveFocus();
  expect(input).toHaveValue('待补充');
  fireEvent.change(input, {target:{value:''}});
  fireEvent.change(screen.getByRole('textbox', {name:'查找项目事务'}), {target:{value:'第二项'}});
  expect(screen.queryByRole('combobox', {name:'定位分类'})).not.toBeInTheDocument();
  expect(within(second).getByRole('article', {name:'事务 第二项'})).toBeVisible();
});

it('完整新增同名分类需明确选择，写原路径而非生成第三组',async()=>{
 renderManaged(duplicateCategories);fireEvent.click(screen.getByRole('button',{name:'添加事务'}));const modal=await screen.findByRole('dialog',{name:'添加事务'});
 fireEvent.change(within(modal).getByRole('textbox',{name:'新增事务名称'}),{target:{value:'新任务'}});
 const input=within(modal).getByRole('combobox',{name:'新增事务分类'});fireEvent.change(input,{target:{value:'检查'}});fireEvent.click(within(modal).getByRole('button',{name:'添加并打开事务'}));
 expect(await within(modal).findByText('存在多个同名分类，请选择带路径的分类，或填写不同的新名称。')).toBeInTheDocument();expect(post).not.toHaveBeenCalled();
 fireEvent.change(input,{target:{value:''}});fireEvent.keyDown(input,{key:'ArrowDown',code:'ArrowDown'});fireEvent.click(screen.getByText('2 检查',{selector:'.ant-select-item-option-content'}));fireEvent.click(within(modal).getByRole('button',{name:'添加并打开事务'}));
 await waitFor(()=>expect(post).toHaveBeenCalledWith('/projects/p1/work',expect.objectContaining({name:'新任务',chapter:'2 检查',stage:'检查'})));
});
