import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SiteItems from "./SiteItems";
import { ApiError, patch, post } from "../api/client";
import type { Snapshot } from "../api/types";

vi.mock("../api/client", async () => ({
  ...(await vi.importActual<any>("../api/client")),
  post: vi.fn(),
  patch: vi.fn(),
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

it("勾选到齐显示服务端本次入库数，手动盘点与借出继续独立", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const props = { projectId: "p1", setOnly: vi.fn(), onRefresh: refresh };
  const { rerender } = render(<SiteItems {...props} snapshot={{ ...base, items: [{ ...base.items[0], arrived: false }] }} />);
  vi.mocked(patch).mockResolvedValueOnce({ arrival_received_quantity: 2, stock_quantity: 6, unit: "件" });
  fireEvent.click(screen.getAllByRole("button", {name: "工具箱 已到"})[0]);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/projects/p1/items/i1", { arrived: { from: false, to: true } }));
  expect(post).not.toHaveBeenCalled();
  expect(await screen.findByText("工具箱已到齐，本次入库 2 件")).toBeVisible();
  rerender(<SiteItems {...props} snapshot={base} />);
  expect(screen.getAllByText("借出未还 4 件")[0]).toBeVisible();
  fireEvent.click(screen.getAllByRole("button", { name: "编辑工具箱现场库存" })[0]);
  const input = screen.getByRole("spinbutton", { name: "工具箱现场库存" });
  fireEvent.change(input, { target: { value: "2.5" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p1/items/i1/movements", {
    id: expect.any(String), movement_type: "adjust", expected_stock_quantity: 6,
    quantity_after: 2.5, note: "在物品台账直接修改现场库存",
  }));
  rerender(<SiteItems {...props} snapshot={{ ...base, items: [{ ...base.items[0], stock_quantity: 2.5 }] }} />);
  expect(screen.getAllByRole("button", { name: "编辑工具箱现场库存" })[0]).toHaveTextContent("2.5 件");
});

it("现场库存清空或越界会保留输入，明确填写零后允许重试同一条流水", async () => {
  vi.mocked(post).mockRejectedValueOnce(new Error("保存超时")).mockResolvedValueOnce({});
  render(<SiteItems snapshot={base} projectId="p1" setOnly={vi.fn()} onRefresh={vi.fn()} />);
  fireEvent.click(screen.getAllByRole("button", { name: "编辑工具箱现场库存" })[0]);
  const input = screen.getByRole("spinbutton", { name: "工具箱现场库存" });
  for (const invalid of ["", "-1", "1000000001"]) {
    fireEvent.change(input, { target: { value: invalid } });
    fireEvent.blur(input);
    expect(screen.getByText(/请输入 0 到/)).toBeVisible();
    expect(post).not.toHaveBeenCalled();
  }
  fireEvent.change(input, { target: { value: "0" } });
  fireEvent.blur(input);
  expect(await screen.findByText("保存超时")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重试保存" }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  const [first, retry] = vi.mocked(post).mock.calls;
  expect(first[1]).toMatchObject({ expected_stock_quantity: 6, quantity_after: 0 });
  expect(retry).toEqual(first);
});

it("库存编辑期间轮询保留原值，用户确认冲突后以最新库存重新盘点", async () => {
  vi.mocked(post).mockRejectedValueOnce(new ApiError(409, {field: "stock_quantity", current: 5, changed_by: "李工"})).mockResolvedValueOnce({});
  const props = { projectId: "p1", setOnly: vi.fn(), onRefresh: vi.fn() };
  const { rerender } = render(<SiteItems {...props} snapshot={base} />);
  fireEvent.click(screen.getAllByRole("button", { name: "编辑工具箱现场库存" })[0]);
  const input = screen.getByRole("spinbutton", { name: "工具箱现场库存" });
  fireEvent.change(input, { target: { value: "3" } });
  rerender(<SiteItems {...props} snapshot={{ ...base, items: [{ ...base.items[0], stock_quantity: 5 }] }} />);
  expect(input).toHaveValue(3);
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(await screen.findByRole("button", { name: "用我的" }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  const [first, retry] = vi.mocked(post).mock.calls;
  expect(first[1]).toMatchObject({ expected_stock_quantity: 6, quantity_after: 3 });
  expect(retry[1]).toMatchObject({ expected_stock_quantity: 5, quantity_after: 3 });
  expect(retry[1].id).not.toBe(first[1].id);
});
