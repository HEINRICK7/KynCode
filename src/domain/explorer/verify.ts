// Pure verification, proposal projection, layout merging and 3-way impact comparison for Project Explorer (v0.12.1).
// Zero Node.js APIs, zero React, zero elkjs.
import { allPassed, type QualityRun } from '../quality/model.js';
import type { Contract } from '../control/model.js';
import type {
  ArchEdge,
  ArchEdgeRelation,
  ArchGraph,
  ArchLayer,
  ArchLayout,
  ArchNode,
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

const STRICT_RELATIONS = new Set<ArchEdgeRelation>([
  'db_access',
  'http_call',
  'queue_publish',
  'queue_consume',
  'external_sdk',
  'test_covers',
]);

function relationMatches(
  declared: ArchEdgeRelation,
  found: ArchEdgeRelation,
  fromLayer: ArchLayer,
  toLayer: ArchLayer
): boolean {
  if (declared === found) return true;
  if (STRICT_RELATIONS.has(declared)) return false;
  if (declared === 'import') return found === 'service_domain';
  if (declared === 'service_domain') {
    return found === 'import' && fromLayer === 'application' && toLayer === 'domain';
  }
  if (declared === 'depends_on' || declared === 'triggers') {
    return found !== 'knowledge_ref';
  }
  return false;
}

function edgeSatisfiedByScan(
  edge: ArchEdge,
  fromLayer: ArchLayer,
  toLayer: ArchLayer,
  fromFiles: ReadonlySet<string>,
  toFiles: ReadonlySet<string>,
  scan: ArchScanResult
): { matched: boolean; foundRelations: ArchEdgeRelation[] } {
  const foundRelations = new Set<ArchEdgeRelation>();
  for (const rel of scan.relations) {
    if (!fromFiles.has(normalizeFilePath(rel.fromFile))) continue;
    const target = normalizeFilePath(rel.toTarget);
    let endpointMatch = toFiles.has(target);
    if (!endpointMatch) {
      for (const tf of toFiles) {
        if (target === tf || tf.startsWith(target + '/') || target.startsWith(tf + '/')) {
          endpointMatch = true;
          break;
        }
      }
    }
    if (!endpointMatch) continue;
    foundRelations.add(rel.relation);
    if (relationMatches(edge.relation, rel.relation, fromLayer, toLayer)) {
      return { matched: true, foundRelations: [...foundRelations].sort() };
    }
  }
  return { matched: false, foundRelations: [...foundRelations].sort() };
}

/**
 * Projects an architecture graph for proposal comparison:
 * - before: exact baseline graph
 * - after: removes removeNodeIds + incident edges, applies modifyNodes, upserts deduplicated addNodes/addEdges
 * - compare: union of before + after (preserving removed nodes so the UI can highlight them)
 * - delta: only nodes and edges touched by the proposal
 */
export function projectProposalGraph(
  graph: ArchGraph,
  proposal: ArchProposal | null,
  focus: 'before' | 'after' | 'compare' | 'delta'
): {
  nodes: ArchNode[];
  edges: ArchEdge[];
  addedNodeIds: Set<string>;
  modifiedNodeIds: Set<string>;
  removedNodeIds: Set<string>;
  addedEdgeIds: Set<string>;
  removedEdgeIds: Set<string>;
} {
  const addedNodeIds = new Set<string>();
  const modifiedNodeIds = new Set<string>();
  const removedNodeIds = new Set<string>();
  const addedEdgeIds = new Set<string>();
  const removedEdgeIds = new Set<string>();

  if (!proposal || focus === 'before') {
    return {
      nodes: graph.nodes,
      edges: graph.edges,
      addedNodeIds,
      modifiedNodeIds,
      removedNodeIds,
      addedEdgeIds,
      removedEdgeIds,
    };
  }

  const removeSet = new Set(proposal.removeNodeIds);
  const modMap = new Map(proposal.modifyNodes.map((m) => [m.id, m]));
  const baseNodeIds = new Set(graph.nodes.map((n) => n.id));
  const baseEdgeIds = new Set(graph.edges.map((e) => e.id));

  for (const rId of removeSet) {
    if (baseNodeIds.has(rId)) removedNodeIds.add(rId);
  }
  for (const e of graph.edges) {
    if (removeSet.has(e.from) || removeSet.has(e.to)) removedEdgeIds.add(e.id);
  }

  const applyMod = (node: ArchNode): ArchNode => {
    const mod = modMap.get(node.id);
    if (!mod) return node;
    modifiedNodeIds.add(node.id);
    return {
      ...node,
      ...(mod.responsibility ? { responsibility: mod.responsibility } : {}),
      ...(mod.files && mod.files.length > 0
        ? { files: [...new Set([...node.files, ...mod.files])] }
        : {}),
    };
  };

  const nodeMap = new Map<string, ArchNode>();
  if (focus === 'after') {
    for (const n of graph.nodes) {
      if (removeSet.has(n.id)) continue;
      nodeMap.set(n.id, applyMod(n));
    }
    for (const an of proposal.addNodes) {
      if (!nodeMap.has(an.id)) {
        nodeMap.set(an.id, an);
        addedNodeIds.add(an.id);
      }
    }
  } else if (focus === 'compare') {
    for (const n of graph.nodes) {
      nodeMap.set(n.id, removeSet.has(n.id) ? n : applyMod(n));
    }
    for (const an of proposal.addNodes) {
      if (!nodeMap.has(an.id)) {
        nodeMap.set(an.id, an);
        addedNodeIds.add(an.id);
      }
    }
  } else {
    const touchedIds = new Set<string>([
      ...proposal.modifyNodes.map((m) => m.id),
      ...proposal.removeNodeIds,
      ...proposal.addEdges.flatMap((e) => [e.from, e.to]),
    ]);
    for (const n of graph.nodes) {
      if (!touchedIds.has(n.id)) continue;
      nodeMap.set(n.id, removeSet.has(n.id) ? n : applyMod(n));
    }
    for (const an of proposal.addNodes) {
      if (!nodeMap.has(an.id)) {
        nodeMap.set(an.id, an);
        addedNodeIds.add(an.id);
      }
    }
  }

  const edgeMap = new Map<string, ArchEdge>();
  if (focus === 'after') {
    for (const e of graph.edges) {
      if (removedEdgeIds.has(e.id)) continue;
      if (nodeMap.has(e.from) && nodeMap.has(e.to)) edgeMap.set(e.id, e);
    }
  } else if (focus === 'compare') {
    for (const e of graph.edges) {
      if (nodeMap.has(e.from) && nodeMap.has(e.to)) edgeMap.set(e.id, e);
    }
  } else {
    for (const e of graph.edges) {
      if (removedEdgeIds.has(e.id) && nodeMap.has(e.from) && nodeMap.has(e.to)) {
        edgeMap.set(e.id, e);
      }
    }
  }
  for (const ae of proposal.addEdges) {
    if (baseEdgeIds.has(ae.id) && focus === 'compare') continue;
    if (!nodeMap.has(ae.from) || !nodeMap.has(ae.to)) continue;
    if (!edgeMap.has(ae.id)) {
      edgeMap.set(ae.id, ae);
      addedEdgeIds.add(ae.id);
    }
  }

  return {
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()],
    addedNodeIds,
    modifiedNodeIds,
    removedNodeIds,
    addedEdgeIds,
    removedEdgeIds,
  };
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
    let existingSourceFiles = 0;
    let analyzedSourceFiles = 0;

    for (const file of node.files) {
      const norm = normalizeFilePath(file);
      mappedFiles.add(norm);
      const digestValue = input.fileDigests.get(norm);
      if (digestValue !== undefined && digestValue !== null) {
        existingSourceFiles += 1;
      } else if (!isPlanned) {
        divergences.push({
          code: 'missing_file',
          severity: 'error',
          targetId: node.id,
          file: norm,
          message: `Referenced file "${norm}" does not exist in the current workspace.`,
        });
      }
      if (input.fileSymbols.has(norm)) {
        analyzedSourceFiles += 1;
        for (const s of input.fileSymbols.get(norm)!) nodeSymbols.add(s);
      }
    }

    for (const file of node.tests) {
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
    }

    if (!isPlanned && node.files.length > 0 && node.symbols.length > 0) {
      if (analyzedSourceFiles === 0) {
        if (existingSourceFiles > 0) {
          warnings.push({
            code: 'unverified_symbols',
            severity: 'warning',
            targetId: node.id,
            message: `Declared symbols for node "${node.id}" could not be verified by AST (no analyzed JS/TS source files).`,
          });
        }
      } else {
        const allExistingAnalyzed = analyzedSourceFiles === existingSourceFiles;
        for (const sym of node.symbols) {
          if (!nodeSymbols.has(sym)) {
            if (allExistingAnalyzed) {
              divergences.push({
                code: 'missing_symbol',
                severity: 'error',
                targetId: node.id,
                message: `Declared symbol "${sym}" was not found in AST scan for node "${node.id}".`,
              });
            } else {
              warnings.push({
                code: 'partial_symbol_verification',
                severity: 'warning',
                targetId: node.id,
                message: `Declared symbol "${sym}" was not found in analyzed JS/TS files of node "${node.id}" (other files were not AST-analyzed).`,
              });
            }
          }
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
      const check = edgeSatisfiedByScan(
        edge,
        fromNode.layer,
        toNode.layer,
        fromFiles,
        toFiles,
        input.scan
      );
      if (!check.matched) {
        const detail =
          check.foundRelations.length > 0
            ? `AST scan found only incompatible relation(s): ${check.foundRelations.join(', ')}.`
            : 'Not directly confirmed by current AST scan.';
        warnings.push({
          code: 'unverified_edge',
          severity: 'warning',
          targetId: edge.id,
          message: `Edge "${edge.from} -> ${edge.to}" (declared "${edge.relation}"): ${detail}`,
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
      let existingSourceFiles = 0;
      let analyzedSourceFiles = 0;

      for (const file of step.files) {
        const norm = normalizeFilePath(file);
        const d = input.fileDigests.get(norm);
        if (d !== undefined && d !== null) {
          existingSourceFiles += 1;
        } else if (!isPlanned) {
          divergences.push({
            code: 'missing_file',
            severity: 'error',
            targetId: `${wf.id}:${step.id}`,
            file: norm,
            message: `Workflow "${wf.id}" step "${step.id}" references missing file "${norm}".`,
          });
        }
        if (input.fileSymbols.has(norm)) {
          analyzedSourceFiles += 1;
          for (const sym of input.fileSymbols.get(norm)!) stepSymbols.add(sym);
        }
      }
      for (const file of step.tests) {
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
      }
      if (!isPlanned && step.files.length > 0 && step.symbols.length > 0) {
        if (analyzedSourceFiles === 0) {
          if (existingSourceFiles > 0) {
            warnings.push({
              code: 'unverified_symbols',
              severity: 'warning',
              targetId: `${wf.id}:${step.id}`,
              message: `Workflow "${wf.id}" step "${step.id}" symbols could not be verified by AST.`,
            });
          }
        } else {
          const allExistingAnalyzed = analyzedSourceFiles === existingSourceFiles;
          for (const sym of step.symbols) {
            if (!stepSymbols.has(sym)) {
              if (allExistingAnalyzed) {
                divergences.push({
                  code: 'missing_symbol',
                  severity: 'error',
                  targetId: `${wf.id}:${step.id}`,
                  message: `Workflow "${wf.id}" step "${step.id}" symbol "${sym}" not found in AST scan.`,
                });
              } else {
                warnings.push({
                  code: 'partial_symbol_verification',
                  severity: 'warning',
                  targetId: `${wf.id}:${step.id}`,
                  message: `Workflow "${wf.id}" step "${step.id}" symbol "${sym}" was not found in analyzed JS/TS files.`,
                });
              }
            }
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
 * Always preserves exact coordinates for pinned nodes,
 * applying deterministic ELK positions to newly added / unpinned nodes.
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
  existingFiles?: ReadonlySet<string>;
  activeContracts?: readonly {
    id: string;
    worktreeId: string;
    status: string;
    writes: readonly string[];
  }[];
  currentWorktreeId?: string;
  currentQualityStates?: ReadonlyMap<
    string,
    { state: 'planned' | 'stale' | 'blocked' | 'ready' | 'done'; runId: string | null }
  >;
}): ImpactAnalysis {
  const dirtySet = new Set(input.git.dirtyFiles.map(normalizeFilePath));
  const addedSet = new Set(input.git.addedFiles.map(normalizeFilePath));
  const modifiedSet = new Set(input.git.modifiedFiles.map(normalizeFilePath));
  const deletedSet = new Set(input.git.deletedFiles.map(normalizeFilePath));
  const allChanged = new Set([...dirtySet, ...addedSet, ...modifiedSet, ...deletedSet]);

  const knowledgeByPath = new Map(
    input.knowledgeNotes.filter((n) => n.visibility === 'project').map((n) => [n.path, n])
  );

  // Only truly active running contracts belonging to the current worktree count as active scope.
  const activeWrites: string[] = input.activeContracts
    ? input.activeContracts
        .filter(
          (c) =>
            c.status === 'running' &&
            (!input.currentWorktreeId || c.worktreeId === input.currentWorktreeId)
        )
        .flatMap((c) => [...c.writes])
    : [];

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
  const plannedModMap = new Map((input.proposal?.modifyNodes ?? []).map((m) => [m.id, m]));
  const plannedRemoveIds = new Set(input.proposal?.removeNodeIds ?? []);
  const plannedFiles = new Set<string>();
  for (const pn of input.proposal?.addNodes ?? []) {
    for (const f of pn.files) plannedFiles.add(normalizeFilePath(f));
  }
  for (const pm of input.proposal?.modifyNodes ?? []) {
    for (const f of pm.files ?? []) plannedFiles.add(normalizeFilePath(f));
  }

  const plannedImplemented: string[] = [];
  const plannedPartial: string[] = [];
  const plannedMissing: string[] = [];
  const plannedModified: string[] = [];
  const plannedRemoved: string[] = [];
  const unplannedAdditions: string[] = [];
  const unplannedModifications: string[] = [];
  const brokenReferences: string[] = [];
  const nodeStatuses: Record<string, NodeLiveStatus> = {};

  const fileExistsNow = (f: string): boolean => {
    if (deletedSet.has(f)) return false;
    if (input.existingFiles) return input.existingFiles.has(f);
    return addedSet.has(f) || modifiedSet.has(f);
  };

  const resolveQualityStatus = (
    specIds: readonly string[]
  ): { qualityStatus: NodeLiveStatus['qualityStatus']; qualityRunIds: string[] } => {
    let qualityStatus: NodeLiveStatus['qualityStatus'] = 'none';
    const qualityRunIds: string[] = [];
    for (const specId of specIds) {
      const liveState = input.currentQualityStates?.get(specId);
      if (liveState) {
        if (liveState.runId) qualityRunIds.push(liveState.runId);
        if (liveState.state === 'blocked') {
          qualityStatus = 'failed';
        } else if (liveState.state === 'stale') {
          if (qualityStatus !== 'failed') qualityStatus = 'stale';
        } else if (liveState.state === 'done' || liveState.state === 'ready') {
          if (qualityStatus === 'none') qualityStatus = 'passed';
        }
        continue;
      }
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
      } else if (input.currentWorktreeId && latest.worktreeId !== input.currentWorktreeId) {
        if (qualityStatus !== 'failed') qualityStatus = 'stale';
      } else if (qualityStatus === 'none') {
        qualityStatus = 'passed';
      }
    }
    return { qualityStatus, qualityRunIds };
  };

  for (const node of input.graph.nodes) {
    const files = node.files.map(normalizeFilePath);
    const hasDeleted = files.some((f) => deletedSet.has(f));
    const hasAdded = files.some((f) => addedSet.has(f));
    const hasModified = files.some((f) => modifiedSet.has(f) || dirtySet.has(f));
    const nodeDivs = divsByTarget.get(node.id) ?? [];
    const { qualityStatus, qualityRunIds } = resolveQualityStatus(node.specIds);

    let impactStatus: ImpactStatus = 'unchanged';
    let evidenceNote: string | undefined;
    if (plannedRemoveIds.has(node.id)) {
      const remainingCount = files.filter((f) => fileExistsNow(f)).length;
      if (files.length > 0 && remainingCount === 0) {
        impactStatus = 'planned_removed';
        plannedRemoved.push(node.id);
        evidenceNote = 'all_files_removed';
      } else {
        impactStatus = 'planned_missing';
        plannedMissing.push(node.id);
        evidenceNote = 'pending_removal';
      }
    } else if (
      hasDeleted ||
      nodeDivs.some((d) => d.code === 'missing_file' || d.code === 'missing_symbol')
    ) {
      impactStatus = 'broken_reference';
      brokenReferences.push(node.id);
    } else if (plannedAddIds.has(node.id)) {
      const presentCount = files.filter(fileExistsNow).length;
      const changedCount = files.filter((f) => addedSet.has(f) || modifiedSet.has(f)).length;
      if (files.length === 0 || presentCount === 0) {
        impactStatus = 'planned_missing';
        plannedMissing.push(node.id);
      } else if (presentCount < files.length) {
        impactStatus = 'planned_partial';
        plannedPartial.push(node.id);
        evidenceNote = 'partial_files_present';
      } else {
        impactStatus = 'planned_implemented';
        plannedImplemented.push(node.id);
        evidenceNote =
          qualityStatus === 'passed'
            ? 'verified_by_current_gate'
            : changedCount > 0
              ? 'present_in_worktree_unverified_by_gate'
              : 'already_present_at_baseline';
      }
    } else if (plannedModMap.has(node.id)) {
      const mod = plannedModMap.get(node.id)!;
      const targetFiles =
        mod.files && mod.files.length > 0 ? mod.files.map(normalizeFilePath) : files;
      const deletedTarget = targetFiles.some((f) => deletedSet.has(f));
      const changedTargets = targetFiles.filter(
        (f) => modifiedSet.has(f) || addedSet.has(f) || dirtySet.has(f)
      ).length;
      if (deletedTarget) {
        impactStatus = 'broken_reference';
        brokenReferences.push(node.id);
      } else if (targetFiles.length > 0 && changedTargets === targetFiles.length) {
        impactStatus = 'planned_modified';
        plannedModified.push(node.id);
        evidenceNote =
          qualityStatus === 'passed'
            ? 'verified_by_current_gate'
            : 'modified_in_worktree_unverified_by_gate';
      } else if (changedTargets > 0) {
        impactStatus = 'planned_partial';
        plannedPartial.push(node.id);
        evidenceNote = 'partial_files_modified';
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
      ...(evidenceNote ? { evidenceNote } : {}),
    };
  }

  // Classify planned proposal nodes not yet present in committed graph.
  for (const pn of input.proposal?.addNodes ?? []) {
    if (nodeStatuses[pn.id]) continue;
    const files = pn.files.map(normalizeFilePath);
    const presentCount = files.filter(fileExistsNow).length;
    const changedCount = files.filter((f) => addedSet.has(f) || modifiedSet.has(f)).length;
    const { qualityStatus, qualityRunIds } = resolveQualityStatus(pn.specIds);
    let impactStatus: ImpactStatus = 'planned_missing';
    let evidenceNote: string | undefined;
    if (files.length === 0 || presentCount === 0) {
      impactStatus = 'planned_missing';
      plannedMissing.push(pn.id);
    } else if (presentCount < files.length) {
      impactStatus = 'planned_partial';
      plannedPartial.push(pn.id);
      evidenceNote = 'partial_files_present';
    } else {
      impactStatus = 'planned_implemented';
      plannedImplemented.push(pn.id);
      evidenceNote =
        qualityStatus === 'passed'
          ? 'verified_by_current_gate'
          : changedCount > 0
            ? 'present_in_worktree_unverified_by_gate'
            : 'already_present_at_baseline';
    }
    nodeStatuses[pn.id] = {
      nodeId: pn.id,
      impactStatus,
      modifiedInWorktree: changedCount > 0,
      qualityStatus,
      qualityRunIds,
      inActiveContractScope: files.some((f) =>
        activeWrites.some((pattern) => globMatches(pattern, f))
      ),
      divergences: [],
      knowledgeLinks: [],
      ...(evidenceNote ? { evidenceNote } : {}),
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
    baselineValid: input.git.baselineValid,
    ...(input.git.baselineWarning ? { baselineWarning: input.git.baselineWarning } : {}),
    proposalId: input.proposal?.id ?? null,
    dirtyFiles: [...dirtySet].sort(),
    addedFiles: [...addedSet].sort(),
    modifiedFiles: [...modifiedSet].sort(),
    deletedFiles: [...deletedSet].sort(),
    renamedFiles: input.git.renamedFiles,
    plannedImplemented: [...new Set(plannedImplemented)].sort(),
    plannedPartial: [...new Set(plannedPartial)].sort(),
    plannedMissing: [...new Set(plannedMissing)].sort(),
    plannedModified: [...new Set(plannedModified)].sort(),
    plannedRemoved: [...new Set(plannedRemoved)].sort(),
    unplannedAdditions: [...new Set(unplannedAdditions)].sort(),
    unplannedModifications: [...new Set(unplannedModifications)].sort(),
    brokenReferences: [...new Set(brokenReferences)].sort(),
    impactedWorkflowIds: impactedWorkflowIds.sort(),
    nodeStatuses,
  };
}
