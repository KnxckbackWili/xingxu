import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { TemplateItemEditor } from "./TemplateItemEditor";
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
describe("整件事项编辑", () => {
  it("基本字段、检查要点和资料放入同一次保存，原值仍是开始编辑时的快照", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事项名称" }), {
      target: { value: "单车调试复核" },
    });
    fireEvent.click(screen.getByRole("button", { name: "编辑检查要点 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "检查说明 1" }), {
      target: { value: "每车验证急停" },
    });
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
    fireEvent.change(screen.getByRole("textbox", { name: "事项名称" }), {
      target: { value: "  调试复核  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
        "调试复核",
      ),
    );
    expect(p.onSave).toHaveBeenLastCalledWith({
      name: { from: "单车调试", to: "调试复核" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "事项名称" }), {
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
    fireEvent.change(screen.getByRole("textbox", { name: "事项名称" }), {
      target: { value: "我的名称" },
    });
    rerender(
      <TemplateItemEditor
        {...p}
        row={{ ...item, name: "同事名称", note: "同事说明" }}
      />,
    );
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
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
    expect(
      screen.getByRole("button", { name: "编辑资料 1" }),
    ).toHaveTextContent("验收报告");
    expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "加资料" }));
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
    fireEvent.change(screen.getByRole("textbox", { name: "事项名称" }), {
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
  it("每车事项添加资料默认每车一份，完整保存所有要求", async () => {
    const p = props();
    render(<TemplateItemEditor {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "加资料" }));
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
  it("冲突保留整件事项草稿，用我的只更新冲突字段的原值再重试", async () => {
    const p = props();
    p.onSave.mockRejectedValueOnce(
      new ApiError(409, {
        field: "files",
        current: [{ ...file, name: "同事报告", note: "核对日期" }],
        changed_by: "小王",
      }),
    );
    render(<TemplateItemEditor {...p} />);
    fireEvent.change(screen.getByRole("textbox", { name: "事项说明" }), {
      target: { value: "我的说明" },
    });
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
    fireEvent.change(screen.getByRole("textbox", { name: "事项名称" }), {
      target: { value: "我的名称" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "事项说明" }), {
      target: { value: "保留我的说明" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "采用此项最新内容" }),
    );
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
      "共同约定名称",
    );
    expect(screen.getByRole("textbox", { name: "事项说明" })).toHaveValue(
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
