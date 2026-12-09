import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { ConfigProvider } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Home from "./Home";
import ProjectPage from "./Project";
import History from "./History";
import Settings from "./Settings";
import { Templates, VehicleTypes } from "./Templates";
import { ApiError, api, patch, post, put } from "../api/client";
import { useSnapshot } from "../sync/useSnapshot";
vi.mock("../api/client", async () => {
  const original = await vi.importActual<any>("../api/client");
  return {
    ...original,
    api: vi.fn(),
    patch: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    remove: vi.fn(),
  };
});
vi.mock("../sync/useSnapshot", () => ({ useSnapshot: vi.fn() }));
const refresh = vi.fn().mockResolvedValue(undefined);
const user = {
  id: "u",
  username: "admin",
  display_name: "管理员",
  role: "admin" as const,
};
const snapshot = {
  project: {
    id: "p",
    name: "测试项目",
    customer: "测试客户",
    contract_no: "HT-1",
    is_closed: false,
  },
  rev: 1,
  steps: [{ id: "s", name: "到货" }],
  vehicles: [{ id: "v", vehicle_no: "AGV-01", model: "叉车" }],
  marks: [],
  vehicle_records: [],
  work: [{ id: "w", stage: "准备", name: "现场确认", done: false, note: "" }],
  issues: [
    {
      id: "i",
      description: "现场问题",
      is_closed: false,
      created_by_name: "员工",
    },
  ],
  documents: [{ id: "d", name: "验收单" }],
  items: [{ id: "m", name: "工具", arrived: false, quantity: 1 }],
  files: [],
  users: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue([]);
  vi.mocked(patch).mockResolvedValue({});
  vi.mocked(post).mockResolvedValue({});
  vi.mocked(useSnapshot).mockReturnValue({
    data: snapshot,
    refresh,
    loading: false,
    error: "",
    setData: vi.fn(),
  } as any);
});
const project = (tab: string) => {
  const router = createMemoryRouter([
    { path: "/projects/:id/:tab?", element: <ProjectPage user={user} /> },
  ], { initialEntries: [`/projects/p/${tab}`] });
  return { router, ...render(<RouterProvider router={router} />) };
};
describe("主要页面", () => {
  it("旧工作入口进入项目事务，修改分类一次原子提交原值", async () => {
    const { router } = project("work?pending=1");
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/p/plan"));
    const search = new URLSearchParams(router.state.location.search);
    expect(search.get("scope")).toBe("project");
    expect(search.get("pending")).toBe("1");
    const transaction = screen.getByRole("article", { name: "事务 现场确认" });
    expect(screen.queryByRole("article", { name: "事务 到货" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(within(transaction).getByRole("button", { name: "查看详情 现场确认" }));
    const details = await screen.findByRole("dialog", { name: "现场确认" });
    fireEvent.click(within(details).getByRole("button", { name: "修改分类" }));
    // Antd shares test-only title IDs between the open drawer and modal.
    const categoryInput = await screen.findByRole("combobox", { name: "事务所属分类" });
    fireEvent.change(categoryInput, { target: { value: "实施准备" } });
    fireEvent.click(screen.getByRole("button", { name: "保存分类" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/projects/p/work/w", {
      chapter: { from: "", to: "实施准备" },
      stage: { from: "准备", to: "实施准备" },
    }));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(true));
  });

  it("首页缺口数字链接直接带筛选，展开车辆具体缺口", () => {
    vi.mocked(useSnapshot).mockReturnValue({
      data: {
        rev: 1,
        projects: [
          {
            ...snapshot.project,
            gaps: { vehicles: 1, work: 0, issues: 0, documents: 1, items: 0 },
            totals: { vehicles: 1 },
            details: {
              vehicles: [{ id: "v", label: "AGV-01", missing: ["到货"] }],
              work: [],
              issues: [],
              documents: [{ id: "d", label: "验收单" }],
              items: [],
            },
          },
        ],
      },
      refresh,
      loading: false,
      error: "",
    } as any);
    render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>,
    );
    expect(
      screen
        .getAllByRole("link")
        .some(
          (a) => a.getAttribute("href") === "/projects/p/vehicles?pending=1",
        ),
    ).toBe(true);
    expect(screen.getByRole("link", { name: /测试项目，资料，1/ })).toHaveAttribute("href", "/projects/p/documents?pending=1");
    const projectLinks = screen.getAllByRole("link", { name: "打开测试项目" });
    expect(projectLinks[0]).toHaveAttribute("href", "/projects/p/plan");
    expect(projectLinks[0]).toHaveTextContent("测试项目");
    // The contract number is plain text beside the link so it can be selected and copied.
    const identity = screen.getAllByText("测试客户 · HT-1")[0];
    expect(identity.closest("a")).toBeNull();
    const detailsButton = screen.getAllByRole("button", { name: "查看测试项目待办明细" })[0];
    expect(detailsButton).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(detailsButton);
    expect(detailsButton).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("AGV-01 · 到货")).toBeInTheDocument();
    fireEvent.click(detailsButton);
    expect(screen.queryByText("AGV-01 · 到货")).not.toBeInTheDocument();
  });
  it("按合同号搜索时直接展示匹配的已结束项目", () => {
    vi.mocked(useSnapshot).mockReturnValue({
      data: { projects: [
        { ...snapshot.project, is_closed: true, status_label: "验收", note: "验收单已经交付。", personnel: ["江鑫"], latest_visit: {id: "historic", sequence: 1, status: "departed", required_pending: 0} },
        { ...snapshot.project, id: "other", name: "另一项目", contract_no: "HT-2", is_closed: true },
      ] },
      loading: false, error: "", refresh, setData: vi.fn(),
    } as any);
    render(<MemoryRouter><Home /></MemoryRouter>);
    expect(screen.queryByRole("link", { name: /测试项目/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索项目、客户或合同号" }), { target: { value: "ht-1" } });
    expect(screen.getByRole("link", { name: /测试项目/ })).toHaveAttribute("href", "/projects/p/plan");
    expect(screen.getByText("验收单已经交付。")).toBeVisible();
    expect(screen.getByRole("button", {name: "测试项目的项目状态，验收"})).toHaveAttribute("data-tone", "green");
    const closedCard = screen.getByRole("article", {name: "测试项目"});
    expect(closedCard).toHaveTextContent("江鑫");
    expect(within(closedCard).getAllByRole("button", {name: /^测试项目的项目/}).map(button => button.getAttribute("aria-label"))).toEqual([
      "测试项目的项目状态，验收", "测试项目的项目人员，江鑫", "测试项目的项目金额，未填写",
    ]);
    expect(screen.queryByText(/首次进场/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /另一项目/ })).not.toBeInTheDocument();
  });
  it("状态和关键字共同筛选进行中与已结束项目，项目行保留各自金额", () => {
    const projects = [
      {...snapshot.project, id: "one", name: "一号", status_label: "验收", amount_fen: 10},
      {...snapshot.project, id: "two", name: "二号", status_label: "验收", amount_fen: 20, is_closed: true},
      {...snapshot.project, id: "three", name: "三号", status_label: "验收", amount_fen: null},
      {...snapshot.project, id: "four", name: "四号", status_label: "验收盖章", amount_fen: 900},
      {...snapshot.project, id: "five", name: "五号", status_label: "待验收", amount_fen: 500},
      {...snapshot.project, id: "six", name: "六号"},
    ];
    vi.mocked(useSnapshot).mockReturnValue({data: {projects}, refresh} as any);
    render(<MemoryRouter><Home /></MemoryRouter>);
    expect(screen.queryByText("验收金额合计")).not.toBeInTheDocument();
    expect(screen.getByRole("article", {name: "一号"})).toHaveTextContent("¥0.10");
    const filter = screen.getByRole("combobox", {name: "按项目状态筛选"});
    const select = (label: string) => fireEvent.change(filter, {target: {value: (within(filter).getByRole("option", {name: label}) as HTMLOptionElement).value}});
    const rows = () => screen.queryAllByRole("article").map(row => row.getAttribute("aria-label"));
    select("验收");
    expect(rows()).toEqual(["一号", "三号", "二号"]);
    fireEvent.change(screen.getByRole("textbox", {name: "搜索项目、客户或合同号"}), {target: {value: "二号"}});
    expect(rows()).toEqual(["二号"]);
    select("验收盖章");
    expect(screen.getByText("没有匹配的项目")).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name: "清除筛选"}));
    select("验收盖章");
    expect(rows()).toEqual(["四号"]);
    expect(screen.getByRole("button", {name: "四号的项目状态，验收盖章"})).toHaveAttribute("data-tone", "emerald");
    select("待验收");
    expect(rows()).toEqual(["五号"]);
    select("未设置状态");
    expect(rows()).toEqual(["六号"]);
  });

  it("总览同时显示项目人员、办理进度和最新项目备注", () => {
    const note = "现场正在调整货架。".repeat(12) + "\n下次进场由甲方通知。";
    const p = {
      ...snapshot.project, note, status_label: "暂停", personnel: ["谭京鸿", "孙晓杰"],
      latest_visit: {id: "visit2", sequence: 2, status: "preparing_departure", required_pending: 3},
      gaps: { vehicles: 1, work: 2, issues: 0, documents: 0, items: 0 }, totals: {vehicles: 2, vehicle_steps: 3, work: 8},
    };
    vi.mocked(useSnapshot).mockReturnValue({data: {projects: [p]}, refresh} as any);
    render(<MemoryRouter><Home /></MemoryRouter>);
    const row = within(screen.getByRole("article", {name: p.name}));
    expect(row.getByRole("button", {name: "测试项目的项目状态，暂停"})).toHaveAttribute("data-tone", "red");
    expect(row.getAllByRole("button", {name: /^测试项目的项目/}).map(button => button.getAttribute("aria-label"))).toEqual([
      "测试项目的项目状态，暂停", "测试项目的项目人员，谭京鸿、孙晓杰", "测试项目的项目金额，未填写",
    ]);
    expect(row.queryByText(/第 2 次进场/)).not.toBeInTheDocument();
    expect(row.getByText(/撤场必做待确认/)).toHaveTextContent("撤场必做待确认 3 项");
    expect(row.getByText(/项目事务已办/)).toHaveTextContent("项目事务已办 6 / 8 项");
    expect(row.getByText(/车辆环节办齐/)).toHaveTextContent("车辆环节办齐 1 / 2 台");
    expect(row.queryByText(/下次进场由甲方通知/)).not.toBeInTheDocument();
    fireEvent.click(row.getByRole("button", {name: "展开备注"}));
    expect(row.getByText(/下次进场由甲方通知/)).toBeVisible();
  });

  it("按人员统计全部进行中的项目，可与搜索和状态组合筛选", () => {
    const records = [
      {...snapshot.project, id: "a", name: "甲项目", status_label: "调试", personnel: ["陆晨", "江鑫"]},
      {...snapshot.project, id: "b", name: "乙项目", status_label: "验收", personnel: ["陆晨", "周工"]},
      {...snapshot.project, id: "c", name: "丙项目", status_label: "调试", personnel: ["江鑫"]},
      {...snapshot.project, id: "d", name: "历史项目", is_closed: true, personnel: ["陆晨", "周工"]},
      {...snapshot.project, id: "e", name: "新项目", status_label: "未进场", personnel: []},
    ];
    const setProjects = (projects: typeof records) =>
      vi.mocked(useSnapshot).mockReturnValue({data: {projects}, refresh} as any);
    setProjects(records);
    const view = render(<MemoryRouter><Home /></MemoryRouter>);
    expect(screen.queryByRole("region", {name: "人员负责项目"})).not.toBeInTheDocument();
    const filter = screen.getByRole("combobox", {name: "按项目人员筛选"});
    const selectPerson = (label: string) => {
      const option = within(filter).getByRole("option", {name: label}) as HTMLOptionElement;
      fireEvent.change(filter, {target: {value: option.value}});
    };
    const rows = () => screen.queryAllByRole("article").map(row => row.getAttribute("aria-label"));
    expect(filter).toHaveDisplayValue("全部人员");
    expect(within(filter).getByRole("option", {name: "周工 · 1 个"})).toBeInTheDocument();
    const badges = screen.getByRole("button", {name: "甲项目的项目人员，陆晨、江鑫"}).querySelectorAll<HTMLElement>(".person-badge");
    expect(badges).toHaveLength(2);
    expect(badges[0].style.getPropertyValue("--agv-person-hue")).not.toBe(badges[1].style.getPropertyValue("--agv-person-hue"));
    selectPerson("陆晨 · 2 个");
    expect(rows()).toEqual(["甲项目", "乙项目"]);
    fireEvent.change(screen.getByRole("combobox", {name: "按项目状态筛选"}), {target: {value: "s:验收"}});
    expect(rows()).toEqual(["乙项目"]);
    fireEvent.change(screen.getByRole("textbox", {name: "搜索项目、客户或合同号"}), {target: {value: "丙"}});
    expect(rows()).toEqual([]);
    expect(filter).toHaveDisplayValue("陆晨 · 2 个");
    fireEvent.click(screen.getByRole("button", {name: "清除筛选"}));
    expect(rows()).toEqual(["甲项目", "乙项目", "丙项目", "新项目"]);
    selectPerson("未分配人员 · 1 个");
    expect(rows()).toEqual(["新项目"]);
    setProjects(records.map(p => p.id === "b" ? {...p, is_closed: true} : p));
    view.rerender(<MemoryRouter><Home /></MemoryRouter>);
    selectPerson("陆晨 · 1 个");
    expect(rows()).toEqual(["甲项目"]);
  });

  it("总览中签证紧随项目人员，未登记时也可从同一位置添加", async () => {
    const overseas = {...snapshot.project, name: "海外调试", visa_records: [
      {person: "周工", destination: "越南", status: "办理中", valid_until: null},
    ]};
    vi.mocked(useSnapshot).mockReturnValue({data: {projects: [overseas, {...snapshot.project, id: "d", name: "国内调试"}]}, refresh} as any);
    render(<MemoryRouter><Home /></MemoryRouter>);
    const domestic = within(screen.getByRole("article", {name: "国内调试"}));
    const addVisa = domestic.getByRole("button", {name: "国内调试的签证情况，登记签证"});
    expect(domestic.getByRole("button", {name: /的项目人员/}).nextElementSibling).toBe(addVisa);
    const summary = within(screen.getByRole("article", {name: "海外调试"})).getByRole("button", {name: /签证情况/});
    expect(within(screen.getByRole("article", {name: "海外调试"})).getByRole("button", {name: /的项目人员/}).nextElementSibling).toBe(summary);
    expect(summary).toHaveTextContent("周工 办理中");
    expect(summary).not.toHaveTextContent("越南");
    fireEvent.click(summary);
    fireEvent.click(await screen.findByRole("button", {name: /编辑周工前往越南/}));
    expect(screen.getByLabelText("目的地")).toHaveValue("越南");
  });

  it("项目更多菜单可为首次出国直接登记签证", async () => {
    project("plan");
    fireEvent.click(screen.getByRole("button", {name: "项目更多操作"}));
    fireEvent.click(await screen.findByRole("menuitem", {name: "签证情况"}));
    const form = within(await screen.findByRole("dialog", {name: /登记签证/}));
    expect(form.getByLabelText("出行人员")).toHaveValue("");
    expect(form.getByRole("button", {name: "保存签证"})).toBeDisabled();
  });

  it("尚未登记进场且没有车辆环节时，只显示实际台数", () => {
    vi.mocked(useSnapshot).mockReturnValue({data:{projects:[{
      ...snapshot.project, totals: {vehicles: 4, vehicle_steps: 0}, gaps: {}, latest_visit: null,
    }]}, refresh} as any);
    render(<MemoryRouter><Home /></MemoryRouter>);
    const row = screen.getByRole("article", {name: snapshot.project.name});
    expect(row).not.toHaveTextContent("未登记进场");
    expect(row).toHaveTextContent("项目人员");
    expect(row).toHaveTextContent("车辆 4 台");
    expect(row).not.toHaveTextContent("车辆环节办齐");
    expect(row).not.toHaveTextContent("项目备注");
  });
  it("在总览中添加项目备注，轮询更新后直接显示多行原文", async () => {
    const p = {...snapshot.project, rev: 1, note: "", totals: {}, gaps: {}};
    const note = "待客户确认电梯接口\n二次进场前通知仓管";
    const setData = vi.fn();
    vi.mocked(useSnapshot).mockReturnValue({data: {projects: [p]}, setData, refresh} as any);
    vi.mocked(patch).mockResolvedValueOnce({...p, note, rev: 2});
    const view = render(<MemoryRouter><Home /></MemoryRouter>);
    const row = within(screen.getByRole("article", {name: p.name}));
    fireEvent.click(row.getByRole("button", {name: "编辑项目备注"}));
    const input = row.getByRole("textbox", {name: "项目备注"});
    fireEvent.change(input, {target: {value: note}});
    fireEvent.blur(input);
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/projects/p", {note: {from: "", to: note}}));
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(true));
    const updated = setData.mock.calls[0][0]({projects: [p]});
    expect(updated.projects[0]).toMatchObject({note, rev: 2});
    vi.mocked(useSnapshot).mockReturnValue({data: updated, setData, refresh} as any);
    view.rerender(<MemoryRouter><Home /></MemoryRouter>);
    expect(row.getByRole("button", {name: "编辑项目备注"}).textContent).toBe(note);
    expect(row.getByText("项目备注")).toBeVisible();
    expect(row.getByRole("button", {name: /查看测试项目待办明细/})).toHaveAttribute("aria-expanded", "false");
  });
  describe("在项目总览编辑状态", () => {
    const setup = (status: string, closed = false) => {
      const p = {...snapshot.project, status_label: status, is_closed: closed, rev: 1, totals: {}, gaps: {}};
      vi.mocked(useSnapshot).mockReturnValue({data: {projects: [p]}, setData: vi.fn(), refresh} as any);
      render(<ConfigProvider theme={{token: {motion: false}}}><MemoryRouter><Home /></MemoryRouter></ConfigProvider>);
      if (closed) fireEvent.click(screen.getByRole("button", {name: /已结束 · 1 个项目/}));
      fireEvent.click(screen.getByRole("button", {name: /测试项目的项目状态/}));
      return within(screen.getByRole("dialog", {name: "项目状态 · 测试项目"}));
    };
    it("可以从常用状态中选取，也可以取消后重新填写自定义状态", async () => {
      let editor = setup("");
      const input = editor.getByRole("textbox", {name: "项目状态"});
      const choices = within(editor.getByRole("group", {name: "常用状态"}));
      expect(choices.getAllByRole("button").map(button => [button.textContent, button.dataset.tone])).toEqual([
        ["未进场", "slate"], ["调试", "blue"], ["联调", "violet"], ["试运行", "cyan"],
        ["验收", "green"], ["验收盖章", "emerald"], ["售后", "pink"], ["暂停", "red"],
      ]);
      const paused = choices.getByRole("button", {name: "暂停"});
      fireEvent.click(paused);
      expect(input).toHaveValue("暂停");
      expect(paused).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(editor.getByRole("button", {name: /取\s*消/}));
      expect(patch).not.toHaveBeenCalled();
      const unset = screen.getByRole("button", {name: "测试项目的项目状态，未设置"});
      expect(unset).toHaveAttribute("data-tone", "neutral");
      fireEvent.click(unset);
      editor = within(screen.getByRole("dialog"));
      const custom = editor.getByRole("textbox", {name: "项目状态"});
      fireEvent.change(custom, {target: {value: "车".repeat(41)}});
      expect(editor.getByRole("button", {name: "保存状态"})).toBeDisabled();
      fireEvent.change(custom, {target: {value: " 等甲方确认入场 "}});
      fireEvent.click(editor.getByRole("button", {name: "保存状态"}));
      await waitFor(() => expect(patch).toHaveBeenCalledExactlyOnceWith("/projects/p", {status_label: {from: "", to: "等甲方确认入场"}}));
      await waitFor(() => expect(refresh).toHaveBeenCalledWith(true));
    });
    it("总览为相同的自定义状态分配一致的颜色", () => {
      const labels = ["等待复工", "等待客户确认", "等待复工"];
      const projects = labels.map((status_label, index) => ({
        ...snapshot.project, id: `p${index}`, name: `项目${index}`, status_label, totals: {}, gaps: {},
      }));
      vi.mocked(useSnapshot).mockReturnValue({data: {projects}, refresh} as any);
      render(<MemoryRouter><Home /></MemoryRouter>);
      const hues = projects.map(p => {
        const status = screen.getByRole("button", {name: `${p.name}的项目状态，${p.status_label}`});
        expect(status).toHaveAttribute("data-tone", "custom");
        return status.style.getPropertyValue("--agv-status-hue");
      });
      expect(hues[0]).not.toBe("");
      expect(hues[0]).toBe(hues[2]);
      expect(hues[0]).not.toBe(hues[1]);
    });
    it("已结束项目可清空状态，遇到并发修改先展示同事的修改值", async () => {
      vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {
        field: "status_label", current: "复核中", changed_by: "李工",
      }));
      const editor = setup("待验收", true);
      fireEvent.change(editor.getByRole("textbox", {name: "项目状态"}), {target: {value: ""}});
      fireEvent.click(editor.getByRole("button", {name: "保存状态"}));
      await waitFor(() => expect(editor.getByText(/李工刚将项目状态改为「复核中」/)).toBeVisible());
      expect(editor.getByRole("textbox", {name: "项目状态"})).toHaveValue("");
      fireEvent.click(editor.getByRole("button", {name: "保存我的状态"}));
      await waitFor(() => expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {status_label: {from: "复核中", to: ""}}));
    });
  });
  it("车辆页显示环节并可新增车辆", async () => {
    project("vehicles");
    const input = screen.getByPlaceholderText("输入车辆编号，按回车新增一台车");
    fireEvent.change(input, { target: { value: "AGV-02" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/projects/p/vehicles",
        expect.objectContaining({ vehicle_no: "AGV-02" }),
      ),
    );
    expect(
      screen.getAllByRole("button", { name: "AGV-01 到货" }).length,
    ).toBeGreaterThan(0);
  });
  it("车辆台账展示本车全部问题，历史记录在车辆详情中查看", async () => {
    const fixture = {...snapshot,
      vehicles: [...snapshot.vehicles, {id: "v2", vehicle_no: "AGV-02"}, {id: "v3", vehicle_no: "AGV-03"}],
      issues: [
        {id: "old", vehicle_id: "v", description: "驱动轮异响", is_closed: true},
        {id: "closed-2", vehicle_id: "v", description: "充电对接偏移", is_closed: true},
        {id: "open", vehicle_id: "v", description: "充电插头松动", is_closed: false},
        {id: "open-2", vehicle_id: "v", description: "货架定位偏移", is_closed: false},
        {id: "open-3", vehicle_id: "v", description: "安全触边松动", is_closed: false},
        {id: "other", vehicle_id: "v2", description: "右轮挡板变形", is_closed: true},
        {id: "unlinked", description: "等待场地通电", is_closed: false},
      ],
      vehicle_records: [
        {id: "fault", vehicle_id: "v", category: "故障", content: "左前灯闪烁", recorded_on: "2026-01-02"},
        {id: "prior-fault", vehicle_id: "v", category: "故障", content: "右后光电传感器失灵", recorded_on: "2026-01-01"},
        {id: "prior-record", vehicle_id: "v", category: "其他", content: "皮带曾打滑", recorded_on: "2025-12-31"},
        {id: "note", vehicle_id: "v", category: "其他", content: "已更换电池接头", recorded_on: "2026-01-03"},
        {id: "log-only", vehicle_id: "v3", category: "维修", content: "更换电源线", recorded_on: "2026-01-03"},
      ]};
    vi.mocked(useSnapshot).mockReturnValue({data: fixture, refresh} as any);
    const {router} = project("vehicles");
    const row = within(screen.getByRole("row", {name: /AGV-01/}));
    const carIssues = fixture.issues.filter(i => i.vehicle_id === "v");
    for (const item of carIssues) expect(row.getByText(item.description)).toBeVisible();
    for (const record of fixture.vehicle_records) expect(screen.queryByText(record.content)).not.toBeInTheDocument();
    expect(row.queryByText("右轮挡板变形")).not.toBeInTheDocument();
    expect(row.queryByText("等待场地通电")).not.toBeInTheDocument();
    expect(screen.getByRole("link", {name: "未关联车辆的待处理问题 · 1 项"})).toHaveAttribute("href", "/projects/p/issues?vehicle=unlinked&pending=1");
    expect(screen.getByRole("row", {name: /AGV-03/})).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name: "有问题 · 2 台"}));
    await waitFor(() => expect(router.state.location.search).toContain("activity=1"));
    expect(screen.queryByRole("row", {name: /AGV-03/})).toBeNull();
    expect(screen.getByRole("row", {name: /AGV-02/})).toBeVisible();
    const card = screen.getAllByRole("article").find(card => within(card).queryByRole("button", {name: "AGV-01"}))!;
    for (const item of carIssues) expect(within(card).getByText(item.description).closest("details")).toBeNull();
    fireEvent.click(row.getByRole("button", {name: "AGV-01"}));
    const drawer = within(await screen.findByRole("dialog", {name: /AGV-01/}));
    expect(drawer.getByText("充电插头松动")).toBeVisible();
    expect(drawer.getByText("驱动轮异响")).toBeVisible();
    for (const record of fixture.vehicle_records.filter(r => r.vehicle_id === "v")) {
      expect(drawer.getAllByText(record.content)[0]).toBeVisible();
    }
    expect(drawer.queryByText("更换电源线")).not.toBeInTheDocument();
    expect(drawer.getByRole("link", {name: "办理本车问题"})).toHaveAttribute("href", "/projects/p/issues?vehicle=v");
  });
  it("在台账和车辆详情中直接关闭指定问题，失败可重试", async () => {
    const first = {id: "wheel", vehicle_id: "v", description: "驱动轮异响", is_closed: false};
    const second = {id: "sensor", vehicle_id: "v", description: "传感器偏移", is_closed: false};
    const data = {...snapshot, issues: [first, second]};
    vi.mocked(useSnapshot).mockImplementation(function useProjectFixture() {
      const [current, setData] = useState(data);
      return {data: current, setData, refresh, loading: false, error: ""} as any;
    });
    const closedFirst = {...first, is_closed: true};
    let finishRequest!: (value: typeof closedFirst) => void;
    const saving = new Promise<typeof closedFirst>(resolve => { finishRequest = resolve; });
    vi.mocked(patch).mockRejectedValueOnce(new Error("网络中断")).mockReturnValueOnce(saving)
      .mockResolvedValueOnce({...second, is_closed: true});
    const {router} = project("vehicles?activity=1");
    const row = within(screen.getByRole("row", {name: /AGV-01/}));
    const entry = (scope: ReturnType<typeof within>, description: string) =>
      within(scope.getByText(description).closest("li")!);
    const close = {name: "关闭问题"};
    const wheel = entry(row, first.description);
    fireEvent.click(wheel.getByRole("button", close));
    expect(await wheel.findByRole("alert")).toHaveTextContent("网络中断");
    expect(wheel.getByText("待处理")).toBeVisible();
    const retry = wheel.getByRole("button", close);
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(patch).toHaveBeenCalledTimes(2);
    const change = {is_closed: {from: false, to: true}};
    expect(patch).toHaveBeenNthCalledWith(2, "/projects/p/issues/wheel", change);
    await act(async () => finishRequest(closedFirst));
    expect(wheel.getByText("已关闭")).toBeVisible();
    expect(wheel.queryByRole("button", close)).toBeNull();
    expect(row.getByText(/待处理 1 项/)).toBeVisible();
    fireEvent.click(row.getByRole("button", {name: "AGV-01"}));
    const drawer = within(await screen.findByRole("dialog", {name: /AGV-01/}));
    expect(entry(drawer, first.description).queryByRole("button", close)).toBeNull();
    const sensor = entry(drawer, second.description);
    fireEvent.click(sensor.getByRole("button", close));
    expect(await sensor.findByText("已关闭")).toBeVisible();
    expect(patch).toHaveBeenNthCalledWith(3, "/projects/p/issues/sensor", change);
    expect(row.queryByRole("button", close)).toBeNull();
    expect(router.state.location.pathname + router.state.location.search).toBe("/projects/p/vehicles?activity=1");
  });
  it("空白车辆也可原地添加问题，保存失败保留内容并使用同一编号重试", async () => {
    vi.mocked(post).mockRejectedValueOnce(new Error("连接中断")).mockResolvedValueOnce({
      id: "new-issue", description: "避障雷达误触发", vehicle_id: "v", is_closed: false,
    });
    const {router} = project("vehicles");
    const row = within(screen.getByRole("row", {name: /AGV-01/}));
    fireEvent.click(row.getByRole("button", {name: "给 AGV-01 添加问题"}));
    const input = row.getByRole("textbox", {name: "AGV-01的问题描述"});
    fireEvent.change(input, {target: {value: "避障雷达误触发"}});
    const select = row.getByRole("combobox", {name: "责任方"});
    expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(
      ["未指定", "客户", "实施", "汉和", "采购", "供应商", "售前", "研发", "质量", "手动添加"]);
    fireEvent.change(select, {target: {value: (within(select).getByRole("option", {name: "手动添加"}) as HTMLOptionElement).value}});
    const party = row.getByRole("textbox", {name: "责任方名称"});
    fireEvent.change(party, {target: {value: "  现场服务商  "}});
    fireEvent.click(row.getByRole("button", {name: "保存问题"}));
    expect(await row.findByRole("alert")).toHaveTextContent("连接中断");
    expect(input).toHaveValue("避障雷达误触发");
    expect(party).toHaveValue("  现场服务商  ");
    fireEvent.click(row.getByRole("button", {name: /保存问题/}));
    await waitFor(() => expect(row.queryByRole("textbox", {name: "AGV-01的问题描述"})).toBeNull());
    const create = vi.mocked(post).mock.calls[0];
    expect(create).toEqual(["/projects/p/issues", {id: expect.any(String), description: "避障雷达误触发", vehicle_id: "v", responsible_party: "现场服务商"}]);
    expect(vi.mocked(post).mock.calls[1]).toEqual(create);
    expect(router.state.location.pathname).toBe("/projects/p/vehicles");
    fireEvent.click(row.getByRole("button", {name: "AGV-01"}));
    const drawer = within(await screen.findByRole("dialog", {name: /AGV-01/}));
    const drawerInput = drawer.getByRole("textbox", {name: "AGV-01的问题描述"});
    fireEvent.change(drawerInput, {target: {value: "通讯中断"}});
    fireEvent.click(drawer.getByRole("button", {name: "保存问题"}));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/issues", expect.objectContaining({description: "通讯中断", vehicle_id: "v", responsible_party: ""})));
    expect(router.state.location.pathname).toBe("/projects/p/vehicles");
  });
  describe("批量设置车型", () => {
    const vehicles = [
      {id: "a1", vehicle_no: "AGV-001", fleet_no: "A组-01", model: ""},
      {id: "a2", vehicle_no: "AGV-002", fleet_no: "A组-02", model: "叉取式"},
      {id: "a3", vehicle_no: "AGV-003", fleet_no: "A组-03", model: ""},
      {id: "b1", vehicle_no: "AGV-004", fleet_no: "B组-01", model: "潜伏搬运"},
    ];
    const data = {...snapshot, vehicles};
    beforeEach(() => {
      vi.mocked(useSnapshot).mockReturnValue({data, refresh, loading: false} as any);
      vi.mocked(api).mockResolvedValue([{id: "type", name: "叉取式", is_enabled: true}]);
      vi.mocked(put).mockResolvedValue({affected: 2, rev: 2});
    });
    const open = async () => {
      fireEvent.click(screen.getByRole("button", {name: "批量设置车型"}));
      return within(await screen.findByRole("dialog", {name: "批量设置车型"}));
    };

    it("全选只包含当前筛出的车辆，保留原值并在一次确认中提交", async () => {
      const {router, rerender} = project("vehicles");
      fireEvent.change(screen.getByRole("textbox", {name: "搜索车辆"}), {target: {value: "A组"}});
      const dialog = await open();
      expect(dialog.queryByRole("checkbox", {name: "选择 AGV-004"})).not.toBeInTheDocument();
      const joined = {id: "new", vehicle_no: "AGV-005", fleet_no: "A组-05", model: ""};
      vi.mocked(useSnapshot).mockReturnValue({
        data: {...data, vehicles: [...vehicles, joined]}, refresh, loading: false,
      } as any);
      rerender(<RouterProvider router={router} />);
      expect(dialog.queryByRole("checkbox", {name: "选择 AGV-005"})).not.toBeInTheDocument();
      const confirm = dialog.getByRole("button", {name: /确认设置/});
      expect(confirm).toBeDisabled();
      fireEvent.click(dialog.getByRole("checkbox", {name: "全选当前结果"}));
      fireEvent.change(dialog.getByRole("combobox", {name: "目标车型"}), {target: {value: "叉取式"}});
      expect(dialog.getByText(/将修改/)).toHaveTextContent("将修改 2 台");
      fireEvent.click(confirm);
      await waitFor(() => expect(put).toHaveBeenCalledWith("/projects/p/vehicles/batch-model", {
        model: "叉取式", vehicles: [{id: "a1", from: ""}, {id: "a2", from: "叉取式"}, {id: "a3", from: ""}],
      }));
      expect(put).toHaveBeenCalledTimes(1);
      expect(patch).not.toHaveBeenCalled();
      await waitFor(() => expect(refresh).toHaveBeenCalledWith(true));
    });

    it("仅选未设车型，取消后没有变更；重新打开从未选择开始", async () => {
      project("vehicles");
      const dialog = await open();
      fireEvent.click(dialog.getByRole("button", {name: "选未设车型"}));
      expect(dialog.getByRole("checkbox", {name: "选择 AGV-001"})).toBeChecked();
      expect(dialog.getByRole("checkbox", {name: "选择 AGV-002"})).not.toBeChecked();
      expect(dialog.getByRole("checkbox", {name: "选择 AGV-003"})).toBeChecked();
      fireEvent.click(dialog.getByRole("button", {name: /取\s*消/}));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(put).not.toHaveBeenCalled();
      const reopened = await open();
      expect(reopened.getByRole("checkbox", {name: "选择 AGV-001"})).not.toBeChecked();
    });

    it("同事修改过车型时保留自定义目标，重新核对后用最新原值再次提交", async () => {
      vi.mocked(put).mockRejectedValueOnce(new ApiError(409, {
        message: "AGV-002 车型已被同事修改", vehicle_id: "a2", current: "重载牵引", field: "model",
      }));
      project("vehicles");
      const dialog = await open();
      const checkbox = dialog.getByRole("checkbox", {name: "选择 AGV-002"});
      fireEvent.click(checkbox);
      const target = dialog.getByRole("combobox", {name: "目标车型"});
      fireEvent.change(target, {target: {value: "现场专用车型"}});
      fireEvent.click(dialog.getByRole("button", {name: /确认设置/}));
      const check = await dialog.findByRole("button", {name: "重新核对车型"});
      expect(checkbox).toBeChecked();
      expect(target).toHaveValue("现场专用车型");
      vi.mocked(api).mockResolvedValueOnce({...data, vehicles: vehicles.map(v => v.id === "a2" ? {...v, model: "重载牵引"} : v)});
      fireEvent.click(check);
      const confirm = dialog.getByRole("button", {name: /确认设置/});
      await waitFor(() => expect(confirm).toBeEnabled());
      fireEvent.click(confirm);
      await waitFor(() => expect(put).toHaveBeenLastCalledWith("/projects/p/vehicles/batch-model", {
        model: "现场专用车型", vehicles: [{id: "a2", from: "重载牵引"}],
      }));
      expect(put).toHaveBeenCalledTimes(2);
    });
  });
  it("旧进退场地址进入车辆台账，按车号筛选并直接打开本批次点检", async () => {
    const fixture = {
      ...snapshot,
      vehicles: [
        {...snapshot.vehicles[0], fleet_no: "F-128"},
        {id: "late", vehicle_no: "AGV-02", fleet_no: "F-129"},
      ],
      site_visits: [{ id: "site", sequence: 1, status: "on_site", entered_on: "2026-11-18",
        vehicles: [{id: "v", vehicle_no: "原编号"}] }],
      visit_tasks: [{ id: "inspection", visit_id: "site", phase: "entry", kind: "inspection",
        vehicle_id: null, vehicle_no: "原编号", name: "进场车辆点检", required: true, done: false, sort_order: 0 }],
      visit_checks: [{ id: "inspect-body", task_id: "inspection", name: "外观核对",
        result: "normal", required: true }],
    };
    vi.mocked(useSnapshot).mockReturnValue({ data: fixture, refresh, loading: false } as any);
    const {router} = project("visits?visit=site");
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/p/vehicles"));
    expect(router.state.location.search).toBe("?visit=site");
    expect(screen.queryByRole("link", {name: /^进退场/})).not.toBeInTheDocument();
    expect(screen.getAllByText("本批次未进场").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole("textbox", {name: "搜索车辆"}), {target: {value: "f-128"}});
    expect(screen.queryByText("AGV-02")).not.toBeInTheDocument();
    const link = screen.getAllByRole("link", {name: "AGV-01 进场车辆点检，1/1 待确认"})[0];
    fireEvent.click(link);
    const params = new URLSearchParams(router.state.location.search);
    expect(Object.fromEntries(params)).toMatchObject({visit: "site", vehicle: "v", phase: "entry", task: "inspection"});
    expect(await screen.findByRole("dialog")).toHaveTextContent("外观核对");
  });
  it("准备撤场时车辆行同时提供撤场点检与参数备份，历史批次单独计算", async () => {
    const vehicle = snapshot.vehicles[0];
    const visits = [
      { id: "first", sequence: 1, status: "departed", entered_on: "2026-11-01", vehicles: [vehicle] },
      { id: "current", sequence: 2, status: "preparing_departure", entered_on: "2026-11-18", vehicles: [vehicle] },
    ];
    const baseTask = { phase: "departure", vehicle_id: vehicle.id, vehicle_no: vehicle.vehicle_no, required: true, sort_order: 0 };
    const tasks = [
      {...baseTask, visit_id: "first", id: "former", kind: "inspection", name: "首次撤场点检", done: true},
      {...baseTask, visit_id: "current", id: "second", kind: "inspection", name: "撤场点检", done: false},
      {...baseTask, visit_id: "current", id: "backup", kind: "backup", name: "车辆参数备份", done: false},
    ];
    vi.mocked(useSnapshot).mockReturnValue({ data: {...snapshot, site_visits: visits, visit_tasks: tasks}, refresh, loading: false } as any);
    project("vehicles");
    expect(screen.getAllByRole("link", {name: /AGV-01 车辆参数备份/})[0]).toHaveAttribute("href", expect.stringContaining("task=backup"));
    expect(screen.getAllByRole("link", {name: /AGV-01 撤场点检/})).not.toHaveLength(0);
    fireEvent.change(screen.getByRole("combobox", {name: "选择进场批次"}), {target: {value: "first"}});
    await waitFor(() => expect(screen.getAllByRole("link", {name: "AGV-01 首次撤场点检，已确认"})[0]).toHaveAttribute("href", expect.stringContaining("visit=first")));
    expect(screen.queryByRole("link", {name: /AGV-01 车辆参数备份/})).not.toBeInTheDocument();
  });
  it("统一事务页按分类直接勾选原工作记录，无需打开详情", async () => {
    project("plan?scope=project");
    const category = screen.getByRole("region", { name: "分类 准备" });
    fireEvent.click(within(category).getByRole("button", {name: "展开分类 准备"}));
    const transaction = within(category).getByRole("article", { name: "事务 现场确认" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(within(transaction).getByRole("button", { name: "完成 现场确认" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/projects/p/work/w", {
        done: { from: false, to: true },
      }),
    );
    expect(patch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(refresh).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("总览按责任方汇总跨项目的问题，包含自定义名称和关闭记录", async () => {
    const init = (id: string, name: string, party: string) => ({
      ...snapshot.project, id, name, gaps: {issues: 1}, totals: {},
      details: {issues: [{id: id + "-1", label: name + "用电确认", responsible_party: party}]},
      closed_issues: [{id: id + "-2", label: name + "电源已修复", responsible_party: "施工 A&B"}],
    });
    vi.mocked(useSnapshot).mockReturnValue({data: {projects: [
      init("p1", "一厂", "我方"), init("p2", "二厂", "施工 A&B"),
    ]}, refresh} as any);
    render(<MemoryRouter><Home /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", {name: "问题一览"}));
    const drawer = within(await screen.findByRole("dialog", {name: "问题一览"}));
    const filter = drawer.getByRole("combobox", {name: "按责任方筛选"});
    expect(drawer.getByRole("status")).toHaveTextContent("2 个项目 · 2 条问题");
    expect(within(filter).getByRole("option", {name: "我方（1）"})).toBeInTheDocument();
    fireEvent.change(filter, {target: {value: "p:施工 A&B"}});
    expect(drawer.getByRole("status")).toHaveTextContent("1 个项目 · 1 条问题");
    expect(drawer.getByRole("link", {name: "二厂"})).toHaveAttribute("href", "/projects/p2/issues?pending=1&party=%E6%96%BD%E5%B7%A5+A%26B");
    fireEvent.click(drawer.getByRole("checkbox", {name: "只看未关闭"}));
    expect(drawer.getByRole("status")).toHaveTextContent("2 个项目 · 3 条问题");
    expect(drawer.getByText("一厂电源已修复")).toBeInTheDocument();
    expect(drawer.getByRole("link", {name: "一厂"})).toHaveAttribute("href", "/projects/p1/issues?party=%E6%96%BD%E5%B7%A5+A%26B");
  });
  it("项目责任方筛选叠加车辆和状态，未指定与全部各自保留", async () => {
    vi.mocked(useSnapshot).mockReturnValue({data: {...snapshot, issues: [
      {id: "1", vehicle_id: "v", description: "车间待确认", responsible_party: "", is_closed: false},
      {id: "2", vehicle_id: "v", description: "等待采购", responsible_party: "采购", is_closed: false},
      {id: "3", vehicle_id: "v", description: "已补采购", responsible_party: "采购", is_closed: true},
      {id: "4", vehicle_id: null, description: "其他采购", responsible_party: "采购", is_closed: false},
    ]}, refresh} as any);
    const {router} = project("issues?vehicle=v&pending=1&party=");
    const filter = screen.getByRole("combobox", {name: "按责任方筛选"});
    expect(filter).toHaveValue("p:");
    expect(screen.getAllByText("车间待确认").length).toBeGreaterThan(0);
    expect(within(filter).getByRole("option", {name: "采购（1）"})).toBeInTheDocument();
    fireEvent.change(filter, {target: {value: "p:采购"}});
    expect(new URLSearchParams(router.state.location.search).get("party")).toBe("采购");
    expect(screen.queryByText("车间待确认")).toBeNull();
    expect(screen.getAllByText("等待采购").length).toBeGreaterThan(0);
    expect(screen.queryByText("已补采购")).toBeNull();
    expect(screen.queryByText("其他采购")).toBeNull();
    fireEvent.change(filter, {target: {value: "all"}});
    expect(router.state.location.search).toBe("?vehicle=v&pending=1");
  });
  it("问题页输入回车直接上报", async () => {
    project("issues");
    const input =
      screen.getByPlaceholderText("遇到什么问题？写一句话，回车上报");
    fireEvent.change(input, { target: { value: "新问题" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/projects/p/issues",
        expect.objectContaining({ description: "新问题" }),
      ),
    );
  });
  it("上报时可以选车辆，下一次上报默认是项目问题", async () => {
    project("issues");
    const select = screen.getByRole("combobox", { name: "上报问题关联车辆" });
    fireEvent.mouseDown(select);
    fireEvent.click(await screen.findByText("AGV-01", { selector: ".ant-select-item-option-content" }));
    const input = screen.getByPlaceholderText("遇到什么问题？写一句话，回车上报");
    fireEvent.change(input, { target: { value: "急停按钮松动" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyUp(input, { key: "Enter" });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(post).toHaveBeenCalledWith("/projects/p/issues", expect.objectContaining({ description: "急停按钮松动", vehicle_id: "v" }));
    fireEvent.change(input, { target: { value: "通道需清理" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/issues", expect.objectContaining({ description: "通道需清理", vehicle_id: null })));
  });
  it("上报默认沿用筛选责任方，切换筛选保留问题草稿和手选结果", async () => {
    project("issues?party=研发");
    const select = screen.getByRole("combobox", {name: "责任方"});
    const filter = screen.getByRole("combobox", {name: "按责任方筛选"});
    const description = screen.getByPlaceholderText("遇到什么问题？写一句话，回车上报");
    expect(select).toHaveValue("研发");
    fireEvent.change(description, {target: {value: "急停需检查"}});
    fireEvent.change(filter, {target: {value: "p:质量"}});
    await waitFor(() => expect(select).toHaveValue("质量"));
    expect(description).toHaveValue("急停需检查");
    fireEvent.change(select, {target: {value: "采购"}});
    fireEvent.change(filter, {target: {value: "p:实施"}});
    await waitFor(() => expect(filter).toHaveValue("p:实施"));
    expect(select).toHaveValue("采购");
    fireEvent.keyDown(description, {key: "Enter"});
    fireEvent.keyUp(description, {key: "Enter"});
    await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/issues", expect.objectContaining({description: "急停需检查", responsible_party: "采购"})));
    await waitFor(() => expect(select).toHaveValue("实施"));
    await waitFor(() => expect(description).toHaveValue(""));
    fireEvent.change(description, {target: {value: "现场复查"}});
    fireEvent.keyDown(description, {key: "Enter"});
    await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/issues", expect.objectContaining({description: "现场复查", responsible_party: "实施"})));
  });
  it("从车辆进入问题列表时，待办筛选和上报都保留车辆范围", async () => {
    vi.mocked(useSnapshot).mockReturnValue({ data: { ...snapshot, issues: [
      ...snapshot.issues,
      { id: "v-closed", description: "已修好", vehicle_id: "v", is_closed: true },
      { id: "v-open", description: "插头松动", vehicle_id: "v", is_closed: false, responsible_party: "我方" },
    ] }, refresh } as any);
    const { router } = project("issues?vehicle=v&pending=1");
    expect(screen.getByRole("heading", { name: "AGV-01 的问题" })).toBeVisible();
    expect(screen.getAllByText("插头松动").length).toBeGreaterThan(0);
    expect(screen.queryByText("现场问题")).not.toBeInTheDocument();
    expect(screen.queryByText("已修好")).not.toBeInTheDocument();
    const mobile = within(screen.getByRole("article"));
    expect(mobile.getAllByText("插头松动")).toHaveLength(1);
    const party = mobile.getByRole("button", {name: "编辑责任方"});
    expect(party).toHaveTextContent("我方");
    expect(within(screen.getByRole("combobox", {name: "责任方"})).queryByRole("option", {name: "我方"})).toBeNull();
    expect(party.closest("details")).toBeNull();
    expect(mobile.getByRole("button", {name: "关闭问题：插头松动"}).closest("details")).toBeNull();
    expect(mobile.getByText("处理结果与附件").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(router.state.location.search).toBe("?vehicle=v"));
    expect(screen.getAllByText("已修好").length).toBeGreaterThan(0);
    const input = screen.getByPlaceholderText("遇到什么问题？写一句话，回车上报");
    fireEvent.change(input, { target: { value: "接线磨损" } });
    fireEvent.change(screen.getByRole("combobox", {name: "责任方"}), {target: {value: "客户"}});
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/issues", expect.objectContaining({ description: "接线磨损", responsible_party: "客户", vehicle_id: "v" })));
  });
  it("从首页进入资料待交清单，切回全部会更新网址", async () => {
    const { router } = project("documents?pending=1");
    expect(screen.getByRole("button", { name: "待交" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "查看资料 验收单" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).has("pending")).toBe(false));
  });
  it("物品页直接标为已到", async () => {
    project("items");
    fireEvent.click(screen.getAllByRole("button", { name: "工具 已到" })[0]);
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/projects/p/items/m", {
        arrived: { from: false, to: true },
      }),
    );
  });
  it("模板和车型库读取真实API", async () => {
    const { unmount } = render(
      <MemoryRouter>
        <Templates />
      </MemoryRouter>,
    );
    await waitFor(() => expect(api).toHaveBeenCalledWith("/templates"));
    unmount();
    render(<VehicleTypes />);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/vehicle-types"));
  });
  it("历史仅为后端允许恢复的记录显示恢复入口", async () => {
    vi.mocked(api).mockImplementation(async (path) =>
      path.startsWith("/history")
        ? {
            items: [
              {
                seq: 1,
                id: "a",
                action: "delete",
                row_label: "已恢复",
                can_restore: false,
              },
              {
                seq: 2,
                id: "b",
                action: "delete",
                row_label: "可恢复",
                can_restore: true,
                kind: "work",
                project_id: "p",
                row_id: "w",
              },
            ],
          }
        : { projects: [] },
    );
    render(
      <MemoryRouter>
        <History />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /恢.*复/ })).toHaveLength(1),
    );
    fireEvent.click(screen.getByRole("button", { name: /恢.*复/ }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/projects/p/work/w/restore"),
    );
  });
  it("更换历史筛选后，较慢的旧请求不会覆盖当前项目的记录", async () => {
    let finishOld!: (value: unknown) => void;
    const old = new Promise(resolve => { finishOld = resolve; });
    vi.mocked(api).mockImplementation(async path => {
      if (path === "/history?project_id=old") return old;
      if (path === "/history?project_id=new") return [{seq: 2, action: "create", row_label: "新项目操作"}];
      return path === "/overview" ? {projects: []} : [];
    });
    const router = createMemoryRouter([{path: "/history", element: <History />}],
      {initialEntries: ["/history?project_id=old"]});
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/history?project_id=old"));
    await act(() => router.navigate("/history?project_id=new"));
    expect(await screen.findByText("新项目操作")).toBeVisible();
    await act(async () => { finishOld([{seq: 1, action: "create", row_label: "旧项目操作"}]); });
    expect(screen.queryByText("旧项目操作")).toBeNull();
    expect(screen.getByText("新项目操作")).toBeVisible();
  });
  it("操作记录显示人员和目的地，只列出本次改变的签证", async () => {
    const visa = {person: "江鑫", destination: "越南", status: "办理中", valid_until: null};
    const retained = {...visa, person: "陆晨"};
    vi.mocked(api).mockImplementation(async path => path.startsWith("/history") ? {items: [{
      seq: 2, action: "update", kind: "project", field: "visa_records", row_label: "海外项目",
      old_value: [retained, visa], new_value: [retained, {...visa, status: "已出签", valid_until: "2028-06-01"}],
    }]} : {projects: []});
    render(<MemoryRouter><History /></MemoryRouter>);
    expect(await screen.findByText("江鑫 · 越南 · 办理中")).toBeVisible();
    expect(screen.getByText("江鑫 · 越南 · 已出签 · 有效至 2028-06-01")).toBeVisible();
    expect(screen.queryByText(/陆晨/)).toBeNull();
  });
  it("设置默认读取管理员账号列表", async () => {
    render(<Settings />);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/users"));
    expect(
      screen.getByRole("button", { name: /新建账号/ }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "备份" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/system/backups"));
  });
});
