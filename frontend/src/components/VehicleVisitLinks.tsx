import { Link } from "react-router-dom";
import { RightOutlined } from "@ant-design/icons";
import type { Row } from "../api/types";
import type { vehicleVisitRows } from "./vehicleVisitModel";

type Props = {
  vehicle: Row;
  batch: ReturnType<typeof vehicleVisitRows>;
  search: URLSearchParams;
};

export default function VehicleVisitLinks({ vehicle, batch, search }: Props) {
  const {visit, phase} = batch;
  if (!visit) return null;
  const tasks = batch.byVehicle.get(vehicle.id);
  if (!tasks?.length) {
    return <span className="vehicle-visit-empty">{tasks ? "此阶段无事务" : "本批次未进场"}</span>;
  }
  return <div className="vehicle-visit-links">{tasks.map(task => {
    const next = new URLSearchParams(search);
    next.set("visit", visit.id);
    next.set("phase", phase);
    next.set("vehicle", vehicle.id);
    next.set("task", task.id);
    const checks = batch.progress.get(task.id);
    const name = task.kind === "inspection" ? (phase === "entry" ? "进场点检" : "撤场点检")
      : task.kind === "backup" ? "参数备份" : task.name;
    let status = "待确认";
    if (task.done) status = "已确认";
    else if (checks) status = `${checks.checked}/${checks.total} ${checks.checked === checks.total ? "待确认" : "项"}`;
    else if (task.kind === "backup") {
      const fileCount = batch.attachments.get(task.id) || 0;
      status = fileCount ? `已传 ${fileCount} 份` : "待上传";
    }
    return <Link key={task.id} preventScrollReset to={{search: next.toString()}} className="vehicle-visit-link"
      aria-label={`${vehicle.vehicle_no} ${task.name}，${status}`}>
      <span>{name}</span><small className={task.done ? "completed" : ""}>{status}</small><RightOutlined aria-hidden />
    </Link>;
  })}</div>;
}
