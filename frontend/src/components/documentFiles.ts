import type { Row, Snapshot } from "../api/types";

export type DocumentResourceUse = {
  kind: "参考资料" | "空白样表";
  name: string;
  context: string;
  note?: string;
};

export type DocumentResource = {
  id: string;
  file?: Row;
  uses: DocumentResourceUse[];
};

export function collectDocumentFiles(snapshot: Snapshot, files: Row[]) {
  const activeFiles = files.filter(file => !file.deleted_at);
  const filesById = new Map(activeFiles.map(file => [file.id, file]));
  const resources = new Map<string, DocumentResource>();
  const work = snapshot.work.filter(row => !row.deleted_at);
  const steps = snapshot.steps.filter(row => !row.deleted_at);
  const documents = snapshot.documents.filter(row => !row.deleted_at);
  const workNames = new Map(work.map(row => [row.id, row.name]));
  const stepNames = new Map(steps.map(row => [row.id, row.name]));
  const vehicles = new Map(snapshot.vehicles.map(row => [row.id, row.vehicle_no]));
  const recordUse = (key: string, use: DocumentResourceUse) => {
    const entry = resources.get(key);
    if (entry) entry.uses.push(use);
    else resources.set(key, { id: key, file: filesById.get(key), uses: [use] });
  };
  for (const [kind, tasks] of [["work", work], ["step", steps]] as const) {
    for (const task of tasks) {
      const refs: Row[] = task.reference_docs || [];
      refs.forEach((ref, index) => {
        const key = ref.file_id || `reference:${kind}:${task.id}:${ref.id || index}`;
        recordUse(key, {
          kind: "参考资料",
          name: ref.name || "参考资料",
          context: [task.chapter || task.stage, task.name].filter(Boolean).join(" · "),
          note: ref.note,
        });
      });
    }
  }

  function recordBlank(doc: Row) {
    if (!doc.blank_file_id) return;
    const taskName = workNames.get(doc.work_id) || stepNames.get(doc.step_id);
    const vehicle = vehicles.get(doc.vehicle_id);
    const context = [taskName || doc.chapter, doc.template_no, doc.code];
    if (vehicle && !doc.name?.endsWith(` · ${vehicle}`)) context.push(vehicle);
    recordUse(doc.blank_file_id, {
      kind: "空白样表",
      name: doc.name || "空白样表",
      context: context.filter(Boolean).join(" · "),
    });
  }

  documents.forEach(recordBlank);
  // A project's per-vehicle rules can own a blank even before the first vehicle arrives.
  const instantiatedRules = new Set(documents.filter(doc => doc.blank_file_id && doc.rule_key).map(doc => doc.rule_key));
  const rules: Row[] = snapshot.project.vehicle_document_rules || [];
  rules.filter(rule => !instantiatedRules.has(rule.rule_key)).forEach(recordBlank);

  const documentIds = new Set(documents.map(doc => doc.id));
  const submissions = new Map<string, Row[]>();
  const other: Row[] = [];
  for (const file of activeFiles) {
    if (resources.has(file.id)) continue;
    if (file.owner_kind === "document" && documentIds.has(file.owner_id)) {
      const current = submissions.get(file.owner_id);
      if (current) current.push(file);
      else submissions.set(file.owner_id, [file]);
    } else if (file.owner_kind === "other") {
      other.push(file);
    }
  }
  return { submissions, resources: [...resources.values()], other };
}
