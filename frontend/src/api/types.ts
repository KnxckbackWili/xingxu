export type Row = { id: string; [key: string]: any };
export type User = Row & {
  username: string;
  display_name: string;
  role: "admin" | "employee";
};
export const visaStatuses = ["待办理", "办理中", "已出签", "免签", "未获签"] as const;
export type VisaRecord = {
  person: string;
  destination: string;
  status: (typeof visaStatuses)[number];
  valid_until: string | null;
};
export type Project = Row & {
  name: string;
  contract_no: string;
  customer: string;
  note: string;
  status_label?: string;
  amount_fen?: number | null;
  expected_acceptance_date?: string | null;
  personnel?: string[];
  visa_records?: VisaRecord[];
  is_closed: boolean;
  rev: number;
};
export type Kind = "vehicles" | "work" | "issues" | "documents" | "items";
export const kinds: Kind[] = [
  "vehicles",
  "work",
  "issues",
  "documents",
  "items",
];
export const labels: Record<string, string> = {
  vehicles: "车辆",
  work: "项目事务",
  issues: "问题",
  documents: "资料",
  items: "物品",
  steps: "逐车事务",
  "vehicle-records": "车辆记录",
  vehicle_records: "车辆记录",
  projects: "项目",
  project: "项目",
  templates: "模板",
  "vehicle-types": "车型",
  "template-rows": "模板事务",
  "item-movements": "物品流转",
  "site-visits": "进退场批次",
  "visit-tasks": "进退场事务",
  "visit-checks": "车辆点检",
  site_visits: "进退场批次",
  visit_tasks: "进退场事务",
  visit_checks: "车辆点检",
  entered_on: "进场日期",
  entry_note: "进场说明",
  departure_on: "撤场日期",
  departure_reason: "撤场原因",
  result: "检查结果",
  checked_at: "检查时间",
  checked_by: "检查人",
  status: "状态",
  status_label: "项目状态",
  amount_fen: "项目金额",
  expected_acceptance_date: "预计验收时间",
  personnel: "项目人员",
  visa_records: "签证情况",
  phase: "进退场分组",
  sequence: "进场次数",
  check_key: "检查项标识",
  files: "文件",
  users: "账号",
  name: "名称",
  vehicle_no: "车辆编号",
  fleet_no: "车号",
  model: "型号",
  config_no: "配置号",
  commissioning_note: "调车时间记录",
  note: "备注",
  stage: "分类",
  chapter: "所属分类",
  description: "问题描述",
  responsible_party: "责任方",
  resolution: "处理结果",
  done: "完成",
  is_closed: "已结束 / 关闭",
  quantity: "数量",
  spec: "规格",
  unit: "单位",
  arrived: "已到",
  stock_quantity: "现场库存",
  borrowed_quantity: "借出未还",
  location: "现场位置",
  custodian: "保管人",
  item_code: "物品编号",
  serial_no: "序列号",
  ownership: "归属",
  parent_id: "所属分类",
  optional: "可选事务",
  per_vehicle: "每台车执行",
  checks: "检查要点",
  reference_docs: "可查看资料",
  purchases: "采购物品",
  blank_asset_id: "空白模板",
  required: "必交",
  code: "资料编号",
  template_no: "模板编号",
  content: "变更内容",
  category: "分类",
  recorded_by_name: "记录人",
  recorded_on: "记录时间",
};
export interface Snapshot {
  project: Project;
  steps: Row[];
  vehicles: Row[];
  marks: Row[];
  vehicle_records: Row[];
  work: Row[];
  issues: Row[];
  documents: Row[];
  items: Row[];
  item_movements?: Row[];
  files: Row[];
  rev: number;
  users?: Row[];
  site_visits?: SiteVisit[];
  visit_tasks?: VisitTask[];
  visit_checks?: VisitCheck[];
}
export type SiteVisit = Row & {
  sequence: number;
  status: "on_site" | "preparing_departure" | "departed";
  entered_on: string;
  entry_note: string;
  departure_on?: string;
  departure_reason?: string;
  vehicles: { id: string; vehicle_no: string; model?: string }[];
};
export type VisitTask = Row & {
  visit_id: string;
  phase: "entry" | "departure";
  kind: "handover" | "inspection" | "backup" | "custom";
  name: string;
  vehicle_id?: string | null;
  vehicle_no?: string;
  required: boolean;
  done: boolean;
  note: string;
  sort_order: number;
};
export type VisitCheck = Row & {
  task_id: string;
  check_key: string;
  name: string;
  description: string;
  required: boolean;
  safety: boolean;
  result: "pending" | "normal" | "abnormal" | "unable";
  note: string;
};
export type OverviewProject = Project & {
  latest_visit?: (Pick<SiteVisit, "id" | "sequence" | "status"> & { required_pending: number }) | null;
  gaps: Record<Kind, number>;
  totals: Record<string, number>;
  closed_issues?: { id: string; label: string; responsible_party?: string }[];
  details: Record<Kind, { id: string; label: string; responsible_party?: string }[]>;
};
export const uuid = () => crypto.randomUUID();
export const dateText = (value?: string) =>
  value
    ? new Date(
        value.includes("T") ? value : value.replace(" ", "T"),
      ).toLocaleString("zh-CN", { hour12: false })
    : "—";
export const list = (value: any): Row[] =>
  Array.isArray(value) ? value : value?.items || value?.data || [];
