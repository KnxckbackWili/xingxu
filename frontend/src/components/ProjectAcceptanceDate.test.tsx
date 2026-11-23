import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, patch } from "../api/client";
import type { Project } from "../api/types";
import { ProjectAcceptanceDate } from "./ProjectAcceptanceDate";

vi.mock("../api/client", async () => ({...await vi.importActual("../api/client"), patch: vi.fn()}));
const project: Project = {id: "p", name: "苏州项目", contract_no: "", customer: "", note: "", is_closed: false, rev: 1};
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

it("从旧项目补录预计验收日期，遇到并发修改仍保留所选日期", async () => {
  const onSaved = vi.fn();
  const updated = {...project, expected_acceptance_date: "2028-02-29", rev: 3};
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {field: "expected_acceptance_date", current: "2028-03-01", changed_by: "陆晨"}))
    .mockResolvedValueOnce(updated);
  render(<ProjectAcceptanceDate project={project} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", {name: "苏州项目的预计验收时间，未填写"}));
  const picker = screen.getByLabelText("预计验收时间");
  expect(picker).toHaveAttribute("type", "date");
  fireEvent.change(picker, {target: {value: "2028-02-29"}});
  fireEvent.click(screen.getByRole("button", {name: "保存日期"}));
  expect(await screen.findByText("陆晨刚将预计验收时间改为 2028-03-01")).toBeInTheDocument();
  expect(picker).toHaveValue("2028-02-29");
  fireEvent.click(screen.getByRole("button", {name: /保存我的日期/}));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
  expect(patch).toHaveBeenNthCalledWith(1, "/projects/p", {expected_acceptance_date: {from: null, to: "2028-02-29"}});
  expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {expected_acceptance_date: {from: "2028-03-01", to: "2028-02-29"}});
});

it("只有确认保存才清空原来的日期", async () => {
  const onSaved = vi.fn();
  vi.mocked(patch).mockResolvedValue({...project, expected_acceptance_date: null, rev: 2});
  render(<ProjectAcceptanceDate project={{...project, expected_acceptance_date: "2026-11-30"}} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", {name: "苏州项目的预计验收时间，2026-11-30"}));
  fireEvent.click(screen.getByRole("button", {name: "清空日期"}));
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "保存日期"}));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(patch).toHaveBeenCalledWith("/projects/p", {expected_acceptance_date: {from: "2026-11-30", to: null}});
});

it.each([
  ["2028-03-15", null], ["2028-03-14", "还有 14 天"], ["2028-03-01", "还有 1 天"],
  ["2028-02-29", "今天验收"], ["2028-02-28", "已超期 1 天"],
])("按上海自然日计算 %s 的验收提醒", (due, warning) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2028-02-28T16:15:00Z"));
  render(<ProjectAcceptanceDate project={{...project, expected_acceptance_date: due}} onSaved={vi.fn()} />);
  const button = screen.getByRole("button", {name: `苏州项目的预计验收时间，${due}`});
  if (warning) {
    expect(button).toHaveAttribute("data-reminder", "true");
    expect(button).toHaveAccessibleDescription(warning);
    expect(screen.getByText(warning)).toBeVisible();
  } else {
    expect(button).not.toHaveAttribute("data-reminder");
    expect(button).not.toHaveAccessibleDescription();
  }
});

it("跨上海午夜进入提醒区间，后台跨日回来重新核对", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2028-02-28T15:59:59.500Z"));
  render(<ProjectAcceptanceDate project={{...project, expected_acceptance_date: "2028-03-14"}} onSaved={vi.fn()} />);
  const date = screen.getByRole("button");
  expect(date).not.toHaveAttribute("data-reminder");
  act(() => { vi.advanceTimersByTime(500); });
  expect(date).toHaveAccessibleDescription("还有 14 天");
  vi.setSystemTime(new Date("2028-03-14T16:05:00Z"));
  fireEvent.focus(window);
  expect(date).toHaveAccessibleDescription("已超期 1 天");
  expect(patch).not.toHaveBeenCalled();
});

it("验收阶段补录预计日期后，立即显示两周内的倒计时", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-23T02:00:00Z"));
  const active = {...project, status_label: "验收"};
  const onSaved = vi.fn();
  const view = render(<ProjectAcceptanceDate project={active} onSaved={onSaved} />);
  expect(screen.getByRole("button")).not.toHaveAttribute("data-reminder");
  view.rerender(<ProjectAcceptanceDate project={{...active, expected_acceptance_date: "2026-11-29"}} onSaved={onSaved} />);
  const date = screen.getByRole("button");
  expect(date).toHaveAttribute("data-reminder", "true");
  expect(date).toHaveAccessibleDescription("还有 6 天");
});

it("已盖章、售后、已结束和未填日期不提醒，暂停项目仍提示验收节点", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-02T03:00:00Z"));
  const current = {...project, expected_acceptance_date: "2027-01-01"};
  const dateCell = (p: Project) => <ProjectAcceptanceDate project={p} onSaved={vi.fn()} />;
  const view = render(dateCell({...current, status_label: "暂停"}));
  const date = screen.getByRole("button");
  expect(date).toHaveAccessibleDescription("已超期 1 天");
  for (const status_label of ["验收盖章", "售后"]) {
    view.rerender(dateCell({...current, status_label}));
    expect(date).not.toHaveAttribute("data-reminder");
  }
  view.rerender(dateCell({...current, is_closed: true}));
  expect(date).not.toHaveAttribute("data-reminder");
  view.rerender(dateCell({...current, expected_acceptance_date: null}));
  expect(date).toHaveTextContent("未填写");
  expect(date).not.toHaveAttribute("data-reminder");
});
