export type Row = { id: string; [key: string]: any };
export type User = Row & {
  username: string;
  display_name: string;
  role: "admin" | "employee";
};
export type Project = Row & {
  name: string;
  contract_no: string;
  customer: string;
  note: string;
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
  work: "工作",
  issues: "问题",
  documents: "资料",
  items: "物品",
  steps: "车辆环节",
  "vehicle-records": "车辆记录",
  vehicle_records: "车辆记录",
  projects: "项目",
  project: "项目",
  templates: "模板",
  "vehicle-types": "车型",
  "template-rows": "模板事务",
  "item-movements": "物品流转",
  files: "文件",
  users: "账号",
  name: "名称",
  vehicle_no: "车辆编号",
  fleet_no: "车号",
  model: "型号",
  config_no: "配置号",
  commissioning_note: "调车时间记录",
  note: "备注",
  stage: "阶段",
  description: "问题描述",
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
}
export type OverviewProject = Project & {
  gaps: Record<Kind, number>;
  totals: Record<string, number>;
  details: Record<Kind, { id: string; label: string }[]>;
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
