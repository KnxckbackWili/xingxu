import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import dayjs from "dayjs";
import { afterEach, expect, it, vi } from "vitest";
import type { OverviewProject } from "../api/types";
import { ProjectCopyButton, projectCopyText } from "./ProjectCopy";

const today = "2026-12-09";
const project: OverviewProject = {
  id: "p", name: "Comitas1F", customer: "Comitas", contract_no: "HCAGV-2024-139", note: " 等待客户签字 ",
  is_closed: false, rev: 1, status_label: "验收", personnel: ["孙晓杰", "李世豪"], amount_fen: 123456789,
  expected_acceptance_date: "2026-12-20",
  visa_records: [
    {person: "孙晓杰", destination: "俄罗斯", status: "免签", valid_until: "2026-12-06"},
    {person: "李世豪", destination: "俄罗斯", status: "已出签", valid_until: "2026-11-20"},
  ],
  gaps: {vehicles: 2, work: 5, issues: 1, documents: 0, items: 3}, totals: {}, details: {vehicles: [], work: [], issues: [], documents: [], items: []},
};

afterEach(() => vi.restoreAllMocks());

it("整理项目名称、客户、合同号、状态、人员、签证、金额、验收时间、待办和备注", () => {
  expect(projectCopyText(project, today)).toBe([
    "项目：Comitas1F",
    "客户：Comitas",
    "合同号：HCAGV-2024-139",
    "项目状态：验收",
    "项目人员：孙晓杰、李世豪",
    "签证情况：孙晓杰 俄罗斯 免签，有效期至 2026-12-06（已过期 3 天）",
    "项目金额：¥1,234,567.89",
    "预计验收时间：2026-12-20",
    "待办：车辆 2，项目事务 5，问题 1，资料 0，物品 3",
    "项目备注：等待客户签字",
  ].join("\n"));
});

it("没填写的栏目不出现在复制内容里", () => {
  const bare = {...project, customer: "", contract_no: "", note: "", status_label: "", personnel: [], visa_records: [],
    amount_fen: null, expected_acceptance_date: null};
  expect(projectCopyText(bare, today)).toBe("项目：Comitas1F\n待办：车辆 2，项目事务 5，问题 1，资料 0，物品 3");
});

it("点击复制信息把项目信息写入剪贴板", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {value: {writeText}, configurable: true});
  Object.defineProperty(window, "isSecureContext", {value: true, configurable: true});
  render(<ProjectCopyButton project={project} />);
  fireEvent.click(screen.getByRole("button", {name: "复制Comitas1F的项目信息"}));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(projectCopyText(project, dayjs().format("YYYY-MM-DD"))));
});
