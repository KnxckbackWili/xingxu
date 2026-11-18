import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { download } from "../api/client";
import type { Snapshot } from "../api/types";
import DocumentResources from "./DocumentResources";
import { collectDocumentFiles } from "./documentFiles";

vi.mock("../api/client", async original => ({
  ...await original<typeof import("../api/client")>(), download: vi.fn(),
}));

const snapshot: Snapshot = {
  project: {
    id: "p", name: "演示", contract_no: "", customer: "", note: "", is_closed: false, rev: 1,
    vehicle_document_rules: [
      {rule_key: "future", name: "新增车辆表单", blank_file_id: "vehicle-blank"},
      {rule_key: "inspection", name: "检测单", blank_file_id: "shared"},
    ],
  },
  work: [{id: "work", name: "设备确认", reference_docs: [
    {id: "ref", file_id: "shared", name: "指导书", note: "核对序列号"},
    {id: "missing", file_id: "lost", name: "旧版说明"},
  ]}],
  steps: [{id: "step", name: "二次点检"}], vehicles: [{id: "v1", vehicle_no: "AGV-01"}],
  documents: [{id: "d1", name: "检测单", blank_file_id: "shared", step_id: "step", vehicle_id: "v1", rule_key: "inspection"}],
  files: [
    {id: "shared", filename: "检查规范.pdf", mime: "application/pdf", owner_kind: "document", owner_id: "d1", created_by_name: "张工"},
    {id: "sent", filename: "已签收.pdf", owner_kind: "document", owner_id: "d1"},
    {id: "photo", filename: "现场照片.jpg", owner_kind: "other"},
    {id: "vehicle-blank", filename: "车辆.xlsx", owner_kind: "other"},
    {id: "lost", filename: "已删.pdf", owner_kind: "other", deleted_at: "2026-11-01"},
    {id: "issue", owner_kind: "issue", owner_id: "d1"},
    {id: "orphan", owner_kind: "document", owner_id: "removed"},
  ],
  rev: 1, marks: [], vehicle_records: [], issues: [], items: [],
};

it("同一文件按来源分开；同一份参考兼作样表可查两处用途，待生成的逐车样表也保留", () => {
  const files = collectDocumentFiles(snapshot, snapshot.files);
  expect(files.submissions.get("d1")?.map(file => file.id)).toEqual(["sent"]);
  expect(files.submissions.has("removed")).toBe(false);
  expect(files.other.map(file => file.id)).toEqual(["photo"]);
  expect(files.resources).toHaveLength(3);
  expect(files.resources.find(row => row.id === "shared")?.uses).toEqual([
    {kind: "参考资料", name: "指导书", context: "设备确认", note: "核对序列号"},
    {kind: "空白样表", name: "检测单", context: "二次点检 · AGV-01"},
  ]);
  expect(files.resources.find(row => row.id === "vehicle-blank")?.file?.filename).toBe("车辆.xlsx");
  expect(files.resources.find(row => row.id === "lost")?.file).toBeUndefined();
});

it("资源可按车辆、用途或文件名搜索，保留只读预览下载以及文件缺失反馈", () => {
  const { resources } = collectDocumentFiles(snapshot, snapshot.files);
  render(<DocumentResources resources={resources}/>);
  const missing = within(screen.getByRole("article", {name: "旧版说明"}));
  expect(missing.getByText("文件不可用")).toBeVisible();
  expect(missing.queryByRole("button")).not.toBeInTheDocument();
  const search = screen.getByRole("textbox", { name: "搜索参考资料与样表" });
  fireEvent.change(search, {target: {value: "AGV-01"}});
  expect(screen.getAllByRole("article")).toHaveLength(1);
  const row = within(screen.getByRole("article", {name: "检查规范.pdf"}));
  expect(row.getByText("空白样表")).toBeVisible();
  expect(row.getByText("张工")).toBeVisible();
  expect(row.queryByRole("button", {name: "删除文件"})).not.toBeInTheDocument();
  expect(row.queryByText("上传文件")).not.toBeInTheDocument();
  fireEvent.click(row.getByRole("button", {name: "检查规范.pdf"}));
  expect(download).toHaveBeenCalledWith("/files/shared?preview=1");
  fireEvent.click(row.getByRole("button", {name: "下载文件"}));
  expect(download).toHaveBeenCalledWith("/files/shared");
  fireEvent.change(search, {target: {value: "车辆.xlsx"}});
  expect(screen.getByRole("article", {name: "车辆.xlsx"})).toBeVisible();
  fireEvent.change(search, {target: {value: "无此文件"}});
  expect(screen.getByText("没有匹配的参考资料或样表")).toBeVisible();
});
