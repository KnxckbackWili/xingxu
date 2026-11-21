import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { Templates, VehicleTypes } from "./Templates";
import { api, download, post } from "../api/client";

vi.mock("../api/client", async () => ({
  ...(await vi.importActual<typeof import("../api/client")>("../api/client")),
  api: vi.fn(),
  post: vi.fn(),
  download: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue([
    {
      id: "standard",
      name: "标准实施模板",
      note: "从现场准备到交付验收",
      rows: [
        { id: "category", kind: "chapter", name: "实施准备" },
        { id: "task", kind: "work", name: "资料准备", files: [{ name: "验收单" }, { name: "确认单" }], purchases: [{ name: "工具" }] },
        { id: "step", kind: "step", name: "车辆调试" },
        { id: "legacy-document", kind: "document", name: "旧版资料" },
        { id: "legacy-item", kind: "item", name: "旧版物品" },
      ],
    },
    { id: "training", name: "培训模板", note: "操作人员入门课程", rows: [] },
  ]);
  vi.mocked(post).mockResolvedValue({});
});

const renderLibrary = () => render(<MemoryRouter><Templates /></MemoryRouter>);

it("车型库可以组合筛选状态和型号备注，新增入口保持可用", async () => {
  vi.mocked(api).mockResolvedValue([
    {id: "a", name: "A-11", note: "窄巷", is_enabled: true},
    {id: "b", name: "B-19", note: "窄巷", is_enabled: false},
    {id: "c", name: "B-23", note: "牵引", is_enabled: false},
  ]);
  render(<VehicleTypes />);
  const table = within(await screen.findByRole("table"));
  fireEvent.change(screen.getByRole("combobox", {name: "筛选车型状态"}), {target:{value:"disabled"}});
  fireEvent.change(screen.getByRole("textbox", {name: "搜索型号或备注"}), {target:{value:" 窄巷 "}});
  expect(table.getByText("B-19")).toBeInTheDocument();
  expect(table.queryByText("A-11")).toBeNull();
  expect(table.queryByText("B-23")).toBeNull();
  fireEvent.change(screen.getByRole("textbox", {name: "搜索型号或备注"}), {target:{value:"无匹配"}});
  expect(screen.getByText("没有匹配的车型")).toBeVisible();
  expect(screen.getByPlaceholderText("输入型号名称，按回车添加")).toBeEnabled();
});

it("模板有明确编辑入口，保留分类、事务和新旧资料采购的统计", async () => {
  renderLibrary();
  const edit = await screen.findByRole("link", { name: "编辑标准实施模板" });
  expect(edit).toHaveAttribute("href", "/templates/standard");
  const counts = screen.getByLabelText("标准实施模板内容统计");
  const expected = { 分类: "1", 事务: "2", 提交资料: "3", 采购物品: "2" };
  Object.entries(expected).forEach(([label, count]) => {
    expect(within(counts).getByText(label).parentElement).toHaveTextContent(`${count}${label}`);
  });
  expect(screen.queryByRole("menuitem", { name: "删除模板" })).not.toBeInTheDocument();
});

it("按名称或说明筛选模板，并可清空无结果搜索", async () => {
  renderLibrary();
  await screen.findByRole("link", { name: "编辑标准实施模板" });
  const search = screen.getByRole("textbox", { name: "搜索模板名称或说明" });
  fireEvent.change(search, { target: { value: "  入门课程 " } });
  expect(screen.queryByRole("link", { name: "编辑标准实施模板" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "编辑培训模板" })).toBeInTheDocument();
  expect(screen.getByText("找到 1 份模板")).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "无匹配内容" } });
  expect(screen.getByText("没有匹配的模板")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
  expect(screen.getByRole("link", { name: "编辑标准实施模板" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "编辑培训模板" })).toBeInTheDocument();
});

it("更多菜单中的复制与导出始终作用于所选模板", async () => {
  renderLibrary();
  const menu = await screen.findByRole("button", { name: "培训模板更多操作" });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: /复制模板/ }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/templates/training/copy"));
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: /导出 Excel/ }));
  expect(download).toHaveBeenCalledWith("/templates/training/export.xlsx");
});
