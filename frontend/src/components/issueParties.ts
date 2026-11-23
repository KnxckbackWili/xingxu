const presets = ["客户", "实施", "汉和", "采购", "供应商", "售前", "研发", "质量"];

export type IssuePartyOption = { value: string; label: string };
export type IssuePartyDraft = { manual: boolean; value: string };
export const unassignedParty: IssuePartyDraft = { manual: false, value: "" };

export function getIssuePartyOptions(issues: readonly { id?: string; responsible_party?: string }[]): IssuePartyOption[] {
  const parties = new Set(presets);
  for (const issue of issues) {
    if (issue.responsible_party) parties.add(issue.responsible_party);
  }
  return [{ value: "", label: "未指定" }, ...Array.from(parties, value => ({ value, label: value }))];
}

function parseManualParty(raw: string) {
  const value = raw.trim();
  if (!value) throw new Error("请填写责任方名称，或选择「未指定」。");
  if (Array.from(value).length > 100) throw new Error("责任方名称不能超过 100 个字。");
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(value)) throw new Error("责任方名称请写在一行。");
  return value;
}

export const manualPartyOption = {
  // Control characters cannot occur in a saved name.
  value: "\u001fmanual", label: "手动添加", placeholder: "输入责任方名称", parse: parseManualParty,
};

export function issuePartyValue(draft: IssuePartyDraft) {
  return draft.manual ? parseManualParty(draft.value) : draft.value;
}
