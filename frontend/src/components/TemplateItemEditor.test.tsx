import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../api/client";
import { TemplateItemEditor } from "./TemplateItemEditor";
vi.mock("../api/client", async (original) => ({
  ...await original<typeof import("../api/client")>(), api: vi.fn(),
}));
const check = {
  id: "check-1",
  name: "检查急停",
  description: "确认停车",
  required: true,
  safety: true,
};
const file = {
  id: "file-1",
  name: "调试报告",
  code: "D-01",
  template_no: "模板16",
  note: "签字后提交",
  required: true,
  scope: "vehicle",
};
const item = {
  id: "work-1",
  template_id: "template-1",
  name: "单车调试",
  note: "",
  kind: "work",
  parent_id: null,
  per_vehicle: true,
  optional: false,
  checks: [check],
  files: [file],
  number: "1.1",
};
const props = () => ({
  row: item,
  rows: [item],
  onSave: vi.fn().mockResolvedValue(undefined),
  onDirtyChange: vi.fn(),
  onAddChild: vi.fn(),
  onDelete: vi.fn(),
});
beforeEach(() =>
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  }),
);
describe("整件事务编辑", () => {
  it("四组配置始终可见，键盘切换配置时保留草稿和数量，放弃修改统一恢复", () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(screen.getByRole("tab", { name: "可查看资料 未配置" })).toBeVisible();
    const filesTab = screen.getByRole("tab", { name: "提交资料 1 项要求" });
    expect(filesTab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(filesTab, { key: "ArrowRight" });
    const purchaseTab = screen.getByRole("tab", { name: "采购物品 未配置" });
    expect(purchaseTab).toHaveFocus();
    expect(purchaseTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.getByRole("tabpanel", { name: "采购物品 未配置" })).toBeVisible();
    fireEvent.click(screen.getByRole("switch", { name: "需要采购物品" }));
    fireEvent.change(screen.getByRole("textbox", { name: "采购物品名称 1" }), {
      target: { value: "现场网线" },
    });
    expect(screen.getByRole("tab", { name: "采购物品 1 种物品" })).toBeVisible();
    fireEvent.keyDown(purchaseTab, { key: "Home" });
    expect(screen.queryByRole("textbox", { name: "采购物品名称 1" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^采购物品/ }));
    expect(screen.getByRole("textbox", { name: "采购物品名称 1" })).toHaveValue("现场网线");
    expect(p.onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.getByRole("tab", { name: "采购物品 未配置" })).toBeVisible();
    expect(screen.getByRole("switch", { name: "需要采购物品" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
  });
  it("基本信息直接修改所属分类和可选事务，仍在一次保存中提交原值", async () => {
    const p = props();
    const assigned = { ...item, parent_id: "group-1" };
    render(<TemplateItemEditor {...p} row={assigned} rows={[
      { id: "group-1", kind: "chapter", number: "1", name: "调试" },
      { id: "group-2", kind: "chapter", number: "2", name: "交付" },
      assigned,
    ]} />);
    expect(screen.getByText("其他操作").parentElement).not.toHaveAttribute("open");
    const category = screen.getByRole("combobox", { name: "所属分类" });
    expect(category).toBeVisible();
    fireEvent.mouseDown(category);
    fireEvent.click(await screen.findByText("2 交付"));
    fireEvent.click(screen.getByRole("checkbox", { name: "可选事务" }));
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(p.onSave).toHaveBeenCalledWith({
      parent_id: { from: "group-1", to: "group-2" },
      optional: { from: false, to: true },
    }));
    expect(p.onSave).toHaveBeenCalledTimes(1);
  });
  it("同一事务同时关联可查看文件、提交要求和多个采购物品，保存时各自归属清楚", async () => {
    vi.mocked(api).mockResolvedValue([{ id: "asset-1", filename: "安装指导.pdf" }]);
    const p = props();
    render(<TemplateItemEditor {...p} />);
    expect(screen.queryByRole("button", { name: "添加子事项" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /^可查看资料/ }));
    fireEvent.click(screen.getByRole("button", { name: /选择资料/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "安装指导.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: /使用所选资料/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "参考资料说明 1" }), { target: { value: "安装前先核对接线" } });
    fireEvent.click(screen.getByRole("tab", { name: /^采购物品/ }));
    fireEvent.click(screen.getByRole("switch", { name: "需要采购物品" }));
    fireEvent.change(screen.getByRole("textbox", { name: "采购物品名称 1" }), { target: { value: "膨胀螺栓" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "采购数量 1" }), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: /添加采购物品/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "采购物品名称 2" }), { target: { value: "电缆" } });
    fireEvent.change(screen.getByRole("textbox", { name: "采购单位 2" }), { target: { value: "米" } });
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料说明 1" }), { target: { value: "附安装照片" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(p.onSave).toHaveBeenCalledTimes(1));
    expect(p.onSave.mock.calls[0][0]).toMatchObject({
      reference_docs: { from: [], to: [{ asset_id: "asset-1", name: "安装指导.pdf", note: "安装前先核对接线" }] },
      files: { from: [file], to: [{ ...file, note: "附安装照片" }] },
      purchases: { from: [], to: [{ name: "膨胀螺栓", quantity: 20, unit: "件" }, { name: "电缆", quantity: 1, unit: "米" }] },
    });
  });
  it("事务可以取消提交要求，确认后保存空清单", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("switch", { name: "需要提交资料" }));
    expect(p.onSave).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "移除配置" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "需要提交资料" })).not.toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(p.onSave).toHaveBeenCalledWith({ files: { from: [file], to: [] } }));
  });
  it("基本字段、检查要点和资料放入同一次保存，原值仍是开始编辑时的快照", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事务名称" }), {
      target: { value: "单车调试复核" },
    });
    fireEvent.click(screen.getByRole("tab", { name: /^检查要点/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑检查要点 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "检查说明 1" }), {
      target: { value: "每车验证急停" },
    });
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料说明 1" }), {
      target: { value: "填写车辆序列号" },
    });
    expect(p.onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(p.onSave).toHaveBeenCalledWith({
        name: { from: "单车调试", to: "单车调试复核" },
        checks: {
          from: [check],
          to: [{ ...check, description: "每车验证急停" }],
        },
        files: { from: [file], to: [{ ...file, note: "填写车辆序列号" }] },
      }),
    );
    expect(p.onSave).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("已保存")).toBeInTheDocument();
    expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  it("保存规范化后的文字立即作为下一次编辑原值，无需等待轮询", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事务名称" }), {
      target: { value: "  调试复核  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "事务名称" })).toHaveValue(
        "调试复核",
      ),
    );
    expect(p.onSave).toHaveBeenLastCalledWith({
      name: { from: "单车调试", to: "调试复核" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "事务名称" }), {
      target: { value: "现场调试复核" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(p.onSave).toHaveBeenLastCalledWith({
        name: { from: "调试复核", to: "现场调试复核" },
      }),
    );
  });
  it("轮询更新保留草稿和原值，没有触及的字段不会误写", async () => {
    const p = props();
    const { rerender } = render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事务名称" }), {
      target: { value: "我的名称" },
    });
    rerender(
      <TemplateItemEditor
        {...p}
        row={{ ...item, name: "同事名称", note: "同事说明" }}
      />,
    );
    expect(screen.getByRole("textbox", { name: "事务名称" })).toHaveValue(
      "我的名称",
    );
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(p.onSave).toHaveBeenCalledWith({
        name: { from: "单车调试", to: "我的名称" },
      }),
    );
  });
  it("旧资料清单显示同名一份，新增第二份保留第一份并用原始空数组比较", async () => {
    const p = props();
    const legacy = {
      ...item,
      kind: "document",
      name: "验收报告",
      checks: [],
      files: [],
      per_vehicle: false,
    };
    render(<TemplateItemEditor {...p} row={legacy} rows={[legacy]} />);
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    expect(
      screen.getByRole("button", { name: "编辑资料 1" }),
    ).toHaveTextContent("验收报告");
    expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("button", { name: "添加提交要求" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料名称 2" }), {
      target: { value: "客户签字单" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(p.onSave).toHaveBeenCalledTimes(1));
    expect(p.onSave.mock.calls[0][0].files).toEqual({
      from: [],
      to: [
        expect.objectContaining({
          name: "验收报告",
          scope: "project",
          required: true,
        }),
        expect.objectContaining({
          name: "客户签字单",
          scope: "project",
          required: true,
        }),
      ],
    });
  });
  it("仅重命名旧资料清单也保留当前显示的同名首份文件", async () => {
    const p = props();
    const legacy = {
      ...item,
      kind: "document",
      name: "验收报告",
      checks: [],
      files: [],
      per_vehicle: false,
    };
    render(<TemplateItemEditor {...p} row={legacy} rows={[legacy]} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事务名称" }), {
      target: { value: "验收资料包" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(p.onSave).toHaveBeenCalledWith({
        name: { from: "验收报告", to: "验收资料包" },
        files: {
          from: [],
          to: [expect.objectContaining({ name: "验收报告", scope: "project" })],
        },
      }),
    );
  });
  it("每车事务添加资料默认每车一份，完整保存所有要求", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("button", { name: "添加提交要求" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料名称 2" }), {
      target: { value: "标定报告" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "资料编号 2" }), {
      target: { value: "D-02" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(p.onSave).toHaveBeenCalledWith({
        files: {
          from: [file],
          to: [
            file,
            expect.objectContaining({
              name: "标定报告",
              scope: "vehicle",
              code: "D-02",
              template_no: "",
              required: true,
            }),
          ],
        },
      }),
    );
  });
  it("冲突保留整件事务草稿，用我的只更新冲突字段的原值再重试", async () => {
    const p = props();
    p.onSave.mockRejectedValueOnce(
      new ApiError(409, {
        field: "files",
        current: [{ ...file, name: "同事报告", note: "核对日期" }],
        changed_by: "小王",
      }),
    );
    render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "办理说明" }), {
      target: { value: "我的说明" },
    });
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料名称 1" }), {
      target: { value: "我的报告" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByText("同事报告")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "资料名称 1" })).toHaveValue(
      "我的报告",
    );
    fireEvent.click(screen.getByRole("button", { name: "保留我的修改" }));
    await waitFor(() => expect(p.onSave).toHaveBeenCalledTimes(2));
    expect(p.onSave).toHaveBeenLastCalledWith({
      note: { from: "", to: "我的说明" },
      files: {
        from: [{ ...file, name: "同事报告", note: "核对日期" }],
        to: [{ ...file, name: "我的报告" }],
      },
    });
  });
  it("采用冲突字段最新内容时，其他未保存字段继续保留", async () => {
    const p = props();
    p.onSave.mockRejectedValueOnce(
      new ApiError(409, { field: "name", current: "共同约定名称" }),
    );
    render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事务名称" }), {
      target: { value: "我的名称" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "办理说明" }), {
      target: { value: "保留我的说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "采用此项最新内容" }),
    );
    expect(screen.getByRole("textbox", { name: "事务名称" })).toHaveValue(
      "共同约定名称",
    );
    expect(screen.getByRole("textbox", { name: "办理说明" })).toHaveValue(
      "保留我的说明",
    );
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(p.onSave).toHaveBeenLastCalledWith({
        note: { from: "", to: "保留我的说明" },
      }),
    );
  });
  it("空资料名和删除清单最后一份资料都不会提交", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} row={{ ...item, kind: "document" }} />);
    fireEvent.click(screen.getByRole("tab", { name: /^提交资料/ }));
    fireEvent.click(screen.getByRole("button", { name: "编辑资料 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "资料名称 1" }), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(screen.getByText("请填写每份资料的名称。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "删除资料 1" }));
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(screen.getByText(/资料清单至少保留一份/)).toBeInTheDocument();
    expect(p.onSave).not.toHaveBeenCalled();
  });
});
