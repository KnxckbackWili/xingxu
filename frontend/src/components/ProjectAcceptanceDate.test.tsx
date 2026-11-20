import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, patch } from "../api/client";
import type { Project } from "../api/types";
import { ProjectAcceptanceDate } from "./ProjectAcceptanceDate";

vi.mock("../api/client", async () => ({...await vi.importActual("../api/client"), patch: vi.fn()}));
const project: Project = {id: "p", name: "苏州项目", contract_no: "", customer: "", note: "", is_closed: false, rev: 1};
beforeEach(() => vi.resetAllMocks());

it("从旧项目补录预计验收日期，遇到并发修改仍保留所选日期", async () => {
  const onSaved = vi.fn();
  const updated = {...project, expected_acceptance_date: "2028-02-29", rev: 3};
  vi.mocked(patch).mockRejectedValueOnce(new ApiError(409, {field: "expected_acceptance_date", current: "2028-03-01", changed_by: "陆晨"}))
    .mockResolvedValueOnce(updated);
  render(<ProjectAcceptanceDate project={project} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", {name: "苏州项目的预计验收时间，未填写"}));
  const picker = screen.getByLabelText("预计验收时间");
  expect(picker).toHaveAttribute("type", "date");
  fireEvent.change(picker, {target: {value: "2028-02-29"}});
  fireEvent.click(screen.getByRole("button", {name: "保存日期"}));
  expect(await screen.findByText("陆晨刚将预计验收时间改为 2028-03-01")).toBeInTheDocument();
  expect(picker).toHaveValue("2028-02-29");
  fireEvent.click(screen.getByRole("button", {name: /保存我的日期/}));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
  expect(patch).toHaveBeenNthCalledWith(1, "/projects/p", {expected_acceptance_date: {from: null, to: "2028-02-29"}});
  expect(patch).toHaveBeenNthCalledWith(2, "/projects/p", {expected_acceptance_date: {from: "2028-03-01", to: "2028-02-29"}});
});

it("只有确认保存才清空原来的日期", async () => {
  const onSaved = vi.fn();
  vi.mocked(patch).mockResolvedValue({...project, expected_acceptance_date: null, rev: 2});
  render(<ProjectAcceptanceDate project={{...project, expected_acceptance_date: "2026-11-30"}} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", {name: "苏州项目的预计验收时间，2026-11-30"}));
  fireEvent.click(screen.getByRole("button", {name: "清空日期"}));
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "保存日期"}));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(patch).toHaveBeenCalledWith("/projects/p", {expected_acceptance_date: {from: "2026-11-30", to: null}});
});
