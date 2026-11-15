import type { Row, Snapshot } from '../api/types';

type NodeKind = 'group' | 'work' | 'step' | 'item' | 'document';
export type ProjectNode = {
  key: string; number: string; name: string; kind: NodeKind;
  row?: Row; fromPath?: boolean; documents: Row[]; items: Row[]; children: ProjectNode[];
};
const numberPattern = /^\d+(?:\.\d+)*$/;
const pathParts = (chapter: string) => [...chapter.matchAll(/(?:^| \/ )(\d+(?:\.\d+)*) (.*?)(?= \/ \d+(?:\.\d+)* |$)/g)].map(match => ({ number: match[1], name: match[2] }));
export const transactionCategory = (row: Row, kind: 'work' | 'step') => {
  const chapter = String(row.chapter || '').trim();
  return chapter ? pathParts(chapter).at(-1)?.name || chapter : kind === 'work' ? String(row.stage || '').trim() : '';
};

/** Task identity is independent of copied template numbers. Owner IDs remain authoritative. */
export function projectOutline(data: Snapshot): ProjectNode[] {
  const nodes = new Map<string, ProjectNode>();
  const parents = new Map<string, string>();
  const owners = new Map<string, ProjectNode>();
  const make = (key: string, number: string, name: string, kind: NodeKind = 'group') => {
    let node = nodes.get(key);
    if (!node) { node = { key, number, name, kind, documents: [], items: [], children: [] }; nodes.set(key, node); }
    return node;
  };
  const legacyPath = (row: Row) => {
    let parent = '';
    for (const part of pathParts(String(row.chapter || ''))) {
      const node = make(`number:${part.number}`, part.number, part.name);
      node.fromPath = true;
      if (parent) parents.set(node.key, parent);
      parent = node.key;
    }
    if (!parent && numberPattern.test(row.number || '') && row.number.includes('.')) {
      const parts = row.number.split('.');
      for (let depth = 1; depth < parts.length; depth++) {
        const number = parts.slice(0, depth).join('.');
        const node = make(`number:${number}`, number, `分类 ${number}`);
        if (parent) parents.set(node.key, parent);
        parent = node.key;
      }
    }
    return parent;
  };
  const rows = [...data.work.map(row => ({ row, kind: 'work' as const })), ...data.steps.map(row => ({ row, kind: 'step' as const }))];
  for (const { row, kind } of rows) {
    const chapter = String(row.chapter || '').trim(), category = transactionCategory(row, kind);
    const path = pathParts(chapter);
    if (path.length && category === path.at(-1)?.name) legacyPath(row);
  }
  for (const { row, kind } of rows) {
    const chapter = String(row.chapter || '').trim(), category = transactionCategory(row, kind), path = pathParts(chapter);
    const legacy = path.length > 0 && category === path.at(-1)?.name;
    let parent = legacy ? legacyPath(row) : '';
    if (!legacy && category) {
      const matching = [...nodes.values()].filter(node => node.kind === 'group' && node.name === category);
      parent = matching.length === 1 ? matching[0].key : make(`category:${category}`, '', category).key;
    }
    const node = make(`${kind}:${row.id}`, legacy || !chapter ? row.number || '' : '', row.name, kind);
    node.row = row;
    if (parent) parents.set(node.key, parent);
    owners.set(`${kind}:${row.id}`, node);
  }
  const ownerFor = (row: Row) => row.work_id ? owners.get(`work:${row.work_id}`) : row.step_id ? owners.get(`step:${row.step_id}`) : undefined;
  for (const row of data.items) {
    const owner = ownerFor(row);
    if (owner) { owner.items.push(row); continue; }
    const parent = legacyPath(row);
    const key = numberPattern.test(row.number || '') ? `number:${row.number}` : `item:${row.id}`;
    const node = make(key, row.number || '', row.name, 'item');
    Object.assign(node, { kind: 'item', row, name: row.name });
    if (parent && parent !== key) parents.set(key, parent);
  }
  const documentName = (doc: Row) => {
    const vehicle = data.vehicles.find(v => v.id === doc.vehicle_id), suffix = vehicle && ` · ${vehicle.vehicle_no}`;
    return suffix && doc.name.endsWith(suffix) ? doc.name.slice(0, -suffix.length) : doc.name;
  };
  for (const doc of data.documents) {
    const owner = ownerFor(doc);
    if (owner) { owner.documents.push(doc); continue; }
    const parent = legacyPath(doc);
    const key = numberPattern.test(doc.number || '') ? `number:${doc.number}` : `document:${doc.id}`;
    const node = make(key, doc.number || '', documentName(doc), 'document');
    if (node.kind === 'group') { node.kind = 'document'; if (!node.fromPath) node.name = documentName(doc); }
    node.documents.push(doc);
    if (node.kind === 'document' && !node.fromPath && new Set(node.documents.map(documentName)).size > 1) node.name = '资料清单';
    if (parent && parent !== key) parents.set(key, parent);
  }
  // Old templates allowed nested tasks. Reuse their real task as an ancestor
  // only when its copied number is unambiguous; IDs still identify all tasks.
  for (const group of [...nodes.values()]) {
    if (group.kind !== 'group' || !group.number) continue;
    const matching = [...owners.values()].filter(node => node.number === group.number);
    if (matching.length !== 1) continue;
    const owner = matching[0];
    for (const [child, parent] of parents) {
      if (parent === group.key && child !== owner.key) parents.set(child, owner.key);
    }
    nodes.delete(group.key);
  }
  const roots: ProjectNode[] = [];
  for (const node of nodes.values()) {
    const parent = nodes.get(parents.get(node.key) || '');
    if (parent) parent.children.push(node); else roots.push(node);
  }
  const sort = (list: ProjectNode[]) => {
    list.sort((a, b) => a.row?.sort_order != null && b.row?.sort_order != null ? a.row.sort_order - b.row.sort_order : a.number && b.number ? a.number.localeCompare(b.number, undefined, { numeric: true }) : a.number ? -1 : b.number ? 1 : 0);
    list.forEach(node => sort(node.children));
  };
  sort(roots);
  return roots;
}

export type ListedTask = { node: ProjectNode; categoryKey: string; category: string; chapter: string };
type CategoryContext = { key: string; name: string; chapter: string };
export const flattenTasks = (nodes: ProjectNode[], group?: CategoryContext, ancestorPath = ''): ListedTask[] => nodes.flatMap(node => {
  const path = node.number ? [ancestorPath, `${node.number} ${node.name}`].filter(Boolean).join(' / ') : ancestorPath;
  if (node.kind === 'group') return flattenTasks(node.children, { key: node.key, name: node.name, chapter: node.number ? path : node.name }, path);
  const category = group?.name || (node.row && (node.kind === 'work' || node.kind === 'step') ? transactionCategory(node.row, node.kind) : '') || '';
  return [{ node, categoryKey: group?.key || (category ? `category:${category}` : 'uncategorized'), category, chapter: group?.chapter || node.row?.chapter || category }, ...flattenTasks(node.children, group, path)];
});
