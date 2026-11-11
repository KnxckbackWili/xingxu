import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VehicleTypes } from "./Templates";
import { api } from "../api/client";
vi.mock("../api/client", async () => ({
  ...(await vi.importActual<any>("../api/client")),
  api: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
it("车型库每四秒同步，暂停后台和断网轮询，切回立即同步且保留正在编辑的草稿", async () => {
  vi.mocked(api).mockResolvedValue([
    { id: "v1", name: "旧型号", note: "", is_enabled: true },
  ]);
  await act(async () => {
    render(<VehicleTypes />);
  });
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getAllByRole("button", { name: "编辑型号名称" })[0]);
  const input = screen.getByRole("textbox", { name: "型号名称" });
  fireEvent.change(input, { target: { value: "我的草稿" } });
  vi.mocked(api).mockResolvedValue([
    { id: "v1", name: "同事的新型号", note: "", is_enabled: true },
  ]);
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(api).toHaveBeenCalledTimes(2);
  expect(input).toHaveValue("我的草稿");
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: true,
  });
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(api).toHaveBeenCalledTimes(2);
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(api).toHaveBeenCalledTimes(3);
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: false,
  });
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(api).toHaveBeenCalledTimes(3);
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: true,
  });
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(api).toHaveBeenCalledTimes(4);
  expect(input).toHaveValue("我的草稿");
});
