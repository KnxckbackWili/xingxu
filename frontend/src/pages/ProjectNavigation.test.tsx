import { render, screen, within, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import ProjectPage from './Project';
import Home from './Home';
import type { Snapshot } from '../api/types';

const mockSnapshot = vi.hoisted(() => vi.fn());
vi.mock('../sync/useSnapshot', () => ({ useSnapshot: mockSnapshot }));
vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), api: vi.fn().mockResolvedValue([]) }));
vi.mock('../components/ProjectOutline', () => ({ default: () => <div>事务办理区域</div> }));

const sample: Snapshot = {
  project: { id: 'p1', name: '入口验收', customer: '', contract_no: '', note: '', is_closed: false, rev: 1 },
  rev: 1, vehicles: [], work: [{ id: 'w1', name: '部署调度', done: false }], steps: [],
  marks: [], vehicle_records: [], issues: [], documents: [], items: [], files: [],
};

beforeEach(() => vi.clearAllMocks());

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
  expect(within(nav).getByRole('link', { name: /进退场/ })).toBeVisible();
});

it('首页项目事务缺口直接进入项目一次的待办筛选', () => {
  mockSnapshot.mockReturnValue({ data: { projects: [{ ...sample.project, gaps: { work: 1 }, totals: {}, details: { work: [{ id: 'w1', label: '部署调度' }] } }] }, loading: false, error: '', refresh: vi.fn(), setData: vi.fn() });
  const router = createMemoryRouter([{ path: '/', element: <Home /> }]);
  render(<RouterProvider router={router} />);
  const links = screen.getAllByRole('link', { name: /1\s*项待执行/ });
  for (const link of links) expect(link).toHaveAttribute('href', '/projects/p1/plan?pending=1&scope=project');
  expect(screen.getAllByText('项目事务').length).toBeGreaterThan(0);
});
