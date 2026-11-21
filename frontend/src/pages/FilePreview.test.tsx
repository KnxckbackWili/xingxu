import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import FilePreview from "./FilePreview";

vi.mock("../api/client", () => ({api: vi.fn()}));
beforeEach(() => vi.resetAllMocks());

function openPreview(path = "/preview/files/sample") {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/preview/:source/:id" element={<FilePreview />} />
  </Routes></MemoryRouter>);
}

it("只加载当前工作表，切换表格时不重新请求，下载指向原件", async () => {
  vi.mocked(api).mockResolvedValue({
    filename: "点检.xlsx", size: 3000, kind: "spreadsheet", truncated: true,
    sections: [{title: "车辆", rows: [["编号", "AGV-001"]]}, {title: "充电机", rows: [["型号", "AC-2"]]}],
  });
  openPreview();
  expect(await screen.findByRole("heading", {name: "点检.xlsx"})).toBeVisible();
  expect(screen.getByRole("link", {name: "下载原文件"})).toHaveAttribute("href", "/api/files/sample");
  expect(screen.getByText("AGV-001")).toBeVisible();
  expect(screen.queryByText("AC-2")).not.toBeInTheDocument();
  expect(screen.getByRole("button", {name: "上一个工作表"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button", {name: "下一个工作表"}));
  expect(screen.queryByText("AGV-001")).not.toBeInTheDocument();
  expect(within(screen.getByRole("table")).getByText("AC-2")).toBeVisible();
  expect(screen.getByText(/预览仅显示部分内容/)).toBeVisible();
  expect(screen.getByRole("button", {name: "下一个工作表"})).toBeDisabled();
  fireEvent.change(screen.getByRole("combobox", {name: "工作表"}), {target: {value: "0"}});
  expect(within(screen.getByRole("table")).getByText("AGV-001")).toBeVisible();
  expect(api).toHaveBeenCalledTimes(1);
});

it("模板附件使用模板权限入口，原件直连，无需加载为 Blob", async () => {
  vi.mocked(api).mockResolvedValue({filename: "参考图.png", size: 500, kind: "image"});
  openPreview("/preview/template-assets/t1");
  const img = await screen.findByRole("img", {name: "参考图.png"});
  expect(img).toHaveAttribute("src", "/api/template-assets/t1?preview=1");
  expect(api).toHaveBeenCalledWith("/template-assets/t1/preview", expect.objectContaining({signal: expect.anything()}));
});

it("文件读取失败后可以重试，不支持的格式可下载原件", async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce({
    filename: "图纸.dwg", size: 30000, kind: "unsupported", reason: "此格式请下载原文件查看。",
  });
  openPreview();
  expect(await screen.findByRole("alert")).toHaveTextContent("读取失败");
  fireEvent.click(screen.getByRole("button", {name: "重试"}));
  expect(await screen.findByText("此格式请下载原文件查看。")).toBeVisible();
  expect(screen.getByRole("link", {name: "下载原文件"})).toHaveAttribute("download");
});
