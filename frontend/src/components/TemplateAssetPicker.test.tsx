import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { TemplateAssetPicker } from "./TemplateAssetPicker";
vi.mock("../api/client", async original => ({ ...await original<typeof import("../api/client")>(), api: vi.fn(), download: vi.fn() }));

it("资料库失败时不能覆盖已选资料，重新加载成功后才允许使用", async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce([{ id: "asset-1", filename: "指导书.pdf" }]);
  const onApply = vi.fn();
  render(<TemplateAssetPicker templateId="template-1" title="选择资料" selectedIds={["asset-1"]} onApply={onApply} onCancel={vi.fn()} />);
  expect(screen.getByRole("button", { name: /上传文件/ })).toBeDisabled();
  await screen.findByText("读取失败");
  expect(screen.getByRole("button", { name: /使用所选资料/ })).toBeDisabled();
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /使用所选资料/ })).toBeEnabled());
  expect(screen.getByRole("checkbox", { name: "指导书.pdf" })).toBeChecked();
  const preview = screen.getByRole("link", {name: "指导书.pdf"});
  expect(preview).toHaveAttribute("href", "/preview/template-assets/asset-1");
  expect(preview.closest("label")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /使用所选资料/ }));
  expect(onApply).toHaveBeenCalledWith([{ id: "asset-1", filename: "指导书.pdf" }]);
});
