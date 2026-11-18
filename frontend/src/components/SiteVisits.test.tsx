import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createContext, useContext, useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { ConfigProvider, Modal } from "antd";
import zhCN from "antd/locale/zh_CN";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, api, patch, post, put } from "../api/client";
import type { Snapshot } from "../api/types";
import SiteVisits from "./SiteVisits";

vi.mock("../api/client", async () => ({ ...(await vi.importActual<any>("../api/client")), api: vi.fn(), patch: vi.fn(), post: vi.fn(), put: vi.fn() }));
const base: Snapshot = {
  project: { id: "p", name: "项目", contract_no: "", customer: "", note: "", is_closed: false, rev: 1 }, rev: 1,
  steps: [], vehicles: [{ id: "v1", vehicle_no: "AGV-001" }, { id: "v2", vehicle_no: "AGV-002" }], marks: [], vehicle_records: [], work: [], issues: [], documents: [], items: [], files: [],
  site_visits: [{ id: "visit2", sequence: 2, entered_on: "2026-11-15", entry_note: "恢复调试", status: "on_site", vehicles: [{ id: "v1", vehicle_no: "AGV-001" }] }],
  visit_tasks: [{ id: "t1", visit_id: "visit2", phase: "entry", kind: "inspection", name: "进场车辆检查", vehicle_id: "v1", vehicle_no: "AGV-001", required: true, done: false, note: "", sort_order: 0 }],
  visit_checks: [{ id: "c1", task_id: "t1", check_key: "appearance", name: "车体外观", description: "核查碰撞痕迹", required: true, safety: false, result: "pending", note: "" }],
};
const refresh = vi.fn().mockResolvedValue(undefined);
const snapshotContext = createContext(base);
function VisitRoute() {
  return <SiteVisits snapshot={useContext(snapshotContext)} projectId="p" onRefresh={refresh} />;
}
const createRouter = (query: string) => createMemoryRouter([{ path: "/projects/p/vehicles", element: <VisitRoute /> }], {
  initialEntries: ["/projects/p/vehicles" + query],
});
function VisitView({data, query, initialRouter}: { data: Snapshot; query: string; initialRouter?: ReturnType<typeof createRouter> }) {
  const [router] = useState(() => initialRouter || createRouter(query));
  return <ConfigProvider locale={zhCN} theme={{token: {motion: false}}}>
    <snapshotContext.Provider value={data}><RouterProvider router={router} /></snapshotContext.Provider>
  </ConfigProvider>;
}
const view = (data = base, query = "") => <VisitView data={data} query={query} />;
// rc-util assigns the same accessible-title ID to the drawer and modal in its test build.
async function checkDialog() {
  const title = await screen.findByText("车体外观 · AGV-001");
  return title.closest<HTMLElement>('[role="dialog"]')!;
}
const vehicleView = (data = base) => view(data, "?visit=visit2&phase=entry&vehicle=v1&task=t1");
beforeEach(() => { Object.defineProperty(navigator, "onLine", { configurable: true, value: true }); vi.mocked(api).mockReset(); vi.mocked(patch).mockReset().mockResolvedValue({}); vi.mocked(post).mockReset().mockResolvedValue({}); vi.mocked(put).mockReset().mockResolvedValue({}); });
afterEach(() => { Modal.destroyAll(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("首次进场默认全选当前车辆，网络重试复用批次ID", async () => {
  vi.mocked(post).mockRejectedValueOnce(new Error("暂时不可用")).mockResolvedValueOnce({});
  render(view({ ...base, site_visits: [], visit_tasks: [], visit_checks: [] }));
  fireEvent.click(screen.getByRole("button", { name: /登记首次进场/ }));
  const modal = await screen.findByRole("dialog", { name: "登记首次进场" });
  expect(within(modal).getByRole("checkbox", { name: "AGV-001" })).toBeChecked();
  expect(within(modal).getByRole("checkbox", { name: "AGV-002" })).toBeChecked();
  fireEvent.click(within(modal).getByRole("checkbox", { name: "AGV-002" }));
  fireEvent.change(within(modal).getByRole("textbox", { name: "本次进场说明" }), { target: { value: "现场已就绪" } });
  fireEvent.click(within(modal).getByRole("button", { name: /登记并生成进场事务/ }));
  await within(modal).findByText("暂时不可用");
  fireEvent.click(within(modal).getByRole("button", { name: /登记并生成进场事务/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(vi.mocked(post).mock.calls[0][0]).toBe("/projects/p/site-visits");
  expect(vi.mocked(post).mock.calls[0][1]).toMatchObject({ vehicle_ids: ["v1"], entry_note: "现场已就绪" });
  expect(vi.mocked(post).mock.calls[1][1].id).toBe(vi.mocked(post).mock.calls[0][1].id);
});

it("点检草稿不被轮询覆盖，结果与说明使用开始编辑时原值共同保存", async () => {
  const { rerender } = render(vehicleView());
  fireEvent.click(screen.getByRole("button", { name: "记录车体外观结果" }));
  const modal = await checkDialog();
  fireEvent.click(within(modal).getByRole("button", { name: "异常" }));
  fireEvent.change(within(modal).getByRole("textbox", { name: "检查说明" }), { target: { value: "左侧发现划痕" } });
  rerender(vehicleView({ ...base, rev: 2, visit_checks: [{ ...base.visit_checks![0], result: "normal", note: "他人检查" }] }));
  expect(within(modal).getByRole("textbox", { name: "检查说明" })).toHaveValue("左侧发现划痕");
  expect(within(modal).getByRole("button", { name: "异常" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(within(modal).getByRole("button", { name: "保存检查结果" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/projects/p/visit-checks/c1", { result: { from: "pending", to: "abnormal" }, note: { from: "", to: "左侧发现划痕" } }));
});

it("异常需要说明，CAS冲突保留草稿并用返回原值重试", async () => {
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, { field: "result", current: "normal", message: "冲突" })).mockResolvedValueOnce({});
  render(vehicleView());
  fireEvent.click(screen.getByRole("button", { name: "记录车体外观结果" }));
  const modal = await checkDialog();
  fireEvent.click(within(modal).getByRole("button", { name: "异常" }));
  fireEvent.click(within(modal).getByRole("button", { name: "保存检查结果" }));
  await within(modal).findByText("异常或暂无法检查时，请填写具体说明。");
  expect(patch).not.toHaveBeenCalled();
  fireEvent.change(within(modal).getByRole("textbox", { name: "检查说明" }), { target: { value: "新增划痕，待核对" } });
  fireEvent.click(within(modal).getByRole("button", { name: "保存检查结果" }));
  await within(modal).findByText("这项检查被同事修改了。你的填写已保留，请选择如何处理。");
  expect(within(modal).getByRole("textbox", { name: "检查说明" })).toHaveValue("新增划痕，待核对");
  fireEvent.click(within(modal).getByRole("button", { name: "用我的内容重试" }));
  await waitFor(() => expect(vi.mocked(patch).mock.calls[1][1]).toMatchObject({ result: { from: "normal", to: "abnormal" }, note: { from: "", to: "新增划痕，待核对" } }));
});

it("关闭未保存点检先确认，继续填写不丢结果", async () => {
  const confirm = vi.spyOn(Modal, "confirm").mockReturnValue({ destroy: vi.fn(), update: vi.fn() });
  render(vehicleView());
  fireEvent.click(screen.getByRole("button", { name: "记录车体外观结果" }));
  const modal = await checkDialog();
  fireEvent.click(within(modal).getByRole("button", { name: "正常" }));
  fireEvent.click(within(modal).getByRole("button", { name: /取\s*消/ }));
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "放弃未保存的填写？", cancelText: "继续填写" }));
  expect(within(modal).getByRole("button", { name: "正常" })).toHaveAttribute("aria-pressed", "true");
  expect(patch).not.toHaveBeenCalled();
  act(() => { confirm.mock.calls[0][0].onOk?.(); });
  await waitFor(() => expect(modal).not.toBeVisible());
});

it("采用最新记录时重新读取完整点检，不以冲突字段覆盖其他新值", async () => {
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, { field: "result", current: "abnormal", message: "冲突" }));
  vi.mocked(api).mockResolvedValueOnce({ ...base, visit_checks: [{ ...base.visit_checks![0], result: "abnormal", note: "同事记录的新划痕" }] });
  render(vehicleView());
  fireEvent.click(screen.getByRole("button", { name: "记录车体外观结果" }));
  const modal = await checkDialog();
  fireEvent.click(within(modal).getByRole("button", { name: "正常" }));
  fireEvent.click(within(modal).getByRole("button", { name: "保存检查结果" }));
  fireEvent.click(await within(modal).findByRole("button", { name: "用最新记录" }));
  await waitFor(() => expect(within(modal).getByRole("textbox", { name: "检查说明" })).toHaveValue("同事记录的新划痕"));
  expect(within(modal).getByRole("button", { name: "异常" })).toHaveAttribute("aria-pressed", "true");
  expect(api).toHaveBeenCalledWith("/projects/p");
  fireEvent.click(within(modal).getByRole("button", { name: "保存检查结果" }));
  await waitFor(() => expect(patch).toHaveBeenLastCalledWith("/projects/p/visit-checks/c1", { result: { from: "abnormal", to: "abnormal" }, note: { from: "同事记录的新划痕", to: "同事记录的新划痕" } }));
});

it.each(["task", "departure"] as const)("%s 草稿在同事新建批次后仍只提交原批次", async kind => {
  vi.mocked(post).mockRejectedValueOnce(new Error("原批次已归档"));
  const { rerender } = render(view());
  if (kind === "task") fireEvent.click(screen.getByText("批次信息与操作"));
  fireEvent.click(screen.getByRole("button", { name: kind === "task" ? /添加本次事务/ : "准备临时撤场" }));
  const modal = await screen.findByRole("dialog", { name: kind === "task" ? "添加本次事务" : "准备临时撤场" });
  fireEvent.change(within(modal).getByRole("textbox", { name: kind === "task" ? "本次事务名称" : "撤场原因" }), { target: { value: "原批次的填写内容" } });
  rerender(view({ ...base, site_visits: [{ ...base.site_visits![0], status: "departed" }, { ...base.site_visits![0], id: "visit3", sequence: 3 }], visit_tasks: [...base.visit_tasks!, { ...base.visit_tasks![0], id: "new-task", visit_id: "visit3" }] }));
  fireEvent.click(within(modal).getByRole("button", { name: kind === "task" ? "添加事务" : "生成撤场检查与备份事务" }));
  await within(modal).findByText("原批次已归档");
  expect(post).toHaveBeenCalledWith(`/projects/p/site-visits/visit2/${kind === "task" ? "tasks" : "prepare-departure"}`, expect.any(Object));
  expect(within(modal).getByRole("textbox", { name: kind === "task" ? "本次事务名称" : "撤场原因" })).toHaveValue("原批次的填写内容");
});

it("已归档批次只读，已确认的活动事务可重新编辑", async () => {
  const { rerender } = render(vehicleView({ ...base, site_visits: [{ ...base.site_visits![0], status: "departed", departure_on: "2026-11-16" }], visit_tasks: [{ ...base.visit_tasks![0], done: true }] }));
  expect(screen.queryByRole("button", { name: "记录车体外观结果" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重新编辑" })).not.toBeInTheDocument();
  expect(document.querySelector('input[type="file"]')).toBeNull();
  expect(screen.getByRole("button", { name: /再次进场/ })).toBeEnabled();
  rerender(vehicleView({ ...base, visit_tasks: [{ ...base.visit_tasks![0], done: true }] }));
  fireEvent.click(screen.getByRole("button", { name: "重新编辑" }));
  await waitFor(() => expect(put).toHaveBeenCalledWith("/projects/p/visit-tasks/t1/done", { done: false }));
});

it("准备撤场提交日期原因，并将新增任务切换到撤场分组", async () => {
  const { rerender } = render(view());
  fireEvent.click(screen.getByRole("button", { name: "准备临时撤场" }));
  const modal = await screen.findByRole("dialog", { name: "准备临时撤场" });
  fireEvent.change(within(modal).getByLabelText("计划撤场日期"), { target: { value: "2026-11-20" } });
  fireEvent.change(within(modal).getByRole("textbox", { name: "撤场原因" }), { target: { value: "现场施工未完成" } });
  fireEvent.click(within(modal).getByRole("button", { name: "生成撤场检查与备份事务" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/projects/p/site-visits/visit2/prepare-departure", { departure_on: "2026-11-20", reason: "现场施工未完成" }));
  rerender(view({ ...base, site_visits: [{ ...base.site_visits![0], status: "preparing_departure" }], visit_tasks: [...base.visit_tasks!, { ...base.visit_tasks![0], id: "backup", phase: "departure", kind: "backup", name: "车辆参数备份" }] }));
  expect(await screen.findByRole("button", { name: "项目交接与备份" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "撤场" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "完成撤场" })).toBeDisabled();
});

it("历史车辆物理删除后仍按快照编号展示上次撤场结果和附件", () => {
  const oldVisit = { ...base.site_visits![0], id: "visit1", sequence: 1, status: "departed" as const, departure_on: "2026-11-01" };
  const oldTask = { ...base.visit_tasks![0], id: "old-task", visit_id: "visit1", phase: "departure" as const, vehicle_id: null, done: true };
  render(vehicleView({ ...base, vehicles: [], site_visits: [oldVisit, base.site_visits![0]], visit_tasks: [oldTask, { ...base.visit_tasks![0], vehicle_id: null }], visit_checks: [...base.visit_checks!, { ...base.visit_checks![0], id: "old-check", task_id: "old-task", result: "abnormal", note: "旧划痕已交接" }], files: [{ id: "photo1", owner_kind: "visit-check", owner_id: "old-check", filename: "上次划痕.jpg", mime: "image/jpeg", size: 100 }] }));
  expect(screen.getByText(/对照上次撤场/)).toBeInTheDocument();
  expect(screen.getByText(/旧划痕已交接/)).toBeInTheDocument();
  expect(screen.getByText("上次划痕.jpg")).toBeInTheDocument();
});


it("25 台车时只显示批次摘要，项目交接直接从车辆页打开", () => {
  const vehicles = Array.from({ length: 25 }, (_, index) => ({ id: `v${index + 1}`, vehicle_no: `AGV-${String(index + 1).padStart(3, "0")}` }));
  const inspection = base.visit_tasks![0];
  render(view({ ...base, vehicles, site_visits: [{ ...base.site_visits![0], vehicles }],
    visit_tasks: [...vehicles.map(row => ({ ...inspection, id: `inspect-${row.id}`, vehicle_id: row.id, vehicle_no: row.vehicle_no })),
      { ...inspection, id: "handover", kind: "handover", name: "进场交接", vehicle_id: null, vehicle_no: "" }],
  }));
  expect(screen.getByText("进场点检已确认 0/25 台")).toBeVisible();
  expect(screen.queryByRole("button", { name: /AGV-025/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "项目交接" }));
  expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "进场交接" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "记录车体外观结果" })).not.toBeInTheDocument();
});

it("车行直达对应备份，可在本车范围内切换撤场点检", () => {
  const inspect = base.visit_tasks![0];
  render(view({ ...base, site_visits: [{ ...base.site_visits![0], status: "preparing_departure" }],
    visit_tasks: [inspect, { ...inspect, id: "exit", phase: "departure", name: "撤场点检" },
      { ...inspect, id: "backup", phase: "departure", name: "车辆参数备份", kind: "backup" },
      { ...inspect, id: "another", phase: "departure", name: "另一台车的备份", vehicle_id: "v2", vehicle_no: "AGV-002", kind: "backup" }],
  }, "?visit=visit2&vehicle=v1&phase=departure&task=backup"));
  const drawer = within(screen.getByRole("dialog"));
  expect(drawer.getByRole("heading", {name: "车辆参数备份"})).toBeVisible();
  expect(drawer.queryByRole("option", {name: /另一台车/})).not.toBeInTheDocument();
  fireEvent.change(drawer.getByRole("combobox", {name: "选择办理事项"}), {target: {value: "exit"}});
  expect(drawer.getByRole("heading", {name: "撤场点检"})).toBeVisible();
});


it("同一路径切换到项目交接，先保护已编辑的车辆点检草稿", async () => {
  const router = createRouter("?visit=visit2&phase=entry&vehicle=v1&task=t1");
  const confirm = vi.spyOn(Modal, "confirm").mockReturnValue({ destroy: vi.fn(), update: vi.fn() });
  render(<VisitView data={base} query="" initialRouter={router} />);
  fireEvent.click(screen.getByRole("button", { name: "记录车体外观结果" }));
  const dialog = await checkDialog();
  fireEvent.change(within(dialog).getByLabelText("检查说明"), { target: {value: "待现场签字"} });
  await act(() => router.navigate("/projects/p/vehicles?vehicle=project"));
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "还有未保存的填写内容" }));
  act(() => { confirm.mock.lastCall?.[0].onCancel?.(); });
  expect(within(dialog).getByLabelText("检查说明")).toHaveValue("待现场签字");
  await act(() => router.navigate("/projects/p/vehicles?vehicle=project"));
  act(() => { confirm.mock.lastCall?.[0].onOk?.(); });
  await waitFor(() => expect(dialog).not.toBeVisible());
  expect(router.state.location.search).toBe("?vehicle=project");
});
