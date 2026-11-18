import type { Snapshot, VisitTask } from "../api/types";

export function selectedVisitContext(snapshot: Snapshot, params: URLSearchParams) {
  const visits = [...(snapshot.site_visits || [])].sort((left, right) => right.sequence - left.sequence);
  const visit = visits.find(row => row.id === params.get("visit")) || visits[0];
  const requested = params.get("phase");
  const hasDeparture = snapshot.visit_tasks?.some(task => task.visit_id === visit?.id && task.phase === "departure");
  const phase = hasDeparture && (requested === "departure" || (requested !== "entry" && visit?.status !== "on_site"))
    ? "departure" : "entry";
  return { visits, visit, phase } as const;
}

export function vehicleVisitRows(snapshot: Snapshot, params: URLSearchParams) {
  const { visit, phase } = selectedVisitContext(snapshot, params);
  const members = new Map(visit?.vehicles.map(vehicle => [vehicle.vehicle_no, vehicle.id]));
  const byVehicle = new Map<string, VisitTask[]>(visit?.vehicles.map(vehicle => [vehicle.id, []]));
  for (const task of snapshot.visit_tasks || []) {
    if (task.visit_id !== visit?.id || task.phase !== phase) continue;
    const vehicleId = task.vehicle_id || (task.vehicle_no && members.get(task.vehicle_no));
    if (!vehicleId) continue;
    const list = byVehicle.get(vehicleId) || [];
    list.push(task);
    byVehicle.set(vehicleId, list);
  }
  const progress = new Map<string, { checked: number; total: number }>();
  for (const check of snapshot.visit_checks || []) {
    const counts = progress.get(check.task_id) || { checked: 0, total: 0 };
    counts.total++;
    if (check.result !== "pending") counts.checked++;
    progress.set(check.task_id, counts);
  }
  const attachments = new Map<string, number>();
  for (const file of snapshot.files) {
    if (file.owner_kind === "visit-task" && !file.deleted_at) {
      attachments.set(file.owner_id, (attachments.get(file.owner_id) || 0) + 1);
    }
  }
  return { visit, phase, byVehicle, progress, attachments };
}
