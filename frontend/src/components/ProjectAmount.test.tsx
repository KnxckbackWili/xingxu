import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, patch } from "../api/client";
import { formatYuan, parseYuan } from "../api/money";
import type { Project } from "../api/types";
import { ProjectAmount } from "./ProjectAmount";

vi.mock("../api/client", async () => ({...await vi.importActual("../api/client"), patch: vi.fn()}));
const project: Project = {id: "p", name: "苏州工厂", contract_no: "", customer: "", note: "", is_closed: false, rev: 1};
beforeEach(() => vi.resetAllMocks());

it("区分空白与零，精确到分，并限制单个项目金额", () => {
  expect(parseYuan(" ")).toBeNull();
  expect(parseYuan("0")).toBe(0);
  expect(parseYuan(".05")).toBe(5);
  expect(parseYuan("１，２３４．５")).toBe(123450);
  expect(parseYuan("999,999,999,999.99")).toBe(99999999999999);
  for (const value of ["1,2", "1000000000000", "0.009", "-5", "1e2", "."]) {
    expect(() => parseYuan(value)).toThrow();
  }
  expect(formatYuan(99999999999999)).toBe("999,999,999,999.99");
  expect(formatYuan(10000000000000001n)).toBe("100,000,000,000,000.01");
});

it("冲突发生后可用最新的空值作为原值保存自己的金额", async () => {
  const saved = vi.fn();
  const updated = {...project, amount_fen: 0, rev: 3};
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {field: "amount_fen", current: null, changed_by: "王工"}))
    .mockResolvedValueOnce(updated);
  render(<ProjectAmount project={{...project, amount_fen: 15020}} onSaved={saved} />);
  fireEvent.click(screen.getByRole("button", {name: "苏州工厂的项目金额，¥150.20"}));
  const input = screen.getByRole("textbox", {name: "项目金额（元）"});
  fireEvent.change(input, {target: {value: "0.001"}});
  expect(screen.getByRole("button", {name: "保存金额"})).toBeDisabled();
  fireEvent.change(input, {target: {value: "0"}});
  fireEvent.click(screen.getByRole("button", {name: "保存金额"}));
  expect(await screen.findByText("王工刚清空了项目金额")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: /保存我的金额/}));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(updated));
  expect(patch).toHaveBeenNthCalledWith(1, "/projects/p", {amount_fen: {from: 15020, to: 0}});
  expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {amount_fen: {from: null, to: 0}});
});

it("可以清空零元项目", async () => {
  const saved = vi.fn();
  vi.mocked(patch).mockResolvedValue({...project, amount_fen: null, rev: 2});
  render(<ProjectAmount project={{...project, amount_fen: 0}} onSaved={saved} />);
  fireEvent.click(screen.getByRole("button", {name: "苏州工厂的项目金额，¥0.00"}));
  fireEvent.change(screen.getByRole("textbox"), {target: {value: ""}});
  fireEvent.click(screen.getByRole("button", {name: "保存金额"}));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(patch).toHaveBeenCalledWith("/projects/p", {amount_fen: {from: 0, to: null}});
});
