import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Toolbar } from './Shared';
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
