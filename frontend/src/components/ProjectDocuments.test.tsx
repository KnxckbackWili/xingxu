import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";
import zhCN from "antd/locale/zh_CN";
import { beforeEach, expect, it, vi } from "vitest";
import ProjectDocuments from "./ProjectDocuments";
import { api } from "../api/client";
import type { Snapshot } from "../api/types";

vi.mock("../api/client", async original => ({
  ...await original<typeof import("../api/client")>(),
  api: vi.fn(),
}));

const data: Snapshot = {
  rev: 1,
  project: { id: "p", name: "交付实施", rev: 1, is_closed: false, customer: "", contract_no: "", note: "" },
  vehicles: [{id: "v1", vehicle_no: "AGV-01"}, {id: "v2", vehicle_no: "AGV-02"}],
  work: [{id: "entry", name: "入场前核对", stage: "准备", reference_docs: [{id: "ref", file_id: "guide", name: "入场指南"}]}],
  steps: [{id: "inspect", name: "车辆到场点检", chapter: "现场调试"}],
  documents: [
    {id: "entry-form", name: "进场签字表", code: "A-01", work_id: "entry", required: true, blank_file_id: "blank"},
    {id: "entry-photo", name: "补充照片", code: "A-02", work_id: "entry", required: false},
    {id: "first", name: "到场点检表 · AGV-01", code: "B-11", step_id: "inspect", vehicle_id: "v1", required: true},
    {id: "second", name: "到场点检表 · AGV-02", code: "B-12", step_id: "inspect", vehicle_id: "v2", required: true},
  ],
  files: [
    {id: "blank", owner_kind: "other", filename: "签字模板.xlsx"},
    {id: "guide", owner_kind: "other", filename: "入场须知.pdf"},
    {id: "submitted1", owner_kind: "document", owner_id: "first", filename: "点检签字件.pdf"},
    {id: "submitted2", owner_kind: "document", owner_id: "first", filename: "轮组复核.txt"},
    {id: "other", owner_kind: "other", filename: "现场联络清单.txt"},
    {id: "old", owner_kind: "document", owner_id: "second", filename: "作废件.txt", deleted_at: "2026-11-16"},
  ],
  issues: [], items: [], marks: [], vehicle_records: [],
};

beforeEach(() => { vi.mocked(api).mockReset().mockResolvedValue({}); });
const docButton = (name: string) => `查看资料 ${name}`;
function page(snapshot = data, only = false, refresh = vi.fn().mockResolvedValue(undefined)) {
  return <ConfigProvider locale={zhCN} theme={{token: {motion: false}}}>
    <ProjectDocuments snapshot={snapshot} files={snapshot.files} only={only} onOnlyChange={vi.fn()}
      onSave={vi.fn()} onAdd={vi.fn()} onDelete={vi.fn()} onRefresh={refresh} />
  </ConfigProvider>;
}

it("必交缺口排除选交和已交资料，按车和按项目分别定位要求", () => {
  render(page(data, true));
  const vehicle = screen.getByRole("combobox", {name: "资料归属"});
  expect(screen.getByRole("button", {name: docButton("进场签字表")})).toBeVisible();
  expect(screen.queryByRole("button", {name: docButton("补充照片")})).not.toBeInTheDocument();
  fireEvent.change(vehicle, {target: {value: "v2"}});
  expect(screen.getByRole("button", {name: docButton("到场点检表 · AGV-02")})).toBeVisible();
  expect(screen.queryByRole("button", {name: docButton("进场签字表")})).not.toBeInTheDocument();
  fireEvent.change(vehicle, {target: {value: "project"}});
  expect(screen.getByRole("button", {name: docButton("进场签字表")})).toBeVisible();
  expect(screen.queryByRole("button", {name: docButton("到场点检表 · AGV-02")})).not.toBeInTheDocument();
});

it("进入资料清单默认收起全部分组并保留待交数量，可按组或批量展开", () => {
  const { rerender } = render(page());
  const entry = within(screen.getByRole("region", {name: "事务资料 入场前核对"})).getByRole("button");
  const inspect = within(screen.getByRole("region", {name: "事务资料 车辆到场点检"})).getByRole("button");
  expect(entry).toHaveAttribute("aria-expanded", "false");
  expect(inspect).toHaveAttribute("aria-expanded", "false");
  expect(entry).toHaveTextContent("待交 1");
  expect(screen.queryByRole("button", {name: docButton("进场签字表")})).not.toBeInTheDocument();
  fireEvent.click(entry);
  rerender(page({...data, rev: 2}));
  expect(screen.getByRole("button", {name: docButton("进场签字表")})).toBeVisible();
  expect(inspect).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", {name: "全部展开"}));
  expect(inspect).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(screen.getByRole("button", {name: "全部收起"}));
  expect(entry).toHaveAttribute("aria-expanded", "false");
  expect(inspect).toHaveAttribute("aria-expanded", "false");
});

it("已交按资料项统计，多附件只算一项，编号和文件名都能搜到对应资料", () => {
  render(page());
  const submitted = screen.getByRole("button", {name: "已交"});
  expect(submitted).toHaveTextContent(/^已交\s*1$/);
  fireEvent.click(submitted);
  const search = screen.getByRole("textbox", {name: "搜索资料"});
  for (const value of ["b-11", "轮组复核"]) {
    fireEvent.change(search, {target: {value}});
    expect(screen.getByRole("button", {name: docButton("到场点检表 · AGV-01")})).toBeVisible();
    expect(screen.queryByRole("button", {name: docButton("到场点检表 · AGV-02")})).not.toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole("button", {name: "查看到场点检表 · AGV-01的 2 个文件"}));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("轮组复核.txt")).toBeVisible();
  expect(dialog.getByText("点检签字件.pdf")).toBeVisible();
});

it("资料只有一个附件时可直接打开原件预览", () => {
  render(page({...data, files: data.files.filter(f => f.id !== "submitted2")}));
  fireEvent.click(screen.getByRole("button", {name: "已交"}));
  expect(screen.getByRole("link", {name: "预览 点检签字件.pdf"})).toHaveAttribute("href", "/preview/files/submitted1");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("其他文件不混入事务资料、空白样表或已提交的成果文件", () => {
  render(page());
  fireEvent.click(screen.getByRole("button", {name: /其他文件/}));
  expect(screen.getByText("现场联络清单.txt")).toBeVisible();
  for (const name of ["入场须知.pdf", "签字模板.xlsx", "轮组复核.txt", "点检签字件.pdf", "作废件.txt"]) {
    expect(screen.queryByText(name)).not.toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole("button", {name: /参考与样表/}));
  expect(screen.queryByText("现场联络清单.txt")).not.toBeInTheDocument();
  expect(screen.getByText("签字模板.xlsx")).toBeVisible();
});

it("资料页的批次备份和点检照片入口指向本项目车辆页", () => {
  const snapshot: Snapshot = { ...data, site_visits: [{
    id: "visit", sequence: 1, status: "on_site", entered_on: "2026-11-18", entry_note: "", vehicles: [],
  }] };
  render(<MemoryRouter>{page(snapshot)}</MemoryRouter>);
  expect(screen.getByRole("link", {name: /进退场备份与点检照片/})).toHaveAttribute("href", "/projects/p/vehicles");
});

it("待交资料上传后退出待交列表，当前详情直接展示新附件", async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(page(data, true, refresh));
  fireEvent.click(screen.getByRole("button", {name: docButton("进场签字表")}));
  const drawer = within(screen.getByRole("dialog"));
  expect(drawer.getByRole("button", {name: /下载空白样表/})).toBeEnabled();
  const file = new File(["checked"], "入场确认.txt", {type: "text/plain"});
  fireEvent.change(drawer.getByLabelText("上传文件"), {target: {files: [file]}});
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  const [path, options] = vi.mocked(api).mock.calls[0];
  expect(path).toBe("/projects/p/files");
  expect((options?.body as FormData).get("owner_kind")).toBe("document");
  expect((options?.body as FormData).get("owner_id")).toBe("entry-form");

  const files = [...data.files.filter(existing => existing.id !== "blank"), {id: "new", filename: file.name, owner_kind: "document", owner_id: "entry-form"}];
  rerender(page({...data, files, rev: 2}, true, refresh));
  expect(drawer.getByRole("button", {name: /空白样表文件不可用/})).toBeDisabled();
  expect(within(screen.getByRole("dialog")).getByText("入场确认.txt")).toBeVisible();
  expect(screen.queryByRole("button", {name: docButton("进场签字表")})).not.toBeInTheDocument();
});
