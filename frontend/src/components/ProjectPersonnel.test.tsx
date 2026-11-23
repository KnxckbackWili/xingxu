import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, patch } from "../api/client";
import type { Project } from "../api/types";
import { ProjectPersonnel } from "./ProjectPersonnel";

vi.mock("../api/client", async () => ({...await vi.importActual("../api/client"), patch: vi.fn()}));
const project: Project = {id: "p", name: "立库", customer: "", contract_no: "", note: "", is_closed: false, rev: 1};
beforeEach(() => vi.resetAllMocks());

it("可从七个常用姓名和已有自定义姓名中多选，可直接保存手动输入的人名", async () => {
  const saved = vi.fn();
  const updated = {...project, personnel: ["陆晨", "王工", "李工", "赵工", "周工", "孙工", "钱工"], rev: 2};
  vi.mocked(patch).mockResolvedValue(updated);
  render(<ProjectPersonnel project={project} onSaved={saved} suggestions={["王工", "陆晨", "王工"]} />);
  fireEvent.click(screen.getByRole("button", {name: "立库的项目人员，未设置"}));
  const choices = within(screen.getByRole("group", {name: "可选项目人员"}));
  expect(choices.getAllByRole("checkbox").map(input => input.parentElement?.textContent)).toEqual([
    "谭京鸿", "孙晓杰", "陆晨", "陈新杰", "方国梁", "朱航宇", "江鑫", "王工",
  ]);
  fireEvent.click(choices.getByRole("checkbox", {name: "陆晨"}));
  fireEvent.click(choices.getByRole("checkbox", {name: "王工"}));
  expect(choices.getByRole("checkbox", {name: "陆晨"})).toBeChecked();
  expect(choices.getByRole("checkbox", {name: "王工"})).toBeChecked();
  const input = screen.getByRole("textbox", {name: "手动添加姓名"});
  fireEvent.change(input, {target: {value: " 陆晨 "}});
  fireEvent.click(screen.getByRole("button", {name: "添加姓名"}));
  expect(within(screen.getByRole("list", {name: "已选人员"})).getAllByRole("listitem")).toHaveLength(2);
  fireEvent.change(input, {target: {value: " 李工、赵工,陆晨，周工\n孙工；钱工 "}});
  fireEvent.click(screen.getByRole("button", {name: "保存人员"}));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(updated));
  expect(patch).toHaveBeenCalledWith("/projects/p", {personnel: {from: [], to: updated.personnel}});
});

it("输入法选词回车保留草稿，普通回车添加，可移除人员并清空名单", async () => {
  const saved = vi.fn();
  vi.mocked(patch).mockResolvedValue({...project, personnel: [], rev: 2});
  render(<ProjectPersonnel project={{...project, personnel: ["江鑫"]}} onSaved={saved} />);
  fireEvent.click(screen.getByRole("button", {name: "立库的项目人员，江鑫"}));
  const input = screen.getByRole("textbox", {name: "手动添加姓名"});
  fireEvent.change(input, {target: {value: "黄工"}});
  fireEvent.keyDown(input, {key: "Enter", code: "Enter", keyCode: 229, isComposing: true});
  fireEvent.keyUp(input, {key: "Enter", code: "Enter", keyCode: 13});
  expect(screen.queryByRole("button", {name: "移除黄工"})).not.toBeInTheDocument();
  fireEvent.keyDown(input, {key: "Enter", code: "Enter", keyCode: 13});
  fireEvent.click(screen.getByRole("button", {name: "移除黄工"}));
  fireEvent.click(screen.getByRole("button", {name: "移除江鑫"}));
  fireEvent.change(input, {target: {value: "陆".repeat(101)}});
  expect(screen.getByRole("button", {name: "保存人员"})).toBeDisabled();
  fireEvent.change(input, {target: {value: "  "}});
  fireEvent.click(screen.getByRole("button", {name: "保存人员"}));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(patch).toHaveBeenCalledWith("/projects/p", {personnel: {from: ["江鑫"], to: []}});
});

it("冲突后保留手动输入，按对方的最新名单再次提交", async () => {
  const saved = vi.fn();
  const before = {...project, personnel: ["孙晓杰"]};
  const other = ["方国梁", "孙晓杰"];
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {field: "personnel", current: other, changed_by: "王工"}))
    .mockResolvedValueOnce({...before, personnel: ["孙晓杰", "许工"], rev: 3});
  const view = render(<ProjectPersonnel project={before} onSaved={saved} />);
  fireEvent.click(screen.getByRole("button", {name: "立库的项目人员，孙晓杰"}));
  const input = screen.getByRole("textbox", {name: "手动添加姓名"});
  fireEvent.change(input, {target: {value: "许工"}});
  view.rerender(<ProjectPersonnel project={{...before, personnel: other, rev: 2}} onSaved={saved} />);
  fireEvent.click(screen.getByRole("button", {name: "保存人员"}));
  expect(await screen.findByText("最新名单：方国梁、孙晓杰")).toBeInTheDocument();
  expect(input).toHaveValue("许工");
  fireEvent.click(screen.getByRole("button", {name: /保存我的名单/}));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(patch).toHaveBeenNthCalledWith(1, "/projects/p", {personnel: {from: ["孙晓杰"], to: ["孙晓杰", "许工"]}});
  expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {personnel: {from: other, to: ["孙晓杰", "许工"]}});
});
