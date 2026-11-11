import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSnapshot } from "./useSnapshot";
import { api } from "../api/client";
vi.mock("../api/client", () => ({ api: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});
describe("项目快照", () => {
  it("保存真实 rev 供后续304核对，304保留当前数据", async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ rev: "hash-123", name: "项目" })
      .mockResolvedValue(undefined);
    const { result } = renderHook(() => useSnapshot<any>("/overview"));
    await waitFor(() => expect(result.current.data?.name).toBe("项目"));
    await act(() => result.current.refresh());
    expect(api).toHaveBeenLastCalledWith("/overview?rev=hash-123");
    expect(result.current.data.name).toBe("项目");
  });
  it("后发请求先完成后，不接受旧响应覆盖", async () => {
    let slow!: (v: any) => void;
    vi.mocked(api)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            slow = resolve;
          }),
      )
      .mockResolvedValueOnce({ rev: 2, name: "最新" });
    const { result } = renderHook(() => useSnapshot<any>("/projects/a"));
    await act(() => result.current.refresh(true));
    expect(result.current.data.name).toBe("最新");
    await act(async () => slow({ rev: 1, name: "旧值" }));
    expect(result.current.data.name).toBe("最新");
  });
  it("页面进入后台停止轮询，回到前台马上核对", async () => {
    vi.useFakeTimers();
    vi.mocked(api).mockResolvedValue({ rev: 1 });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    renderHook(() => useSnapshot<any>("/projects/a"));
    await act(() => Promise.resolve());
    expect(api).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(api).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(api).toHaveBeenCalledTimes(2);
  });
});
