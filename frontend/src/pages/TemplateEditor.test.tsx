import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal } from "antd";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, patch, post, put, remove } from "../api/client";
import { TemplateArrayEditor, TemplateEditor } from "./TemplateEditor";

vi.mock("../api/client", async () => ({
  ...(await vi.importActual<any>("../api/client")),
  api: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
}));
const nativeConfirm = Modal.confirm;
beforeEach(() => {
  vi.spyOn(Modal, "confirm").mockImplementation((options) =>
    nativeConfirm({ ...options, transitionName: "", maskTransitionName: "" }),
  );
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  });
  vi.mocked(patch).mockResolvedValue({});
  vi.mocked(post).mockResolvedValue({});
  vi.mocked(put).mockResolvedValue({});
  vi.mocked(remove).mockResolvedValue({});
});
afterEach(async () => {
  await act(async () => Modal.destroyAll());
  await waitFor(() =>
    expect(document.querySelector(".ant-modal-confirm")).toBeNull(),
  );
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
const check = {
  id: "check-1",
  name: "检查急停",
  description: "按下按钮确认停车",
  required: true,
  safety: true,
};
const file = {
  id: "file-1",
  name: "调试记录",
  code: "D-01",
  template_no: "模板 16",
  required: true,
  scope: "project" as const,
  note: "签字后提交",
};

describe("模板检查要点与资料编辑", () => {
  it("轮询收到新内容时保留草稿，保存仍比较开始编辑时的完整原值", async () => {
    const save = vi.fn().mockResolvedValue(undefined),
      dirty = vi.fn();
    const { rerender } = render(
      <TemplateArrayEditor
        kind="checks"
        value={[check]}
        onSave={save}
        onDirtyChange={dirty}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "检查要点 1" }), {
      target: { value: "我的急停检查" },
    });
    rerender(
      <TemplateArrayEditor
        kind="checks"
        value={[{ ...check, name: "同事的检查" }]}
        onSave={save}
        onDirtyChange={dirty}
      />,
    );
    expect(screen.getByRole("textbox", { name: "检查要点 1" })).toHaveValue(
      "我的急停检查",
    );
    fireEvent.click(screen.getByRole("button", { name: "保存检查要点" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        [check],
        [{ ...check, name: "我的急停检查" }],
      ),
    );
    expect(dirty).toHaveBeenCalledWith(false);
  });
  it("资料冲突展示对方完整要求，用我的按最新原值重试", async () => {
    const theirs = {
      ...file,
      name: "对方资料",
      scope: "vehicle" as const,
      note: "每车签名",
    };
    const save = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError(409, {
          current: [theirs],
          changed_by: { display_name: "小王" },
        }),
      )
      .mockResolvedValue(undefined);
    render(
      <TemplateArrayEditor
        kind="files"
        value={[file]}
        onSave={save}
        onDirtyChange={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "资料名称 1" }), {
      target: { value: "我的资料" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存关联资料" }));
    expect(await screen.findByText("小王刚修改了关联资料")).toBeInTheDocument();
    expect(screen.getByText("对方资料")).toBeInTheDocument();
    expect(screen.getByText(/每台车一份.*每车签名/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "用我的" }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        [theirs],
        [{ ...file, name: "我的资料" }],
      ),
    );
  });
  it("采用对方内容立即更新输入，并且不会重复提交旧草稿", async () => {
    const theirs = { ...check, name: "同事要求", description: "已修订" };
    const save = vi
      .fn()
      .mockRejectedValue(new ApiError(409, { current: [theirs] }));
    render(
      <TemplateArrayEditor
        kind="checks"
        value={[check]}
        onSave={save}
        onDirtyChange={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "检查要点 1" }), {
      target: { value: "我的要求" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存检查要点" }));
    fireEvent.click(await screen.findByRole("button", { name: "用对方的" }));
    expect(screen.getByRole("textbox", { name: "检查要点 1" })).toHaveValue(
      "同事要求",
    );
    expect(screen.getByRole("textbox", { name: "检查说明 1" })).toHaveValue(
      "已修订",
    );
    expect(
      screen.queryByRole("button", { name: "保存检查要点" }),
    ).not.toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(1);
  });
  it("断网保留资料草稿，联网后重试，并保留空白模板编号等字段", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(
      <TemplateArrayEditor
        kind="files"
        value={[file]}
        onSave={save}
        onDirtyChange={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "资料说明 1" }), {
      target: { value: "包含车辆序列号" },
    });
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "保存关联资料" }));
    expect(screen.getByText(/没有网络，内容已保留/)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "保存关联资料" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        [file],
        [{ ...file, note: "包含车辆序列号" }],
      ),
    );
  });
});

const template = { id: "template-1", name: "项目标准模板", note: "测试说明" };
const rows = [
  {
    id: "chapter-1",
    kind: "chapter",
    name: "实施准备",
    number: "1",
    stage: "准备",
    parent_id: null,
    sort_order: 0,
  },
  {
    id: "work-1",
    kind: "work",
    name: "勘察现场",
    number: "1.1",
    stage: "",
    parent_id: "chapter-1",
    sort_order: 0,
    checks: [check],
    files: [file],
  },
  {
    id: "step-1",
    kind: "work",
    name: "单车调试",
    number: "1.2",
    parent_id: "chapter-1",
    sort_order: 1,
    per_vehicle: true,
    checks: [],
    files: [],
  },
  {
    id: "doc-1",
    kind: "document",
    name: "现场确认单",
    number: "1.3",
    parent_id: "chapter-1",
    sort_order: 2,
    files: [],
  },
  {
    id: "chapter-2",
    kind: "chapter",
    name: "验收交付",
    number: "2",
    parent_id: null,
    sort_order: 1,
  },
];
function mountEditor() {
  return render(
    <MemoryRouter initialEntries={["/templates/template-1"]}>
      <Routes>
        <Route path="/templates/:id" element={<TemplateEditor />} />
      </Routes>
    </MemoryRouter>,
  );
}
describe("统一事项模板", () => {
  beforeEach(() => vi.mocked(api).mockResolvedValue({ template, rows }));
  it("旧分组仍显示工作、车辆环节和资料，名称可直接编辑", async () => {
    mountEditor();
    const chapter = await screen.findByRole("region", {
      name: "事项 1 实施准备",
    });
    expect(
      within(chapter).getByRole("article", { name: "1.1 工作 勘察现场" }),
    ).toBeInTheDocument();
    expect(
      within(chapter).getByRole("article", { name: "1.2 车辆环节 单车调试" }),
    ).toBeInTheDocument();
    expect(
      within(chapter).getByRole("article", { name: "1.3 资料 现场确认单" }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(chapter).getByRole("button", { name: "编辑事项 1 名称" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "事项 1 名称" }), {
      target: { value: "入场准备" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "事项 1 名称" }), {
      key: "Enter",
    });
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/templates/template-1/rows/chapter-1",
        { name: { from: "实施准备", to: "入场准备" } },
      ),
    );
  });
  it("在旧分组内添加车辆环节，保留上级和每车工作标记", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "给实施准备添加子事项" }),
    );
    await user.click(await screen.findByText("加车辆环节"));
    await user.type(
      screen.getByRole("textbox", { name: "新增名称" }),
      "地图验证",
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "添 加" }),
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows",
        expect.objectContaining({
          kind: "work",
          parent_id: "chapter-1",
          per_vehicle: true,
          name: "地图验证",
        }),
      ),
    );
  });
  it("同级上移不会丢失其他事项", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "现场确认单操作" }),
    );
    await user.click(await screen.findByText("上移"));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/templates/template-1/rows/order", {
        ids: ["chapter-1", "work-1", "doc-1", "step-1", "chapter-2"],
      }),
    );
  });
  it("详情中的未保存草稿在关闭确认取消后仍可继续编辑", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "编辑勘察现场详情" }),
    );
    const input = screen.getByRole("textbox", { name: "检查要点 1" });
    await user.clear(input);
    await user.type(input, "尚未保存的检查要点");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(
      await screen.findByText(
        "检查要点或关联资料的修改还没保存。关闭后将放弃这份草稿。",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(input).toHaveValue("尚未保存的检查要点");
    await user.click(screen.getByRole("button", { name: "保存检查要点" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/templates/template-1/rows/work-1", {
        checks: {
          from: [check],
          to: [{ ...check, name: "尚未保存的检查要点" }],
        },
      }),
    );
  });
  it("删除有子事项的分组时说明级联影响，确认后才发出删除", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "实施准备操作" }),
    );
    await user.click(await screen.findByText("删除"));
    expect(
      await screen.findByText(/下面的 3 个子事项也会一起删除/),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "取 消" }),
    );
  });
});

const mixedRows = [
  {
    ...rows[1],
    id: "parent-work",
    name: "部署系统",
    parent_id: null,
    number: "1",
    sort_order: 0,
  },
  {
    ...rows[2],
    id: "child-step",
    name: "单车验证",
    parent_id: "parent-work",
    number: "1.1",
    sort_order: 0,
  },
  {
    ...rows[3],
    id: "child-doc",
    name: "验证资料",
    parent_id: "child-step",
    number: "1.1.1",
    sort_order: 0,
  },
  {
    id: "child-item",
    kind: "item",
    name: "验证工具",
    parent_id: "child-doc",
    number: "1.1.1.1",
    sort_order: 0,
    quantity: 1,
    unit: "套",
  },
  {
    id: "other-item",
    kind: "item",
    name: "备用物品",
    parent_id: null,
    number: "2",
    sort_order: 1,
  },
];
describe("任何事项都能继续拆分", () => {
  beforeEach(() =>
    vi.mocked(api).mockResolvedValue({ template, rows: mixedRows }),
  );
  it("无需章节即可显示工作、车辆环节、资料、物品的多级树，并折叠整棵子树", async () => {
    const user = userEvent.setup();
    mountEditor();
    expect(
      await screen.findByRole("article", { name: "1 工作 部署系统" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "1.1 车辆环节 单车验证" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "1.1.1 资料 验证资料" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "1.1.1.1 物品 验证工具" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "收起子事项 部署系统" }),
    );
    expect(
      screen.queryByRole("article", { name: "1.1.1.1 物品 验证工具" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("article", { name: "2 物品 备用物品" }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "展开子事项 部署系统" }),
    );
    expect(
      screen.getByRole("article", { name: "1.1.1.1 物品 验证工具" }),
    ).toBeInTheDocument();
  });
  it.each(mixedRows.slice(0, 4))("$name 可以直接添加子事项", async (parent) => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: `给${parent.name}添加子事项` }),
    );
    await user.click(await screen.findByText("加工作"));
    await user.type(
      screen.getByRole("textbox", { name: "新增名称" }),
      "复核要求",
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "新增子事项" })).getByRole(
        "button",
        { name: "添 加" },
      ),
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows",
        expect.objectContaining({
          kind: "work",
          parent_id: parent.id,
          name: "复核要求",
        }),
      ),
    );
  });
  it("新增顶层事项默认是工作，无须先创建分组", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(await screen.findByRole("button", { name: /新增事项/ }));
    await user.type(
      screen.getByRole("textbox", { name: "新增名称" }),
      "现场复核",
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "新增事项" })).getByRole(
        "button",
        { name: "添 加" },
      ),
    );
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows",
        expect.objectContaining({
          kind: "work",
          parent_id: null,
          name: "现场复核",
        }),
      ),
    );
  });
  it("上级事项可选择物品，不能选择自身或任何后代", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "编辑部署系统详情" }),
    );
    await user.click(screen.getByRole("button", { name: "编辑上级事项" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("combobox", {
        name: "上级事项",
      }),
    );
    const dropdown = await waitFor(() => {
      const element = document.querySelector(".ant-select-dropdown");
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    expect(dropdown).not.toHaveTextContent("部署系统");
    expect(dropdown).not.toHaveTextContent("单车验证");
    expect(dropdown).not.toHaveTextContent("验证资料");
    expect(dropdown).not.toHaveTextContent("验证工具");
    await user.click(within(dropdown).getByText("2 备用物品"));
    await user.tab();
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/templates/template-1/rows/parent-work",
        { parent_id: { from: null, to: "other-item" } },
      ),
    );
  });
  it("提升一级以原上级的上级作为新父项", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "验证资料操作" }),
    );
    await user.click(await screen.findByText("提升一级"));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/templates/template-1/rows/child-doc",
        { parent_id: { from: "child-step", to: "parent-work" } },
      ),
    );
  });
  it("搜索深层子事项时仍能看到完整上级路径", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.type(
      await screen.findByRole("textbox", { name: "查找模板内容" }),
      "验证工具",
    );
    for (const name of [
      "1 工作 部署系统",
      "1.1 车辆环节 单车验证",
      "1.1.1 资料 验证资料",
      "1.1.1.1 物品 验证工具",
    ])
      expect(screen.getByRole("article", { name })).toBeInTheDocument();
    expect(
      screen.queryByRole("article", { name: "2 物品 备用物品" }),
    ).not.toBeInTheDocument();
  });
  it("删除普通工作父项同样告知所有后代的影响", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "部署系统操作" }),
    );
    await user.click(await screen.findByText("删除"));
    expect(
      await screen.findByText(/下面的 3 个子事项也会一起删除/),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "取 消" }),
    );
  });
});
