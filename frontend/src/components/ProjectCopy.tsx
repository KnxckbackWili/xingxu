import { message } from "antd";
import { CopyOutlined } from "@ant-design/icons";
import { formatYuan } from "../api/money";
import { kinds, labels, type OverviewProject } from "../api/types";
import { isVisaClosed, useVisaToday, visaTimeLabel } from "./ProjectVisas";

/** 把总览中一个项目的信息整理成可直接粘贴到聊天或邮件里的几行文字。 */
export function projectCopyText(project: OverviewProject, today: string) {
  const visas = (project.visa_records ?? []).filter(row => !isVisaClosed(row, today))
    .map(row => [row.person, row.destination, row.valid_until ? `${row.status}，有效期至 ${row.valid_until}（${visaTimeLabel(row, today)}）` : visaTimeLabel(row, today)]
      .filter(Boolean).join(" "));
  const gaps = kinds.map(kind => `${labels[kind]} ${project.gaps?.[kind] || 0}`).join("，");
  const lines: [string, string | undefined | null][] = [
    ["项目", project.name],
    ["客户", project.customer],
    ["合同号", project.contract_no],
    ["项目状态", project.status_label?.trim() || (project.is_closed ? "已结束" : "")],
    ["项目人员", (project.personnel ?? []).join("、")],
    ["签证情况", visas.join("；")],
    ["项目金额", project.amount_fen == null ? "" : `¥${formatYuan(project.amount_fen)}`],
    ["预计验收时间", project.expected_acceptance_date],
    ["待办", gaps],
    ["项目备注", project.note?.trim()],
  ];
  return lines.filter(([, value]) => value).map(([label, value]) => `${label}：${value}`).join("\n");
}

async function writeClipboard(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* 部分内嵌浏览器拒绝剪贴板接口，改用下面的方式 */ }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("浏览器不允许复制");
}

export function ProjectCopyButton({ project }: { project: OverviewProject }) {
  const today = useVisaToday(project.visa_records ?? []);
  return <button type="button" className="overview-copy" aria-label={`复制${project.name}的项目信息`}
    onClick={async () => {
      try {
        await writeClipboard(projectCopyText(project, today));
        message.success(`已复制${project.name}的项目信息`);
      } catch {
        message.error("复制失败，请手动选择文字复制");
      }
    }}>
    <CopyOutlined aria-hidden />复制信息
  </button>;
}
