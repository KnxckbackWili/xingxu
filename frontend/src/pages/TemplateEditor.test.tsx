import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal, message } from "antd";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, patch, post, put, remove } from "../api/client";
import { TemplateEditor } from "./TemplateEditor";
vi.mock("../api/client", async () => ({
  ...(await vi.importActual<any>("../api/client")),
  api: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
}));
const nativeConfirm = Modal.confirm;
const template = { id: "template-1", name: "项目标准模板", note: "测试说明" };
const rows = [
  {
    id: "group",
    kind: "chapter",
    name: "实施准备",
    number: "1",
    note: "现场准备",
    parent_id: null,
    sort_order: 0,
  },
  {
    id: "work",
    template_id: "template-1",
    kind: "work",
    name: "勘察现场",
    number: "1.1",
    parent_id: "group",
    sort_order: 0,
    per_vehicle: false,
    optional: false,
    note: "核对现场尺寸",
    checks: [],
    files: [],
    reference_docs: [],
    purchases: [],
  },
  {
    id: "step",
    template_id: "template-1",
    kind: "work",
    name: "单车调试",
    number: "1.2",
    parent_id: "group",
    sort_order: 1,
    per_vehicle: true,
    optional: false,
    note: "",
    checks: [
      {
        id: "check1",
        name: "激光精度",
        description: "",
        required: true,
        safety: false,
      },
    ],
    files: [],
    reference_docs: [],
    purchases: [],
  },
  {
    id: "other-group",
    kind: "chapter",
    name: "交付",
    number: "2",
    note: "",
    parent_id: null,
    sort_order: 1,
  },
  {
    id: "other",
    template_id: "template-1",
    kind: "work",
    name: "交付验收",
    number: "2.1",
    parent_id: "other-group",
    sort_order: 0,
    per_vehicle: false,
    optional: false,
    note: "",
    checks: [],
    files: [],
    reference_docs: [],
    purchases: [],
  },
];
beforeEach(() => {
  vi.spyOn(Modal, "confirm").mockImplementation((options) =>
    nativeConfirm({ ...options, transitionName: "", maskTransitionName: "" }),
  );
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  });
  vi.mocked(api).mockResolvedValue({ template, rows });
  for (const method of [patch, post, put, remove])
    vi.mocked(method).mockResolvedValue({});
});
afterEach(async () => {
  await act(async () => {
    Modal.destroyAll();
    message.destroy();
  });
  await waitFor(() =>
    expect(document.querySelector(".ant-modal-confirm")).toBeNull(),
  );
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
function mountEditor(search = "") {
  const router = createMemoryRouter(
    [
      { path: "/templates/:id", element: <TemplateEditor /> },
      { path: "/templates", element: <div>模板列表</div> },
    ],
    {
      initialEntries: ["/templates", `/templates/template-1${search}`],
      initialIndex: 1,
    },
  );
  return { ...render(<RouterProvider router={router} />), router };
}
const transaction = (name: string) =>
  screen.getByRole("button", { name: `选择事务 ${name}` });
const category = (name: string) =>
  screen.getByRole("button", { name: `选择分类 ${name}` });

describe("分类与事务模板工作台", () => {
  it("事务导航展示配置摘要和每车、可选标识，选中后仍进入同一事务", async () => {
    vi.mocked(api).mockResolvedValue({ template, rows: rows.map((row) => row.id === "step" ? {
      ...row, optional: true,
      reference_docs: [{ id: "ref-1", name: "操作指导", asset_id: "asset-1" }],
      files: [{ id: "file-1", name: "调试报告", required: true, scope: "vehicle" }],
      purchases: [{ id: "purchase-1", name: "网线", quantity: 1, unit: "米" }],
    } : row) });
    mountEditor();
    const choice = await screen.findByRole("button", { name: "选择事务 1.2 单车调试" });
    expect(choice).toHaveTextContent("参考 1 · 提交 1 · 采购 1 · 检查 1");
    expect(choice).toHaveTextContent("每车");
    expect(choice).toHaveTextContent("可选");
    fireEvent.click(choice);
    expect(await screen.findByRole("textbox", { name: "事务名称" })).toHaveValue("单车调试");
    expect(choice).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("tab", { name: "可查看资料 1 份资料" })).toHaveAttribute("aria-selected", "true");
  });
  it("只呈现分类与事务，默认选中第一件事务配置", async () => {
    mountEditor();
    expect(
      await screen.findByRole("textbox", { name: "事务名称" }),
    ).toHaveValue("勘察现场");
    expect(transaction("1.1 勘察现场")).toHaveAttribute("aria-current", "true");
    expect(category("1 实施准备")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /添加子事项|新增其他内容|提升一级/,
      }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "新增分类" })).toHaveLength(1);
  });
  it("旧链接指向不存在的内容时回到有效事务", async () => {
    mountEditor("?item=removed-old-row");
    expect(
      await screen.findByRole("textbox", { name: "事务名称" }),
    ).toHaveValue("勘察现场");
  });
  it("空模板先新建分类，创建后显示下一步新增事务", async () => {
    const user = userEvent.setup();
    vi.mocked(api).mockResolvedValue({ template, rows: [] });
    vi.mocked(post).mockImplementation(async (_path, payload: any) => {
      vi.mocked(api).mockResolvedValue({
        template,
        rows: [{ ...payload, number: "1", note: "", sort_order: 0 }],
      });
      return payload;
    });
    mountEditor();
    await user.click(await screen.findByRole("button", { name: "新增分类" }));
    const dialog = screen.getByRole("dialog", { name: "新增分类" });
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("radio")).not.toBeInTheDocument();
    await user.type(
      within(dialog).getByRole("textbox", { name: "新增名称" }),
      "现场调试",
    );
    await user.click(within(dialog).getByRole("button", { name: "添 加" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows",
        expect.objectContaining({
          kind: "chapter",
          parent_id: null,
          name: "现场调试",
        }),
      ),
    );
    expect(
      await screen.findByRole("textbox", { name: "分类名称" }),
    ).toHaveValue("现场调试");
    expect(
      screen.getByText("分类已建好，接下来添加第一个事务。"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "分类中的事务" })).getByRole(
        "button",
        { name: /新增事务$/ },
      ),
    ).toBeInTheDocument();
  });
  it("分类内直接新增事务，不出现类型或上级层级选择器", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "在实施准备中新增事务" }),
    );
    const dialog = screen.getByRole("dialog", { name: "新增事务" });
    expect(within(dialog).queryByRole("combobox")).not.toBeInTheDocument();
    await user.type(
      within(dialog).getByRole("textbox", { name: "新增名称" }),
      "参数核对",
    );
    await user.click(
      within(dialog).getByRole("radio", { name: "每台车各做一次" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "添 加" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows",
        expect.objectContaining({
          kind: "work",
          name: "参数核对",
          parent_id: "group",
          per_vehicle: true,
        }),
      ),
    );
  });
  it("分类名称和说明一次保存，并列出该分类内事务", async () => {
    const user = userEvent.setup();
    mountEditor();
    await screen.findByRole("textbox", { name: "事务名称" });
    await user.click(category("1 实施准备"));
    fireEvent.change(screen.getByRole("textbox", { name: "分类名称" }), {
      target: { value: "入场准备" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "分类说明" }), {
      target: { value: "施工前核对" },
    });
    const list = screen.getByRole("region", { name: "分类中的事务" });
    expect(within(list).getByText("勘察现场")).toBeInTheDocument();
    expect(within(list).queryByText("交付验收")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存分类" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/templates/template-1/rows/group", {
        name: { from: "实施准备", to: "入场准备" },
        note: { from: "现场准备", to: "施工前核对" },
      }),
    );
  });
  it("分类编辑冲突保留草稿，按最新原值重试", async () => {
    const user = userEvent.setup();
    mountEditor("?item=group");
    fireEvent.change(await screen.findByRole("textbox", { name: "分类名称" }), {
      target: { value: "我的分类" },
    });
    vi.mocked(patch)
      .mockRejectedValueOnce(
        new ApiError(409, { field: "name", current: "同事分类" }),
      )
      .mockResolvedValue({});
    await user.click(screen.getByRole("button", { name: "保存分类" }));
    await user.click(
      await screen.findByRole("button", { name: "保留我的修改" }),
    );
    await waitFor(() =>
      expect(patch).toHaveBeenLastCalledWith(
        "/templates/template-1/rows/group",
        { name: { from: "同事分类", to: "我的分类" } },
      ),
    );
  });
  it("分类折叠不丢失当前事务配置，搜索内容可展开定位分类", async () => {
    const user = userEvent.setup();
    mountEditor();
    await screen.findByRole("textbox", { name: "事务名称" });
    await user.click(screen.getByRole("button", { name: "收起分类 实施准备" }));
    expect(
      screen.queryByRole("button", { name: "选择事务 1.2 单车调试" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "事务名称" })).toHaveValue(
      "勘察现场",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "查找模板内容" }), {
      target: { value: "激光精度" },
    });
    expect(category("1 实施准备")).toBeInTheDocument();
    expect(transaction("1.2 单车调试")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "选择分类 2 交付" }),
    ).not.toBeInTheDocument();
  });
  it("事务只能在当前分类中上下移动", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "单车调试操作" }),
    );
    expect(screen.queryByText("提升一级")).not.toBeInTheDocument();
    expect(screen.queryByText("新增子事项")).not.toBeInTheDocument();
    await user.click(await screen.findByText("上移"));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/templates/template-1/rows/order", {
        ids: ["group", "step", "work", "other-group", "other"],
      }),
    );
  });
  it("分类移动保留分类中的事务", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(await screen.findByRole("button", { name: "交付操作" }));
    await user.click(await screen.findByText("上移"));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/templates/template-1/rows/order", {
        ids: ["other-group", "work", "step", "group", "other"],
      }),
    );
  });
  it("分类草稿切换前受保护，取消后仍可编辑", async () => {
    const user = userEvent.setup();
    mountEditor("?item=group");
    fireEvent.change(await screen.findByRole("textbox", { name: "分类名称" }), {
      target: { value: "未保存分类" },
    });
    await user.click(transaction("1.2 单车调试"));
    await user.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("textbox", { name: "分类名称" })).toHaveValue(
      "未保存分类",
    );
    expect(patch).not.toHaveBeenCalled();
  });
  it("事务草稿放弃后可以切换分类", async () => {
    const user = userEvent.setup();
    mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事务名称" }), {
      target: { value: "事务草稿" },
    });
    await user.click(category("2 交付"));
    await user.click(await screen.findByRole("button", { name: "放弃并继续" }));
    expect(
      await screen.findByRole("textbox", { name: "分类名称" }),
    ).toHaveValue("交付");
    expect(patch).not.toHaveBeenCalled();
  });
  it("浏览器后退保护事务草稿，确认放弃才离开", async () => {
    const user = userEvent.setup();
    const { router } = mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事务名称" }), {
      target: { value: "后退前的草稿" },
    });
    await act(async () => {
      await router.navigate(-1);
    });
    await user.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("textbox", { name: "事务名称" })).toHaveValue(
      "后退前的草稿",
    );
    await act(async () => {
      await router.navigate(-1);
    });
    await user.click(await screen.findByRole("button", { name: "放弃并继续" }));
    expect(await screen.findByText("模板列表")).toBeInTheDocument();
  });
  it("浏览器关闭提醒未保存分类修改", async () => {
    mountEditor("?item=group");
    fireEvent.change(await screen.findByRole("textbox", { name: "分类名称" }), {
      target: { value: "草稿" },
    });
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  it("删除分类说明包含事务的影响并支持撤销", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "实施准备操作" }),
    );
    await user.click(await screen.findByText("删除"));
    expect(
      await screen.findByText(/分类中的 2 个事务也会一起删除/),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "删 除" }),
    );
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith("/templates/template-1/rows/group"),
    );
    await user.click(await screen.findByRole("button", { name: "撤销" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows/group/restore",
      ),
    );
  });
});
