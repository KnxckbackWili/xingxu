import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditableCell, AddRow } from "./EditableGrid";
import { getIssuePartyOptions, manualPartyOption } from "./issueParties";
import { ApiError } from "../api/client";
import { Modal } from "antd";
beforeEach(() =>
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  }),
);
describe("格子编辑", () => {
  it("回车仅提交原值和新值", async () => {
    const save = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    render(<EditableCell value="旧名称" label="名称" onSave={save} />);
    await user.click(screen.getByRole("button", { name: "编辑名称" }));
    const input = screen.getByRole("textbox");
    await user.clear(input);
    await user.type(input, "新名称{Enter}");
    expect(save).toHaveBeenCalledWith("旧名称", "新名称");
    await waitFor(() =>
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument(),
    );
  });
  it("Esc 放弃编辑，不自动保存", async () => {
    const save = vi.fn();
    const user = userEvent.setup();
    render(<EditableCell value="原来" label="名称" onSave={save} />);
    await user.click(screen.getByRole("button", { name: /编辑/ }));
    await user.type(screen.getByRole("textbox"), "改动{Escape}");
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText("原来")).toBeInTheDocument();
  });
  it("正在编辑时保留草稿，不受快照重绘覆盖", async () => {
    const save = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    const { rerender } = render(
      <EditableCell value="原值" label="名称" onSave={save} />,
    );
    await user.click(screen.getByRole("button", { name: /编辑/ }));
    await user.clear(screen.getByRole("textbox"));
    await user.type(screen.getByRole("textbox"), "我的草稿");
    rerender(<EditableCell value="同事已保存" label="名称" onSave={save} />);
    expect(screen.getByRole("textbox")).toHaveValue("我的草稿");
    await user.keyboard("{Enter}");
    expect(save).toHaveBeenCalledWith("原值", "我的草稿");
  });
  it("断网保留内容，联网后可重试", async () => {
    const save = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    render(<EditableCell value="原值" label="名称" onSave={save} />);
    await user.click(screen.getByRole("button", { name: /编辑/ }));
    await user.type(screen.getByRole("textbox"), "草稿");
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    await user.keyboard("{Enter}");
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("原值草稿");
    expect(screen.getByText("没有网络，内容已保留")).toBeInTheDocument();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
    await user.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
  });
  it("保存失败保留草稿并显示重试", async () => {
    const save = vi.fn().mockRejectedValue(new Error("服务器繁忙"));
    const user = userEvent.setup();
    render(<EditableCell value="原值" label="名称" onSave={save} />);
    await user.click(screen.getByRole("button", { name: /编辑/ }));
    await user.type(screen.getByRole("textbox"), "改{Enter}");
    expect(screen.getByText("服务器繁忙")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("原值改");
  });
  it("409弹窗焦点导致失焦时不重复请求或弹窗，采用对方值立即展示", async () => {
    const openConfirm = Modal.confirm;
    const confirm = vi.spyOn(Modal, "confirm").mockImplementation(options => openConfirm({...options, transitionName: "", maskTransitionName: ""}));
    const save = vi
      .fn()
      .mockRejectedValue(
        new ApiError(409, { current: "对方的新值", changed_by: "小王" }),
      );
    const user = userEvent.setup();
    render(<EditableCell value="原值" label="名称" onSave={save} />);
    await user.click(screen.getByRole("button", { name: "编辑名称" }));
    const input = screen.getByRole("textbox");
    await user.clear(input);
    await user.type(input, "我的修改{Enter}");
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    // A real browser blurs the cell when the modal takes focus, after save's finally.
    await act(async () => {
      fireEvent.blur(input);
      fireEvent.blur(input);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "用对方的" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "编辑名称" })).toHaveTextContent(
      "对方的新值",
    );
    expect(save).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
  });
  it("同格冲突显示对方内容，用我的按最新原值重试", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError(409, { current: "同事的值", changed_by: "小王" }),
      )
      .mockResolvedValue({});
    const user = userEvent.setup();
    render(<EditableCell value="原值" label="名称" onSave={save} />);
    await user.click(screen.getByRole("button", { name: /编辑/ }));
    await user.clear(screen.getByRole("textbox"));
    await user.type(screen.getByRole("textbox"), "我的值{Enter}");
    await waitFor(() =>
      expect(screen.getByText("同事的值")).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "用我的" }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith("同事的值", "我的值"),
    );
  });
  const parties = getIssuePartyOptions([]);
  it("责任方点击即展开，Esc 放弃，键盘选中立即保存且失焦不重复提交", async () => {
    let finish!: () => void;
    const save = vi.fn().mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const user = userEvent.setup();
    render(<EditableCell value="" label="责任方" type="select" options={parties} saveOnSelect onSave={save} />);
    const button = () => screen.getByRole("button", {name: "编辑责任方"});
    await user.click(button());
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    const keys = (key: string, keyCode: number) => fireEvent.keyDown(screen.getByRole("combobox"), {key, keyCode, which: keyCode});
    keys("Escape", 27);
    expect(button()).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    await user.click(button());
    keys("ArrowDown", 40);
    const combo = screen.getByRole("combobox");
    const active = document.getElementById(combo.getAttribute("aria-activedescendant") || "")!;
    expect(active).toHaveTextContent("客户");
    keys("Enter", 13);
    expect(save).toHaveBeenCalledExactlyOnceWith("", "客户");
    fireEvent.blur(combo);
    await act(async () => { finish(); });
    expect(save).toHaveBeenCalledTimes(1);
  });
  it("即时选择失败可保留并重试，冲突重报仍保存本次选项", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("写入失败"))
      .mockRejectedValueOnce(new ApiError(409, {current: "我方", changed_by: "同事"}))
      .mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    render(<EditableCell value="" label="责任方" type="select" options={parties} saveOnSelect onSave={save} />);
    await user.click(screen.getByRole("button", {name: "编辑责任方"}));
    await user.click(screen.getByRole("option", {name: "客户"}));
    expect(save).toHaveBeenCalledExactlyOnceWith("", "客户");
    await user.click(await screen.findByRole("button", {name: "重试保存"}));
    expect(await screen.findByText("你填写的是：客户")).toBeInTheDocument();
    await user.click(screen.getByRole("button", {name: "用我的"}));
    await waitFor(() => expect(save.mock.calls).toEqual([["", "客户"], ["", "客户"], ["我方", "客户"]]));
  });
  it("现有自定义责任方可复用，手动添加会修剪并保留历史原值", async () => {
    const options = getIssuePartyOptions([{ responsible_party: "外包" }, { responsible_party: "外包" }]);
    const save = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<EditableCell value="我方" label="责任方" type="select" options={options} customOption={manualPartyOption} saveOnSelect onSave={save} />);
    await user.click(screen.getByRole("button", {name: "编辑责任方"}));
    expect(screen.getAllByRole("option", {name: "外包"})).toHaveLength(1);
    await user.click(screen.getByRole("option", {name: "手动添加"}));
    const input = screen.getByRole("textbox", {name: "责任方名称"});
    expect(input).toHaveFocus();
    fireEvent.change(input, {target: {value: "超".repeat(101)}});
    fireEvent.keyDown(input, {key: "Enter"});
    expect(screen.getByText("责任方名称不能超过 100 个字。")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(input, {target: {value: "  盘柜组  "}});
    await user.click(screen.getByRole("button", {name: "重试保存"}));
    expect(save).toHaveBeenCalledExactlyOnceWith("我方", "盘柜组");
  });
  it("数字格子提交数值", async () => {
    const save = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    render(<EditableCell value={2} label="数量" type="number" onSave={save} />);
    await user.click(screen.getByRole("button", { name: /编辑/ }));
    const input = screen.getByRole("spinbutton");
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(save).toHaveBeenCalledWith(2, 3));
  });
  it("空行输入回车新增，成功后清空", async () => {
    const add = vi.fn().mockResolvedValue({});
    const user = userEvent.setup();
    render(<AddRow placeholder="输入内容" onAdd={add} />);
    await user.type(screen.getByPlaceholderText("输入内容"), "新工作{Enter}");
    expect(add).toHaveBeenCalledWith("新工作", expect.any(String));
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
  });
  it("离开输入格自动保存，空值相同不重复写", async () => {
    const save = vi.fn().mockResolvedValue({});
    render(<EditableCell value="原值" label="名称" onSave={save} />);
    fireEvent.click(screen.getByRole("button", { name: /编辑/ }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "新值" },
    });
    await act(async () => fireEvent.blur(screen.getByRole("textbox")));
    expect(save).toHaveBeenCalledWith("原值", "新值");
  });
});
