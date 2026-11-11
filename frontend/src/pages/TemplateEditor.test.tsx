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
import { api, patch, post, put, remove } from "../api/client";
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
    parent_id: null,
    sort_order: 0,
  },
  {
    id: "work",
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
  },
  {
    id: "step",
    kind: "work",
    name: "单车调试",
    number: "1.2",
    parent_id: "group",
    sort_order: 1,
    per_vehicle: true,
    optional: false,
    note: "",
    checks: [],
    files: [],
  },
  {
    id: "doc",
    kind: "document",
    name: "调试资料",
    number: "1.2.1",
    parent_id: "step",
    sort_order: 0,
    optional: false,
    note: "",
    files: [],
  },
  {
    id: "item",
    kind: "item",
    name: "标定工具",
    number: "1.2.1.1",
    parent_id: "doc",
    sort_order: 0,
    quantity: 1,
    unit: "套",
    note: "",
    files: [],
  },
  {
    id: "other",
    kind: "work",
    name: "交付验收",
    number: "2",
    parent_id: null,
    sort_order: 1,
    per_vehicle: false,
    optional: false,
    note: "",
    checks: [],
    files: [],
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
const select = (name: string) =>
  screen.getByRole("button", { name: `选择事项 ${name}` });

describe("模板大纲与内容工作台", () => {
  it("默认选中第一件工作，主页面直接编辑，无需打开抽屉", async () => {
    mountEditor();
    expect(
      await screen.findByRole("textbox", { name: "事项名称" }),
    ).toHaveValue("勘察现场");
    expect(select("1.1 勘察现场")).toHaveAttribute("aria-current", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /编辑.*详情/ }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "新增事项" })).toHaveLength(1);
  });
  it("点击名称直接切换事项，不进入重命名", async () => {
    const user = userEvent.setup();
    mountEditor();
    await screen.findByRole("textbox", { name: "事项名称" });
    await user.click(select("1.2 单车调试"));
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
      "单车调试",
    );
  });
  it("链接可直接定位深层事项", async () => {
    mountEditor("?item=doc");
    expect(
      await screen.findByRole("textbox", { name: "事项名称" }),
    ).toHaveValue("调试资料");
  });
  it("折叠整棵子树时保留当前编辑内容", async () => {
    const user = userEvent.setup();
    mountEditor();
    await screen.findByRole("textbox", { name: "事项名称" });
    await user.click(
      screen.getByRole("button", { name: "收起子事项 单车调试" }),
    );
    expect(
      screen.queryByRole("button", { name: "选择事项 1.2.1.1 标定工具" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
      "勘察现场",
    );
    await user.click(
      screen.getByRole("button", { name: "展开子事项 单车调试" }),
    );
    expect(select("1.2.1.1 标定工具")).toBeInTheDocument();
  });
  it("搜索深层内容仍显示完整上级路径", async () => {
    mountEditor();
    fireEvent.change(
      await screen.findByRole("textbox", { name: "查找模板内容" }),
      { target: { value: "标定工具" } },
    );
    for (const name of [
      "1 实施准备",
      "1.2 单车调试",
      "1.2.1 调试资料",
      "1.2.1.1 标定工具",
    ])
      expect(select(name)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "选择事项 2 交付验收" }),
    ).not.toBeInTheDocument();
  });
  it("新建直接填名称和执行方式，不要求先选类型", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(await screen.findByRole("button", { name: "新增事项" }));
    const dialog = screen.getByRole("dialog", { name: "新增事项" });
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
          parent_id: null,
          per_vehicle: true,
        }),
      ),
    );
  });
  it.each(rows.slice(1, 5))(
    "$name 可直接拆子事项并继承每车范围",
    async (parent) => {
      const user = userEvent.setup();
      mountEditor();
      await user.click(
        await screen.findByRole("button", {
          name: `给${parent.name}添加子事项`,
        }),
      );
      const dialog = screen.getByRole("dialog", { name: "新增子事项" });
      await user.type(
        within(dialog).getByRole("textbox", { name: "新增名称" }),
        "复核要求",
      );
      await user.click(within(dialog).getByRole("button", { name: "添 加" }));
      await waitFor(() =>
        expect(post).toHaveBeenCalledWith(
          "/templates/template-1/rows",
          expect.objectContaining({
            kind: "work",
            name: "复核要求",
            parent_id: parent.id,
            per_vehicle: Boolean(parent.per_vehicle),
          }),
        ),
      );
    },
  );
  it("次要入口添加资料清单，与事项内单份资料区分", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "新增其他内容" }),
    );
    await user.click(await screen.findByText("新增资料清单"));
    const dialog = screen.getByRole("dialog", { name: "新增资料清单" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "新增名称" }),
      "交付清单",
    );
    await user.click(within(dialog).getByRole("button", { name: "添 加" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows",
        expect.objectContaining({ kind: "document", name: "交付清单" }),
      ),
    );
  });
  it("切换时可取消离开，草稿随后一次保存并比较原值", async () => {
    const user = userEvent.setup();
    mountEditor();
    const input = await screen.findByRole("textbox", { name: "事项名称" });
    fireEvent.change(input, { target: { value: "现场尺寸复核" } });
    await user.click(select("1.2 单车调试"));
    expect(
      await screen.findByRole("dialog", { name: "这件事项还有未保存的修改" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(input).toHaveValue("现场尺寸复核");
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/templates/template-1/rows/work", {
        name: { from: "勘察现场", to: "现场尺寸复核" },
      }),
    );
  });
  it("放弃后可切换，未修改服务端", async () => {
    const user = userEvent.setup();
    mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事项名称" }), {
      target: { value: "草稿" },
    });
    await user.click(select("1.2 单车调试"));
    await user.click(await screen.findByRole("button", { name: "放弃并继续" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
        "单车调试",
      ),
    );
    expect(patch).not.toHaveBeenCalled();
  });
  it("通过导航离开前保护草稿", async () => {
    const user = userEvent.setup();
    mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事项名称" }), {
      target: { value: "草稿" },
    });
    await user.click(screen.getByRole("link", { name: /模板$/ }));
    await user.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(screen.queryByText("模板列表")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
      "草稿",
    );
  });
  it("编辑中跳到本页资料区域不触发离开确认或清空草稿", async () => {
    const user = userEvent.setup();
    mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事项名称" }), {
      target: { value: "还在编辑的名称" },
    });
    await user.click(screen.getByRole("link", { name: /要交的资料/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
      "还在编辑的名称",
    );
  });
  it("浏览器后退同样保护草稿，取消后留在编辑器", async () => {
    const user = userEvent.setup();
    const { router } = mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事项名称" }), {
      target: { value: "后退前的草稿" },
    });
    await act(async () => {
      await router.navigate(-1);
    });
    await user.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("textbox", { name: "事项名称" })).toHaveValue(
      "后退前的草稿",
    );
    expect(screen.queryByText("模板列表")).not.toBeInTheDocument();
    await act(async () => {
      await router.navigate(-1);
    });
    await user.click(await screen.findByRole("button", { name: "放弃并继续" }));
    expect(await screen.findByText("模板列表")).toBeInTheDocument();
  });
  it("浏览器关闭事件提醒未保存修改", async () => {
    mountEditor();
    fireEvent.change(await screen.findByRole("textbox", { name: "事项名称" }), {
      target: { value: "草稿" },
    });
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  it("同级上移保留其他父项及后代", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "单车调试操作" }),
    );
    await user.click(await screen.findByText("上移"));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/templates/template-1/rows/order", {
        ids: ["group", "step", "work", "doc", "item", "other"],
      }),
    );
  });
  it("提升一级携带原上级作并发比较", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "调试资料操作" }),
    );
    await user.click(await screen.findByText("提升一级"));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/templates/template-1/rows/doc", {
        parent_id: { from: "step", to: "group" },
      }),
    );
  });
  it("删除父项说明后代影响，删除后可撤销", async () => {
    const user = userEvent.setup();
    mountEditor();
    await user.click(
      await screen.findByRole("button", { name: "单车调试操作" }),
    );
    await user.click(await screen.findByText("删除"));
    expect(
      await screen.findByText(/下面的 2 个子事项也会一起删除/),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "删 除" }),
    );
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith("/templates/template-1/rows/step"),
    );
    await user.click(await screen.findByRole("button", { name: "撤销" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/templates/template-1/rows/step/restore",
      ),
    );
  });
});
