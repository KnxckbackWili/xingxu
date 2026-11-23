import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ProjectCreate } from './Home';
import { api, post } from '../api/client';
vi.mock('../api/client', async () => ({ ...(await vi.importActual<any>('../api/client')), api: vi.fn(), post: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue([{ id: 'template', name: '层级模板', rows: [
    { id: 'parent', name: '项目对接', kind: 'work', number: '1', optional: true },
    { id: 'child', parent_id: 'parent', name: '接口资料', kind: 'document', number: '1.1', optional: true },
    { id: 'other', name: '培训', kind: 'work', number: '2', optional: true },
  ] }]);
  vi.mocked(post).mockResolvedValue({ id: 'new-project' });
});
it('新建项目取消上级可选事项时，同时排除子事项，并保留其他选择', async () => {
  render(<ProjectCreate />);
  fireEvent.click(screen.getByRole('button', { name: /新建项目/ }));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/templates'));
  fireEvent.change(screen.getByPlaceholderText('例如：苏州工厂 AGV 项目'), { target: { value: '子事项选择验收' } });
  fireEvent.change(screen.getByRole('textbox', {name: '项目备注'}), {target: {value: '入场前请联系仓管'}});
  fireEvent.change(screen.getByRole('textbox', {name: '项目金额（元）'}), {target: {value: '8,900.01'}});
  fireEvent.change(screen.getByLabelText('预计验收时间'), {target: {value: '2028-02-29'}});
  fireEvent.click(screen.getByRole('button', {name: /选择人员（可多选）/}));
  fireEvent.click(screen.getByRole('checkbox', {name: '陆晨'}));
  fireEvent.click(screen.getByRole('checkbox', {name: '江鑫'}));
  fireEvent.change(screen.getByRole('textbox', {name: '手动添加姓名'}), {target: {value: '周工、柳工，陆晨'}});
  fireEvent.mouseDown(screen.getByRole('combobox', {name: '项目模板'}));
  fireEvent.click(await screen.findByText('层级模板'));
  const parent = await screen.findByRole('checkbox', { name: '1 项目对接' });
  const child = screen.getByRole('checkbox', { name: '1.1 接口资料' });
  expect(parent).toBeChecked();
  expect(child).toBeChecked();
  fireEvent.click(parent);
  await waitFor(() => { expect(child).not.toBeChecked(); expect(child).toBeDisabled(); });
  expect(screen.getByRole('checkbox', { name: '2 培训' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '创建项目' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/projects', expect.objectContaining({
    optional_row_ids: ['other'], note: '入场前请联系仓管', amount_fen: 890001, expected_acceptance_date: '2028-02-29', personnel: ['陆晨', '江鑫', '周工', '柳工'],
  })));
});
