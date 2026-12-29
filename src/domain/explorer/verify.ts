// Pure verification, layout merging and 3-way impact comparison for Project Explorer (v0.12.0).
// Zero Node.js APIs, zero React, zero elkjs.
import { allPassed, type QualityRun } from '../quality/model.js';
import type { Contract } from '../control/model.js';
import type {
  ArchGraph,
  ArchLayout,
  ArchProposal,
  ArchScanResult,
  ArchVerificationReport,
  ArchWorkflow,
  ExplorerKnowledgeNoteSummary,
  GitWorktreeDiff,
  ImpactAnalysis,
  ImpactStatus,
  LayoutNodePosition,
  NodeLiveStatus,
  VerificationFinding,
  WorkflowVerificationReport,
} from './model.js';

function normalizeFilePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function edgeSatisfiedByScan(
  fromFiles: ReadonlySet<string>,
  toFiles: ReadonlySet<string>,
  scan: ArchScanResult
): boolean {
  for (const rel of scan.relations) {
    if (!fromFiles.has(normalizeFilePath(rel.fromFile))) continue;
    const target = normalizeFilePath(rel.toTarget);
    if (toFiles.has(target)) return true;
    // Allow matching external SDK/package names or directory prefixes.
    for (const tf of toFiles) {
      if (target === tf || tf.startsWith(target + '/') || target.startsWith(tf + '/')) return true;
    }
  }
  return false;
}

export function verifyArchGraph(input: {
  graph: ArchGraph;
  scan: ArchScanResult;
  fileDigests: ReadonlyMap<string, string | null>;
  fileSymbols: ReadonlyMap<string, ReadonlySet<string>>;
  knowledgeNotes: readonly ExplorerKnowledgeNoteSummary[];
  now: string;
}): ArchVerificationReport {
  const divergences: VerificationFinding[] = [];
  const warnings: VerificationFinding[] = [];
  const mappedFiles = new Set<string>();
  const nodeById = new Map(input.graph.nodes.map((n) => [n.id, n]));
  const knowledgeByPath = new Map(
    input.knowledgeNotes.filter((n) => n.visibility === 'project').map((n) => [n.path, n])
  );

  for (const node of input.graph.nodes) {
    const isPlanned = node.verificationState === 'planned';
    const nodeSymbols = new Set<string>();

    for (const file of [...node.files, ...node.tests]) {
      const norm = normalizeFilePath(file);
      mappedFiles.add(norm);
      const digestValue = input.fileDigests.get(norm);
      if (!isPlanned && (digestValue === undefined || digestValue === null)) {
        divergences.push({
          code: 'missing_file',
          severity: 'error',
          targetId: node.id,
          file: norm,
          message: `Referenced file "${norm}" does not exist in the current workspace.`,
        });
      }
      const syms = input.fileSymbols.get(norm);
      if (syms) {
        for (const s of syms) nodeSymbols.add(s);
      }
    }

    if (!isPlanned && node.files.length > 0 && node.symbols.length > 0 && nodeSymbols.size > 0) {
      for (const sym of node.symbols) {
        if (!nodeSymbols.has(sym)) {
          divergences.push({
            code: 'missing_symbol',
            severity: 'error',
            targetId: node.id,
            message: `Declared symbol "${sym}" was not found in AST scan for node "${node.id}".`,
          });
        }
      }
    }

    for (const ev of node.evidence) {
      if (ev.file) {
        const norm = normalizeFilePath(ev.file);
        const actual = input.fileDigests.get(norm);
        if (!isPlanned && (actual === undefined || actual === null)) {
          divergences.push({
            code: 'missing_file',
            severity: 'error',
            targetId: node.id,
            file: norm,
            message: `Evidence file "${norm}" is missing for node "${node.id}".`,
          });
        } else if (ev.digest && actual && actual !== ev.digest) {
          warnings.push({
            code: 'changed_file_digest',
            severity: 'warning',
            targetId: node.id,
            file: norm,
            message: `Evidence digest changed for "${norm}"; re-verify node "${node.id}".`,
          });
        }
      }
    }

    for (const kRef of node.knowledgeRefs) {
      const note = knowledgeByPath.get(kRef);
      if (!note) {
        warnings.push({
          code: 'missing_knowledge_ref',
          severity: 'warning',
          targetId: node.id,
          file: kRef,
          message: `Knowledge note "${kRef}" not found or private/unavailable.`,
        });
      } else if (note.reviewStatus === 'stale' || note.reviewStatus === 'revoked') {
        warnings.push({
          code: 'stale_knowledge_ref',
          severity: 'warning',
          targetId: node.id,
          file: kRef,
          message: `Knowledge note "${kRef}" is ${note.reviewStatus} and needs renewed review.`,
        });
      }
    }
  }

  for (const edge of input.graph.edges) {
    if (edge.evidenceLevel !== 'verified_code') continue;
    const fromNode = nodeById.get(edge.from);
    const toNode = nodeById.get(edge.to);
    if (!fromNode || !toNode) continue;
    const fromFiles = new Set([...fromNode.files, ...fromNode.tests].map(normalizeFilePath));
    const toFiles = new Set([...toNode.files, ...toNode.tests].map(normalizeFilePath));
    if (fromFiles.size > 0 && toFiles.size > 0 && edge.relation !== 'knowledge_ref') {
      if (!edgeSatisfiedByScan(fromFiles, toFiles, input.scan)) {
        warnings.push({
          code: 'unverified_edge',
          severity: 'warning',
          targetId: edge.id,
          message: `Edge "${edge.from} -> ${edge.to}" (${edge.relation}) was not directly confirmed by current AST scan.`,
        });
      }
    }
  }

  for (const mod of input.scan.modules) {
    if (mod.layer === 'test' || mod.layer === 'config') continue;
    if (!mappedFiles.has(normalizeFilePath(mod.path))) {
      warnings.push({
        code: 'unmapped_module',
        severity: 'warning',
        targetId: mod.path,
        file: mod.path,
        message: `Discovered source file "${mod.path}" is not mapped to any architecture node.`,
      });
    }
  }

  return {
    schemaVersion: 1,
    ok: divergences.length === 0,
    checkedAt: input.now,
    divergences,
    warnings,
    summary: {
      nodesChecked: input.graph.nodes.length,
      edgesChecked: input.graph.edges.length,
      divergencesCount: divergences.length,
      warningsCount: warnings.length,
    },
  };
}

export function verifyWorkflows(input: {
  workflows: readonly ArchWorkflow[];
  graph: ArchGraph | null;
  fileDigests: ReadonlyMap<string, string | null>;
  fileSymbols: ReadonlyMap<string, ReadonlySet<string>>;
  now: string;
}): WorkflowVerificationReport {
  const divergences: VerificationFinding[] = [];
  const warnings: VerificationFinding[] = [];
  const nodeIds = new Set(input.graph?.nodes.map((n) => n.id) ?? []);
  const workflowSummaries: WorkflowVerificationReport['workflows'] = [];

  for (const wf of input.workflows) {
    const startDiv = divergences.length;
    const startWarn = warnings.length;
    const stepIds = new Set(wf.steps.map((s) => s.id));
    const adj = new Map<string, string[]>();
    for (const s of wf.steps) adj.set(s.id, []);

    for (const t of wf.transitions) {
      if (!stepIds.has(t.from) || !stepIds.has(t.to)) {
        divergences.push({
          code: 'broken_transition',
          severity: 'error',
          targetId: `${wf.id}:${t.id}`,
          message: `Transition "${t.id}" in workflow "${wf.id}" references missing step.`,
        });
      } else {
        adj.get(t.from)!.push(t.to);
      }
    }

    // BFS reachability from entryPoint.
    const visited = new Set<string>();
    const queue = [wf.entryPoint];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur) || !stepIds.has(cur)) continue;
      visited.add(cur);
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) queue.push(next);
      }
    }
    for (const step of wf.steps) {
      const isPlanned = wf.status === 'planned' || step.evidenceLevel === 'planned';
      if (!visited.has(step.id)) {
        warnings.push({
          code: 'unreachable_step',
          severity: 'warning',
          targetId: `${wf.id}:${step.id}`,
          message: `Step "${step.id}" is not reachable from entryPoint "${wf.entryPoint}".`,
        });
      }
      if (step.nodeId && input.graph && !nodeIds.has(step.nodeId)) {
        divergences.push({
          code: 'missing_node_ref',
          severity: 'error',
          targetId: `${wf.id}:${step.id}`,
          message: `Step "${step.id}" references missing architecture node "${step.nodeId}".`,
        });
      }
      const stepSymbols = new Set<string>();
      for (const file of [...step.files, ...step.tests]) {
        const norm = normalizeFilePath(file);
        const d = input.fileDigests.get(norm);
        if (!isPlanned && (d === undefined || d === null)) {
          divergences.push({
            code: 'missing_file',
            severity: 'error',
            targetId: `${wf.id}:${step.id}`,
            file: norm,
            message: `Workflow "${wf.id}" step "${step.id}" references missing file "${norm}".`,
          });
        }
        const syms = input.fileSymbols.get(norm);
        if (syms) {
          for (const sym of syms) stepSymbols.add(sym);
        }
      }
      if (!isPlanned && step.files.length > 0 && step.symbols.length > 0 && stepSymbols.size > 0) {
        for (const sym of step.symbols) {
          if (!stepSymbols.has(sym)) {
            divergences.push({
              code: 'missing_symbol',
              severity: 'error',
              targetId: `${wf.id}:${step.id}`,
              message: `Workflow "${wf.id}" step "${step.id}" symbol "${sym}" not found in AST scan.`,
            });
          }
        }
      }
      for (const ev of step.evidence) {
        if (ev.file) {
          const norm = normalizeFilePath(ev.file);
          const actual = input.fileDigests.get(norm);
          if (ev.digest && actual && actual !== ev.digest) {
            warnings.push({
              code: 'changed_file_digest',
              severity: 'warning',
              targetId: `${wf.id}:${step.id}`,
              file: norm,
              message: `Evidence digest changed for "${norm}" in workflow "${wf.id}".`,
            });
          }
        }
      }
    }

    const wfDivCount = divergences.length - startDiv;
    const wfWarnCount = warnings.length - startWarn;
    workflowSummaries.push({
      id: wf.id,
      name: wf.name,
      ok: wfDivCount === 0,
      stepsChecked: wf.steps.length,
      divergencesCount: wfDivCount,
      warningsCount: wfWarnCount,
    });
  }

  return {
    schemaVersion: 1,
    ok: divergences.length === 0,
    checkedAt: input.now,
    divergences,
    warnings,
    workflows: workflowSummaries,
    summary: {
      workflowsChecked: input.workflows.length,
      divergencesCount: divergences.length,
      warningsCount: warnings.length,
    },
  };
}

/**
 * Always preserves exact coordinates for pinned (or previously persisted) nodes,
 * applying deterministic ELK positions ONLY to newly added / unpinned nodes.
 */
export function mergeLayoutPreservingPinned(
  existing: ArchLayout | null,
  viewId: string,
  elkPositions: Readonly<Record<string, { x: number; y: number }>>,
  activeNodeIds: readonly string[]
): Record<string, LayoutNodePosition> {
  const existingView = existing?.views[viewId]?.nodes ?? {};
  const merged: Record<string, LayoutNodePosition> = {};
  for (const id of activeNodeIds) {
    const saved = existingView[id];
    if (saved && saved.pinned) {
      merged[id] = { x: saved.x, y: saved.y, pinned: true };
      continue;
    }
    const elk = elkPositions[id];
    if (elk) {
      merged[id] = {
        x: Math.round(elk.x * 100) / 100,
        y: Math.round(elk.y * 100) / 100,
        pinned: false,
      };
    } else if (saved) {
      merged[id] = { x: saved.x, y: saved.y, pinned: saved.pinned };
    } else {
      merged[id] = { x: 0, y: 0, pinned: false };
    }
  }
  return merged;
}

function globMatches(pattern: string, target: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::GLOBSTAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::GLOBSTAR::/g, '.*');
  return new RegExp('^' + escaped + '$').test(target);
}

export function computeImpact(input: {
  graph: ArchGraph;
  workflows: readonly ArchWorkflow[];
  proposal: ArchProposal | null;
  git: GitWorktreeDiff;
  runs: readonly QualityRun[];
  contracts: readonly Contract[];
  archVerify: ArchVerificationReport;
  knowledgeNotes: readonly ExplorerKnowledgeNoteSummary[];
  now: string;
}): ImpactAnalysis {
  const dirtySet = new Set(input.git.dirtyFiles.map(normalizeFilePath));
  const addedSet = new Set(input.git.addedFiles.map(normalizeFilePath));
  const modifiedSet = new Set(input.git.modifiedFiles.map(normalizeFilePath));
  const deletedSet = new Set(input.git.deletedFiles.map(normalizeFilePath));
  const allChanged = new Set([...dirtySet, ...addedSet, ...modifiedSet, ...deletedSet]);

  const knowledgeByPath = new Map(
    input.knowledgeNotes.filter((n) => n.visibility === 'project').map((n) => [n.path, n])
  );
  const activeWrites = input.contracts.flatMap((c) => c.policy.writes);
  const specRuns = new Map<string, QualityRun[]>();
  for (const r of input.runs) {
    const list = specRuns.get(r.specId) ?? [];
    list.push(r);
    specRuns.set(r.specId, list);
  }
  const divsByTarget = new Map<string, VerificationFinding[]>();
  for (const f of input.archVerify.divergences) {
    const list = divsByTarget.get(f.targetId) ?? [];
    list.push(f);
    divsByTarget.set(f.targetId, list);
  }

  const plannedAddIds = new Set(input.proposal?.addNodes.map((n) => n.id) ?? []);
  const plannedModIds = new Set(input.proposal?.modifyNodes.map((n) => n.id) ?? []);
  const plannedFiles = new Set<string>();
  for (const pn of input.proposal?.addNodes ?? []) {
    for (const f of pn.files) plannedFiles.add(normalizeFilePath(f));
  }
  for (const pm of input.proposal?.modifyNodes ?? []) {
    for (const f of pm.files ?? []) plannedFiles.add(normalizeFilePath(f));
  }

  const plannedImplemented: string[] = [];
  const plannedMissing: string[] = [];
  const plannedModified: string[] = [];
  const unplannedAdditions: string[] = [];
  const unplannedModifications: string[] = [];
  const brokenReferences: string[] = [];
  const nodeStatuses: Record<string, NodeLiveStatus> = {};

  for (const node of input.graph.nodes) {
    const files = node.files.map(normalizeFilePath);
    const hasDeleted = files.some((f) => deletedSet.has(f));
    const hasAdded = files.some((f) => addedSet.has(f));
    const hasModified = files.some((f) => modifiedSet.has(f) || dirtySet.has(f));
    const nodeDivs = divsByTarget.get(node.id) ?? [];

    // Derive quality status strictly from real Quality receipts.
    let qualityStatus: NodeLiveStatus['qualityStatus'] = 'none';
    const qualityRunIds: string[] = [];
    for (const specId of node.specIds) {
      const runs = (specRuns.get(specId) ?? [])
        .slice()
        .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
      if (runs.length === 0) continue;
      const latest = runs[0];
      qualityRunIds.push(latest.id);
      if (latest.invalidReason !== null) {
        if (qualityStatus !== 'failed') qualityStatus = 'invalidated';
      } else if (!allPassed(latest)) {
        qualityStatus = 'failed';
      } else if (qualityStatus === 'none') {
        qualityStatus = 'passed';
      }
    }

    let impactStatus: ImpactStatus = 'unchanged';
    if (
      hasDeleted ||
      nodeDivs.some((d) => d.code === 'missing_file' || d.code === 'missing_symbol')
    ) {
      impactStatus = 'broken_reference';
      brokenReferences.push(node.id);
    } else if (plannedAddIds.has(node.id)) {
      if (hasAdded || hasModified) {
        impactStatus = 'planned_implemented';
        plannedImplemented.push(node.id);
      } else {
        impactStatus = 'planned_missing';
        plannedMissing.push(node.id);
      }
    } else if (plannedModIds.has(node.id)) {
      if (hasModified || hasAdded) {
        impactStatus = 'planned_modified';
        plannedModified.push(node.id);
      } else {
        impactStatus = 'planned_missing';
        plannedMissing.push(node.id);
      }
    } else if (hasAdded && !files.some((f) => plannedFiles.has(f))) {
      impactStatus = 'unplanned_addition';
      unplannedAdditions.push(node.id);
    } else if (hasModified && !files.some((f) => plannedFiles.has(f))) {
      impactStatus = 'unplanned_modification';
      unplannedModifications.push(node.id);
    }

    const inActiveContractScope = files.some((f) =>
      activeWrites.some((pattern) => globMatches(pattern, f))
    );
    const knowledgeLinks = node.knowledgeRefs
      .map((ref) => knowledgeByPath.get(ref))
      .filter((n): n is ExplorerKnowledgeNoteSummary => n !== undefined)
      .map((n) => ({ path: n.path, title: n.title, reviewStatus: n.reviewStatus }));

    nodeStatuses[node.id] = {
      nodeId: node.id,
      impactStatus,
      modifiedInWorktree: hasAdded || hasModified || hasDeleted,
      qualityStatus,
      qualityRunIds,
      inActiveContractScope,
      divergences: nodeDivs,
      knowledgeLinks,
    };
  }

  // Classify planned proposal nodes not yet present in committed graph.
  for (const pn of input.proposal?.addNodes ?? []) {
    if (nodeStatuses[pn.id]) continue;
    const files = pn.files.map(normalizeFilePath);
    const existsNow = files.some((f) => addedSet.has(f) || modifiedSet.has(f));
    const impactStatus: ImpactStatus = existsNow ? 'planned_implemented' : 'planned_missing';
    if (existsNow) plannedImplemented.push(pn.id);
    else plannedMissing.push(pn.id);
    nodeStatuses[pn.id] = {
      nodeId: pn.id,
      impactStatus,
      modifiedInWorktree: existsNow,
      qualityStatus: 'none',
      qualityRunIds: [],
      inActiveContractScope: files.some((f) =>
        activeWrites.some((pattern) => globMatches(pattern, f))
      ),
      divergences: [],
      knowledgeLinks: [],
    };
  }

  // Check changed files not mapped to any graph node or proposal.
  const allMappedFiles = new Set<string>();
  for (const n of input.graph.nodes) {
    for (const f of n.files) allMappedFiles.add(normalizeFilePath(f));
  }
  for (const f of allChanged) {
    if (f.startsWith('.kyncode/')) continue;
    if (!allMappedFiles.has(f) && !plannedFiles.has(f)) {
      if (addedSet.has(f)) unplannedAdditions.push(f);
      else if (modifiedSet.has(f) || dirtySet.has(f)) unplannedModifications.push(f);
    }
  }

  // Identify impacted workflows.
  const impactedWorkflowIds: string[] = [];
  for (const wf of input.workflows) {
    const touched =
      input.proposal?.workflowId === wf.id ||
      wf.steps.some(
        (s) =>
          (s.nodeId && nodeStatuses[s.nodeId]?.modifiedInWorktree) ||
          s.files.some((f) => allChanged.has(normalizeFilePath(f)))
      );
    if (touched) impactedWorkflowIds.push(wf.id);
  }

  return {
    schemaVersion: 1,
    generatedAt: input.now,
    branch: input.git.branch,
    headCommit: input.git.headCommit,
    baselineCommit: input.git.baselineCommit,
    proposalId: input.proposal?.id ?? null,
    dirtyFiles: [...dirtySet].sort(),
    addedFiles: [...addedSet].sort(),
    modifiedFiles: [...modifiedSet].sort(),
    deletedFiles: [...deletedSet].sort(),
    plannedImplemented: [...new Set(plannedImplemented)].sort(),
    plannedMissing: [...new Set(plannedMissing)].sort(),
    plannedModified: [...new Set(plannedModified)].sort(),
    unplannedAdditions: [...new Set(unplannedAdditions)].sort(),
    unplannedModifications: [...new Set(unplannedModifications)].sort(),
    brokenReferences: [...new Set(brokenReferences)].sort(),
    impactedWorkflowIds: impactedWorkflowIds.sort(),
    nodeStatuses,
  };
}
