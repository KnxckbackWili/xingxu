import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, post } from "../api/client";
import ItemLedgerTools from "./ItemLedgerTools";

vi.mock("../api/client", async () => ({ ...(await vi.importActual<any>("../api/client")), api: vi.fn(), post: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const bolts = { id: "1", name: "螺栓", spec: "M6", updated_at: "v1" };
const motor = { id: "2", name: "电机", updated_at: "v2" };
const gloves = { id: "3", name: "手套", updated_at: "v3" };
const props = {
  projectId: "p", items: [bolts, motor, gloves], visibleItems: [bolts, motor, gloves],
  movements: [{ id: "m", item_id: "2" }], only: false, setOnly: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined),
};

it("批量删除只提交当前筛选的可删行，同一次确认提交一批，失败保留选择", async () => {
  vi.mocked(post).mockRejectedValueOnce(new Error("网络连接中断")).mockResolvedValueOnce({ affected: 1 });
  render(<ItemLedgerTools {...props} only visibleItems={[motor, gloves]} />);
  fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByText("螺栓")).toBeNull();
  expect(dialog.getByRole("checkbox", { name: /电机/ })).toBeDisabled();
  expect(dialog.getByRole("button", { name: "确认删除 0 项" })).toBeDisabled();
  fireEvent.click(dialog.getByRole("checkbox", { name: /全选当前可删物品/ }));
  fireEvent.click(dialog.getByRole("button", { name: /确认删除 1 项/ }));
  expect(await dialog.findByText("网络连接中断")).toBeInTheDocument();
  expect(dialog.getByRole("checkbox", { name: "手套" })).toBeChecked();
  await waitFor(() => expect(dialog.getByRole("button", { name: /确认删除 1 项/ })).not.toHaveClass("ant-btn-loading"));
  fireEvent.click(dialog.getByRole("button", { name: /确认删除 1 项/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  for (const call of vi.mocked(post).mock.calls)
    expect(call).toEqual(["/projects/p/items/batch-delete", { items: [{ id: "3", updated_at: "v3" }] }]);
});

it("搜索变化时清除隐藏选项，轮询发现所选项变化必须重新核对", () => {
  const { rerender } = render(<ItemLedgerTools {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("checkbox", { name: /全选当前可删物品/ }));
  fireEvent.change(dialog.getByRole("textbox", { name: "查找待删除物品" }), { target: { value: "M6" } });
  expect(dialog.getByRole("checkbox", { name: /螺栓/ })).not.toBeChecked();
  expect(dialog.queryByRole("checkbox", { name: "手套" })).toBeNull();
  fireEvent.click(dialog.getByRole("checkbox", { name: /螺栓/ }));
  rerender(<ItemLedgerTools {...props} visibleItems={[{ ...bolts, updated_at: "later" }, motor, gloves]} />);
  expect(dialog.getByText(/所选物品已有变化/)).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: /确认删除/ })).toBeDisabled();
  expect(post).not.toHaveBeenCalled();
});

it("确认 Excel 导入后快捷移除只使用新行的原始版本，保留更新行与导入后已编辑的行", async () => {
  vi.mocked(api).mockResolvedValueOnce({ creates: 2, updates: 1, errors: [], rev: 1 })
    .mockResolvedValueOnce({ creates: 2, updates: 1, created_items: [{ id: "1", updated_at: "v1" }, { id: "3", updated_at: "v3" }] });
  vi.mocked(post).mockResolvedValueOnce({ affected: 1 });
  const items = [bolts, motor, { ...gloves, updated_at: "later" }];
  const { container } = render(<ItemLedgerTools {...props} items={items}
    movements={[...props.movements, { id: "auto", item_id: "1", movement_type: "arrival_receipt" }]} />);
  fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["demo"], "到货.xlsx")] } });
  fireEvent.click(await screen.findByRole("button", { name: "预览导入" }));
  const confirm = await screen.findByRole("button", { name: /确认导入/ });
  await waitFor(() => expect(confirm).not.toHaveClass("ant-btn-loading"));
  fireEvent.click(confirm);
  fireEvent.click(await screen.findByRole("button", { name: "移除本次新增" }));
  const dialog = within((await screen.findByText("移除本次导入新增的物品")).closest<HTMLElement>('[role="dialog"]')!);
  expect(dialog.getByText(/仅列出本次新建的物品/)).toBeInTheDocument();
  expect(dialog.queryByText("电机")).toBeNull();
  expect(dialog.getByRole("checkbox", { name: /手套/ })).toBeDisabled();
  expect(dialog.getByText("导入后已修改")).toBeInTheDocument();
  expect(dialog.getByRole("checkbox", { name: /螺栓/ })).toBeChecked();
  fireEvent.click(dialog.getByRole("button", { name: /确认删除 1 项/ }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/items/batch-delete", { items: [{ id: "1", updated_at: "v1" }] }));
});

it("超过每批上限时可选前 5000 项，也可取消个别或全部选择", () => {
  const many = Array.from({ length: 5001 }, (_, i) => ({ id: String(i), name: `物品 ${i}`, updated_at: "v" }));
  render(<ItemLedgerTools {...props} items={many} visibleItems={many} movements={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
  const dialog = within(screen.getByRole("dialog"));
  const capped = dialog.getByRole("checkbox", { name: /选择前 5000 项/ });
  fireEvent.click(capped);
  expect(dialog.getByRole("button", { name: "确认删除 5000 项" })).toBeEnabled();
  fireEvent.click(dialog.getByRole("checkbox", { name: "物品 0" }));
  expect(dialog.getByRole("button", { name: "确认删除 4999 项" })).toBeEnabled();
  fireEvent.click(capped);
  fireEvent.click(capped);
  expect(dialog.getByRole("button", { name: "确认删除 0 项" })).toBeDisabled();
});

it("旧已到物品按需勾选补入库，排除未到、有库存、借出或已有流转的物品", async () => {
  const legacy = { ...bolts, arrived: true, quantity: 4.5, unit: "米", stock_quantity: 0, borrowed_quantity: 0 };
  const items = [
    legacy, { ...legacy, ...gloves }, { ...legacy, ...motor },
    { ...legacy, id: "4", arrived: false }, { ...legacy, id: "5", quantity: 0 },
    { ...legacy, id: "6", stock_quantity: 1 }, { ...legacy, id: "7", borrowed_quantity: 2 },
    { ...legacy, id: "8", name: "已用完" },
  ];
  const movements = [...props.movements, { id: "a", item_id: "8", movement_type: "arrival_receipt" }];
  vi.mocked(post).mockResolvedValueOnce({ affected: 1, rev: 2 });
  const { rerender } = render(<ItemLedgerTools {...props} only items={items} visibleItems={[items[3]]} movements={movements} />);
  fireEvent.click(screen.getByRole("button", { name: /已到物品补入库（2 项）/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getAllByText("4.5 米")).toHaveLength(2);
  expect(dialog.getByRole("checkbox", { name: "补登入库 螺栓" })).toBeChecked();
  expect(dialog.queryByRole("checkbox", { name: "补登入库 电机" })).toBeNull();
  fireEvent.click(dialog.getByRole("checkbox", { name: "补登入库 手套" }));
  fireEvent.click(dialog.getByRole("button", { name: "确认入库 1 项" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/items/batch-arrival-receipt", { items: [{ id: "1", updated_at: "v1" }] }));
  rerender(<ItemLedgerTools {...props} items={[items[2],items[7]]} visibleItems={[]} movements={movements} />);
  expect(screen.queryByRole("button", { name: /已到物品补入库/ })).toBeNull();
});
