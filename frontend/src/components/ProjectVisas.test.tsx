import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import dayjs from "dayjs";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, patch } from "../api/client";
import type { Project, VisaRecord } from "../api/types";
import { ProjectVisaEditor, ProjectVisas } from "./ProjectVisas";

vi.mock("../api/client", async () => ({...await vi.importActual("../api/client"), patch: vi.fn()}));
const project: Project = {id: "p", name: "海外项目", customer: "", contract_no: "", note: "", is_closed: false, rev: 1, personnel: ["陆晨"]};
const pending: VisaRecord = {person: "陆晨", destination: "匈牙利", status: "办理中", valid_until: null};
beforeEach(() => vi.resetAllMocks());

it("未登记时不占用总览空间；首次可从项目人员中选取，也可手动登记其他出行人员", async () => {
  const onSaved = vi.fn();
  const {rerender} = render(<ProjectVisas project={project} compact onSaved={onSaved} />);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  rerender(<ProjectVisas project={project} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", {name: /登记签证/}));
  const person = screen.getByLabelText("出行人员");
  const suggestions = document.getElementById(person.getAttribute("list")!) as HTMLDataListElement;
  expect(Array.from(suggestions.options, item => item.value)).toEqual(["陆晨"]);
  expect(screen.getByRole("button", {name: "保存签证"})).toBeDisabled();
  fireEvent.change(person, {target: {value: " 王工 "}});
  fireEvent.change(screen.getByLabelText("目的地"), {target: {value: " 泰国 "}});
  fireEvent.change(screen.getByLabelText("办理状态"), {target: {value: "免签"}});
  const record: VisaRecord = {person: "王工", destination: "泰国", status: "免签", valid_until: null};
  const updated = {...project, visa_records: [record], rev: 2};
  vi.mocked(patch).mockResolvedValue(updated);
  fireEvent.click(screen.getByRole("button", {name: "保存签证"}));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
  expect(patch).toHaveBeenCalledWith("/projects/p", {visa_records: {from: [], to: [record]}});
});

it("摘要按人员显示签证剩余天数，无有效期时显示办理情况，目的地仍可在详情查看", () => {
  const until = dayjs().format("YYYY-MM-DD");
  const old = dayjs().subtract(1, "day").format("YYYY-MM-DD");
  const future = dayjs().add(14, "day").format("YYYY-MM-DD");
  const rows: VisaRecord[] = [
    {...pending, status: "已出签", valid_until: old}, {...pending, person: "李工", status: "已出签", valid_until: until},
    {...pending, person: "张工", destination: "越南"}, {...pending, person: "周工", status: "已出签"},
    {...pending, destination: "俄罗斯", status: "免签", valid_until: future},
  ];
  render(<ProjectVisas project={{...project, visa_records: rows}} compact onSaved={vi.fn()} />);
  const summary = screen.getByRole("button", {name: /签证情况/});
  for (const text of ["陆晨 已过期 1 天", "李工 今天到期", "张工 办理中", "周工 未填有效期", "陆晨 剩 14 天"]) expect(summary).toHaveTextContent(text);
  expect(summary).not.toHaveTextContent(/匈牙利|越南|俄罗斯/);
  fireEvent.click(summary);
  const list = screen.getByRole("list", {name: "签证记录"});
  const person = within(list).getByRole("button", {name: "编辑陆晨前往匈牙利的签证"});
  expect(person).toHaveTextContent(`有效期至 ${old}`);
  expect(person).toHaveTextContent("已过期");
});

it("同一人可以登记不同目的地；重复的人员和目的地不能保存", async () => {
  const before = {...project, visa_records: [pending]};
  render(<ProjectVisaEditor project={before} onSaved={vi.fn()} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "登记签证"}));
  fireEvent.change(screen.getByLabelText("出行人员"), {target: {value: pending.person}});
  fireEvent.change(screen.getByLabelText("目的地"), {target: {value: pending.destination}});
  expect(screen.getByRole("button", {name: "保存签证"})).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("已有签证记录");
  fireEvent.change(screen.getByLabelText("目的地"), {target: {value: "巴西"}});
  expect(screen.getByRole("button", {name: "保存签证"})).toBeEnabled();
  fireEvent.click(screen.getByRole("button", {name: /^取\s*消$/}));
  expect(screen.getByRole("list", {name: "签证记录"})).toBeInTheDocument();
  expect(patch).not.toHaveBeenCalled();
});

it("冲突后保留编辑中的办理结果，保存我的修改时合并其他人刚登记的签证", async () => {
  const before = {...project, visa_records: [pending]};
  const current: VisaRecord[] = [{...pending, status: "待办理"}, {...pending, person: "王工", destination: "泰国", status: "免签"}];
  const until = "2032-09-20";
  const updated = {...before, rev: 3, visa_records: [{...pending, status: "已出签", valid_until: until}, current[1]]};
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {field: "visa_records", current, changed_by: "李工"})).mockResolvedValueOnce(updated);
  const saved = vi.fn();
  const view = render(<ProjectVisaEditor project={before} onSaved={saved} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "编辑陆晨前往匈牙利的签证"}));
  fireEvent.change(screen.getByLabelText("办理状态"), {target: {value: "已出签"}});
  fireEvent.change(screen.getByLabelText(/有效期至/), {target: {value: until}});
  view.rerender(<ProjectVisaEditor project={{...before, visa_records: current}} onSaved={saved} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "保存签证"}));
  expect(await screen.findByText("李工刚更新了签证情况")).toBeInTheDocument();
  expect(screen.getByLabelText(/有效期至/)).toHaveValue(until);
  fireEvent.click(screen.getByRole("button", {name: "保存我的修改"}));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(updated));
  expect(patch).toHaveBeenNthCalledWith(1, "/projects/p", {visa_records: {from: [pending], to: [updated.visa_records[0]]}});
  expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {visa_records: {from: current, to: updated.visa_records}});
});

it("移除最后一条签证需要确认，冲突时可保留同事重新提交的记录", async () => {
  const before = {...project, visa_records: [pending]};
  const current: VisaRecord[] = [{...pending, status: "已出签"}];
  const saved = vi.fn();
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {field: "visa_records", current, changed_by: "同事"}))
    .mockResolvedValueOnce({...project, visa_records: current});
  render(<ProjectVisaEditor project={before} onSaved={saved} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "编辑陆晨前往匈牙利的签证"}));
  fireEvent.click(screen.getByRole("button", {name: "移除记录"}));
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "确认移除"}));
  fireEvent.click(await screen.findByRole("button", {name: "保留最新记录"}));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(patch).toHaveBeenNthCalledWith(1, "/projects/p", {visa_records: {from: [pending], to: []}});
  expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {visa_records: {from: current, to: current}});
});

it("跨过本地到期日午夜自动更新，在后台跨天后重新聚焦也会更新", () => {
  vi.useFakeTimers();
  try {
    const current = new Date(2028, 5, 5, 23, 59, 59, 800);
    vi.setSystemTime(current);
    const rows: VisaRecord[] = [
      {...pending, status: "已出签", valid_until: "2028-06-05"},
      {...pending, person: "李工", status: "已出签", valid_until: "2028-06-08"},
    ];
    render(<ProjectVisas project={{...project, visa_records: rows}} onSaved={vi.fn()} />);
    const summary = screen.getByRole("button", {name: /签证情况/});
    expect(summary).toHaveTextContent("陆晨 今天到期");
    expect(summary).toHaveTextContent("李工 剩 3 天");
    act(() => { vi.advanceTimersByTime(250); });
    expect(summary).toHaveTextContent("陆晨 已过期 1 天");
    expect(summary).toHaveTextContent("李工 剩 2 天");
    vi.setSystemTime(new Date(2028, 5, 9, 8));
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(summary).toHaveTextContent("陆晨 已过期 4 天");
    expect(summary).toHaveTextContent("李工 已过期 1 天");
  } finally { vi.useRealTimers(); }
});

it("签证过期满一周后自动关闭：摘要不再提醒，详情列表仍保留并标为已关闭", () => {
  const day = (n: number) => dayjs().add(n, "day").format("YYYY-MM-DD");
  const rows: VisaRecord[] = [
    {...pending, status: "免签", valid_until: day(-6)},
    {...pending, person: "李工", status: "已出签", valid_until: day(-7)},
    {...pending, person: "张工", status: "办理中", valid_until: null},
  ];
  render(<ProjectVisas project={{...project, visa_records: rows}} compact onSaved={vi.fn()} />);
  const summary = screen.getByRole("button", {name: /签证情况/});
  expect(summary).toHaveTextContent("陆晨 已过期 6 天");
  expect(summary).toHaveTextContent("张工 办理中");
  expect(summary).not.toHaveTextContent("李工");
  fireEvent.click(summary);
  const closed = within(screen.getByRole("list", {name: "签证记录"})).getByRole("button", {name: "编辑李工前往匈牙利的签证"});
  expect(closed).toHaveTextContent("已关闭");
});

it("全部签证都已关闭时总览只保留登记入口，点开仍能看到原记录", () => {
  const old = dayjs().subtract(10, "day").format("YYYY-MM-DD");
  const rows: VisaRecord[] = [{...pending, status: "已出签", valid_until: old}];
  const {rerender} = render(<ProjectVisas project={{...project, visa_records: rows}} compact onSaved={vi.fn()} />);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  rerender(<ProjectVisas project={{...project, visa_records: rows}} compact showEmpty onSaved={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", {name: "海外项目的签证情况，登记签证"}));
  expect(screen.getByRole("button", {name: "编辑陆晨前往匈牙利的签证"})).toHaveTextContent("已关闭");
});
