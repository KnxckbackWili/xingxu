import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SiteItems from "./SiteItems";
import { post } from "../api/client";
import type { Snapshot } from "../api/types";

vi.mock("../api/client", async () => ({
  ...(await vi.importActual<any>("../api/client")),
  post: vi.fn(),
}));
const base: Snapshot & { item_movements: any[] } = {
  project: { id: "p1", name: "现场项目", contract_no: "", customer: "", note: "", is_closed: false, rev: 1 },
  rev: 1, steps: [], vehicles: [], marks: [], vehicle_records: [], work: [], issues: [], documents: [], files: [],
  items: [{ id: "i1", name: "工具箱", quantity: 10, stock_quantity: 6, borrowed_quantity: 4, unit: "件", location: "库房", arrived: true }],
  item_movements: [{ id: "loan1", item_id: "i1", movement_type: "borrow", quantity: 4, outstanding_quantity: 4,
    returned_quantity: 0, balance_after: 6, borrowed_after: 4, handler: "张工", from_location: "库房", to_location: "A区",
    occurred_on: "2026-11-11", created_at: "2026-11-11T01:00:00Z", created_by_name: "李工" }],
};
beforeEach(() => Object.defineProperty(navigator, "onLine", { configurable: true, value: true }));
afterEach(() => vi.clearAllMocks());

it("物品台账和流转记录分别显示对应工具", () => {
  render(<SiteItems snapshot={base} projectId="p1" setOnly={vi.fn()} onRefresh={vi.fn()} />);
  expect(screen.getByRole("switch", {name: "只看待到货"})).toBeVisible();
  expect(screen.queryByRole("button", {name: "导出流转记录"})).toBeNull();
  fireEvent.click(screen.getByRole("radio", {name: "流转记录"}));
  expect(screen.queryByRole("switch", {name: "只看待到货"})).toBeNull();
  expect(screen.getByRole("button", {name: "导出流转记录"})).toBeVisible();
  expect(screen.getByText("只看借出未还")).toBeVisible();
});

it("归还关联指定借出，轮询不会覆盖草稿，失败重试复用流水编号", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  vi.mocked(post).mockRejectedValueOnce(new Error("网络暂时不可用")).mockResolvedValueOnce({ accepted: true });
  const { rerender } = render(<SiteItems snapshot={base} projectId="p1" setOnly={vi.fn()} onRefresh={refresh} />);
  fireEvent.click(screen.getAllByRole("button", { name: /流转记录/ })[1]);
  fireEvent.click(await screen.findByRole("button", { name: "登记归还" }));
  fireEvent.change(screen.getByRole("spinbutton", { name: "流转数量" }), { target: { value: "2" } });
  fireEvent.change(screen.getByRole("textbox", { name: "流转备注" }), { target: { value: "先归还一半" } });
  rerender(<SiteItems snapshot={{ ...base, rev: 2, items: [{ ...base.items[0], stock_quantity: 7 }] }} projectId="p1" setOnly={vi.fn()} onRefresh={refresh} />);
  expect(screen.getByRole("spinbutton", { name: "流转数量" })).toHaveValue("2");
  expect(screen.getByRole("textbox", { name: "流转备注" })).toHaveValue("先归还一半");
  fireEvent.click(screen.getByRole("button", { name: /保存流转记录/ }));
  await screen.findByText("网络暂时不可用");
  expect(screen.getByRole("textbox", { name: "流转备注" })).toHaveValue("先归还一半");
  // Antd ignores clicks while its internal loading state is clearing.
  await waitFor(() => {
    const save = screen.getByRole("button", { name: /保存流转记录/ });
    expect(save).toBeEnabled();
    expect(save).not.toHaveClass("ant-btn-loading");
  });
  fireEvent.click(screen.getByRole("button", { name: /保存流转记录/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  const first = vi.mocked(post).mock.calls[0];
  const retry = vi.mocked(post).mock.calls[1];
  expect(first[0]).toBe("/projects/p1/items/i1/movements");
  expect(first[1]).toMatchObject({ movement_type: "return", loan_id: "loan1", quantity: 2, note: "先归还一半", from_location: "A区", to_location: "库房", handler: "张工" });
  expect(retry[1].id).toBe(first[1].id);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
});

it("断网时保留流转填写内容，不发出库存写入", async () => {
  render(<SiteItems snapshot={base} projectId="p1" setOnly={vi.fn()} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getAllByRole("button", { name: /流转记录/ })[1]);
  fireEvent.click(await screen.findByRole("button", { name: "登记归还" }));
  fireEvent.change(screen.getByRole("textbox", { name: "流转备注" }), { target: { value: "归还到库房" } });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  fireEvent.click(screen.getByRole("button", { name: /保存流转记录/ }));
  await screen.findByText("没有网络，填写内容已保留，联网后可重试");
  expect(post).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "流转备注" })).toHaveValue("归还到库房");
});
