import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { FileArea, Toolbar } from './Shared';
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
 fireEvent.drop(container.querySelector('.file-area')!,{dataTransfer:{files:[new File(['x'],'fake.zip')]}});
 expect(api).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();
 await user.click(screen.getByRole('button',{name:'下载文件'}));
 expect(download).toHaveBeenCalledWith('/files/f');
});
