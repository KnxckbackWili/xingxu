import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { message } from 'antd';
import { DocumentUploadButton, FileArea, Toolbar } from './Shared';
import { api, download, remove } from '../api/client';
vi.mock('../api/client', async()=>({...await vi.importActual<any>('../api/client'), api:vi.fn(), download:vi.fn(), remove:vi.fn()}));
it('整行筛选标签可点击和键盘操作，每次只切换一次', async()=>{
 const change=vi.fn();const user=userEvent.setup();
 const {rerender}=render(<Toolbar only={false} setOnly={change} exportPath="/test.xlsx" onRefresh={()=>{}}/>);
 await user.click(screen.getByText('只看没做的'));
 expect(change).toHaveBeenCalledTimes(1);expect(change).toHaveBeenLastCalledWith(true);
 rerender(<Toolbar only={true} setOnly={change} exportPath="/test.xlsx" onRefresh={()=>{}}/>);
 const control=screen.getByRole('switch',{name:'只看没做的'});expect(control).toHaveAttribute('aria-checked','true');
 control.focus();await user.keyboard('{Enter}');
 expect(change).toHaveBeenCalledTimes(2);expect(change).toHaveBeenLastCalledWith(false);
});

it('历史文件只读模式保留下载且不允许上传、删除或拖放写入', async()=>{
 const user=userEvent.setup();
 const {container}=render(<FileArea readOnly projectId="p" ownerKind="visit-check" ownerId="c" files={[{id:'f',filename:'参数.zip',mime:'application/zip',size:120}]} onRefresh={()=>{}}/>);
 expect(screen.queryByRole('button',{name:'删除文件'})).not.toBeInTheDocument();
 expect(container.querySelector('input[type=file]')).toBeNull();
 const preview=screen.getByRole('link',{name:'参数.zip'});
 expect(preview).toHaveAttribute('href','/preview/files/f');expect(preview).toHaveAttribute('target','_blank');
 fireEvent.drop(container.querySelector('.file-area')!,{dataTransfer:{files:[new File(['x'],'fake.zip')]}});
 expect(api).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();
 await user.click(screen.getByRole('button',{name:'下载文件'}));
 expect(download).toHaveBeenCalledWith('/files/f');
});

it('资料行可用键盘上传，多文件部分成功后即使行已收起也会刷新', async () => {
  const refresh = vi.fn();
  let completeFirst!: () => void;
  vi.mocked(api).mockReset()
    .mockImplementationOnce(() => new Promise<void>(resolve => { completeFirst = resolve; }))
    .mockRejectedValueOnce(new Error('文件太大'));
  const report = vi.spyOn(message, 'error');
  try {
    const user = userEvent.setup();
    const { container, unmount } = render(
      <DocumentUploadButton projectId="p" ownerId="d2" label="上传调试报告" onRefresh={refresh} />
    );
    const button = screen.getByRole('button', {name: '上传调试报告'});
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const openPicker = vi.spyOn(input, 'click');
    button.focus();
    await user.keyboard('{Enter}');
    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(input).toHaveAttribute('aria-label', '上传调试报告');
    expect(input.multiple).toBe(true);

    fireEvent.change(input, {target: {files: [new File(['a'], '报告.pdf'), new File(['b'], '照片.zip')]}});
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(input).toBeDisabled();
    unmount();
    completeFirst();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    const names = vi.mocked(api).mock.calls.map(([path, request]) => {
      expect(path).toBe('/projects/p/files');
      expect(request?.method).toBe('POST');
      const body = request?.body as FormData;
      expect(body.get('owner_kind')).toBe('document');
      expect(body.get('owner_id')).toBe('d2');
      return (body.get('file') as File).name;
    });
    expect(names).toEqual(['报告.pdf', '照片.zip']);
    expect(report).toHaveBeenCalledWith(expect.stringContaining('已上传 1 个文件'));
  } finally {
    report.mockRestore();
  }
});
