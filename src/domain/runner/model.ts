// Pure monorepo affected workspace calculator with transitive topological ordering.
import type { WorkspaceSpec } from '../autonomous/config.js';

export interface AffectedWorkspacesResult {
  schemaVersion: 1;
  changedFiles: string[];
  directlyAffected: string[];
  affected: string[];
  order: string[];
  reasons: Record<string, string[]>;
}

export function computeAffectedWorkspaces(
  workspaces: readonly WorkspaceSpec[],
  changedFiles: readonly string[],
  includeAll = false
): AffectedWorkspacesResult {
  const byId = new Map(workspaces.map((w) => [w.id, w]));
  const reasons: Record<string, string[]> = {};
  const direct = new Set<string>();

  if (includeAll) {
    for (const ws of workspaces) {
      direct.add(ws.id);
      reasons[ws.id] = ['all-workspaces-requested'];
    }
  } else {
    for (const rawFile of changedFiles) {
      const file = rawFile.replace(/\\/g, '/').replace(/^\.\//, '');
      for (const ws of workspaces) {
        const prefix = ws.path.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
        if (file === ws.path || file.startsWith(prefix)) {
          direct.add(ws.id);
          reasons[ws.id] = [...new Set([...(reasons[ws.id] ?? []), `file:${file}`])];
        }
      }
    }
  }

  // Reverse dependency lookup: dependents[dep] = list of workspaces depending on dep.
  const dependents = new Map<string, string[]>();
  for (const ws of workspaces) {
    for (const dep of ws.dependsOn) {
      if (!byId.has(dep)) continue;
      const list = dependents.get(dep) ?? [];
      list.push(ws.id);
      dependents.set(dep, list);
    }
  }

  const affectedSet = new Set<string>(direct);
  const queue = [...direct].sort();
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const depOf of dependents.get(current) ?? []) {
      if (!affectedSet.has(depOf)) {
        affectedSet.add(depOf);
        reasons[depOf] = [`dependsOn:${current}`];
        queue.push(depOf);
      } else if (!reasons[depOf]?.includes(`dependsOn:${current}`) && !direct.has(depOf)) {
        reasons[depOf] = [...(reasons[depOf] ?? []), `dependsOn:${current}`];
      }
    }
  }

  // Topological sort (dependencies before dependents) over affectedSet.
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const order: string[] = [];

  const visit = (id: string) => {
    if (visited.has(id) || !affectedSet.has(id)) return;
    if (visiting.has(id)) return; // Guard against cyclic workspace metadata.
    visiting.add(id);
    const ws = byId.get(id);
    if (ws) {
      for (const dep of [...ws.dependsOn].sort()) {
        if (affectedSet.has(dep)) visit(dep);
      }
    }
    visiting.delete(id);
    visited.add(id);
    order.push(id);
  };

  for (const id of [...affectedSet].sort()) visit(id);

  return {
    schemaVersion: 1,
    changedFiles: [...changedFiles].sort(),
    directlyAffected: [...direct].sort(),
    affected: [...affectedSet].sort(),
    order,
    reasons,
  };
}
