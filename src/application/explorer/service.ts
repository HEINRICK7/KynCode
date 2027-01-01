// Pure application service for Project Explorer (v0.12.0).
// Zero Node.js APIs, zero React, zero elkjs. Imports only from domain/ and application/.
import {
  validateArchGraph,
  validateArchLayout,
  validateArchProposal,
  validateArchWorkflowsDocument,
  validateWorkflow,
  type ArchGraph,
  type ArchLayout,
  type ArchProposal,
  type ArchScanResult,
  type ArchWorkflow,
  type ArchWorkflowsDocument,
  type ExplorerKnowledgeNoteSummary,
  type ExplorerSnapshot,
  type GitWorktreeDiff,
  type LayoutNodePosition,
} from '../../domain/explorer/model.js';
import {
  computeImpact,
  mergeLayoutPreservingPinned,
  verifyArchGraph,
  verifyWorkflows,
} from '../../domain/explorer/verify.js';
import { allPassed } from '../../domain/quality/model.js';
import type { ControlService } from '../control/service.js';
import type { HarnessService } from '../harness/service.js';
import type { IntelligenceService } from '../intelligence/service.js';
import type { KnowledgeService } from '../knowledge/service.js';
import type { QualityService } from '../quality/service.js';
import type { RuntimeService } from '../runtime/service.js';

export interface ProjectScannerPort {
  scan(): Promise<ArchScanResult>;
  fileDigests(paths: readonly string[]): Promise<Map<string, string | null>>;
  fileSymbols(paths: readonly string[]): Promise<Map<string, Set<string>>>;
}

export interface ExplorerStorePort {
  loadGraph(): Promise<ArchGraph | null>;
  saveGraph(graph: ArchGraph): Promise<void>;
  loadWorkflows(): Promise<ArchWorkflowsDocument | null>;
  saveWorkflows(doc: ArchWorkflowsDocument): Promise<void>;
  loadLayout(): Promise<ArchLayout | null>;
  saveLayout(layout: ArchLayout): Promise<void>;
  listProposals(): Promise<ArchProposal[]>;
  loadProposal(id: string): Promise<ArchProposal | null>;
  saveProposal(proposal: ArchProposal): Promise<void>;
}

export interface GitImpactPort {
  inspect(baselineCommit?: string): Promise<GitWorktreeDiff>;
}

export interface LayoutEnginePort {
  layoutGraph(
    nodes: readonly { id: string; width?: number; height?: number }[],
    edges: readonly { id: string; from: string; to: string }[],
    direction: 'RIGHT' | 'DOWN'
  ): Promise<Record<string, { x: number; y: number }>>;
}

export interface ExplorerLiveSources {
  control: Pick<ControlService, 'report' | 'auditHistory'>;
  runtime: Pick<RuntimeService, 'report'>;
  quality: Pick<QualityService, 'auditHistory'>;
  harness: Pick<HarnessService, 'list'>;
  knowledge: Pick<KnowledgeService, 'snapshotForIntelligence'>;
  intelligence: Pick<IntelligenceService, 'correlate'>;
}

export interface ExplorerAutonomousPort {
  snapshot(): Promise<NonNullable<ExplorerSnapshot['autonomous']>>;
}

export class ExplorerService {
  constructor(
    private readonly projectName: string,
    private readonly scanner: ProjectScannerPort,
    private readonly store: ExplorerStorePort,
    private readonly gitImpact: GitImpactPort,
    private readonly layoutEngine: LayoutEnginePort,
    private readonly live: ExplorerLiveSources,
    private readonly now: () => string,
    private readonly autonomousPort?: ExplorerAutonomousPort
  ) {}

  async scan(): Promise<ArchScanResult> {
    return this.scanner.scan();
  }

  private async collectAllKnowledge(): Promise<{
    vaultInitialized: boolean;
    privateNotesOmitted: number;
    notes: ExplorerKnowledgeNoteSummary[];
  }> {
    try {
      const snap = await this.live.knowledge.snapshotForIntelligence();
      return {
        vaultInitialized: snap.vaultInitialized,
        privateNotesOmitted: snap.privateNotesOmitted,
        notes: snap.notes
          .filter((n) => n.visibility === 'project')
          .map((n) => ({
            path: n.path,
            noteId: n.noteId,
            title: n.title,
            type: n.type,
            reviewStatus: n.reviewStatus,
            visibility: n.visibility,
            sha256: n.sha256,
            ...(n.content !== undefined ? { excerpt: n.content.slice(0, 320) } : {}),
          })),
      };
    } catch {
      return { vaultInitialized: false, privateNotesOmitted: 0, notes: [] };
    }
  }

  async applyGraph(raw: unknown) {
    const graph = validateArchGraph({
      ...(raw as Record<string, unknown>),
      updatedAt:
        raw && typeof raw === 'object' && 'updatedAt' in raw
          ? (raw as Record<string, unknown>).updatedAt
          : this.now(),
    });
    const checkPaths = [
      ...new Set(
        graph.nodes
          .filter((n) => n.verificationState === 'verified_code')
          .flatMap((n) => [...n.files, ...n.evidence.map((e) => e.file ?? '')].filter(Boolean))
      ),
    ];
    if (checkPaths.length > 0) {
      const digests = await this.scanner.fileDigests(checkPaths);
      const missing = checkPaths.filter((p) => !digests.get(p));
      if (missing.length > 0) {
        throw new Error(
          `Cannot apply arch.graph.json: verified_code files do not exist: ${missing.slice(0, 10).join(', ')}`
        );
      }
    }
    await this.store.saveGraph(graph);

    // Compute deterministic ELK layout for new/unpinned nodes while strictly preserving pinned coordinates.
    const elkPos = await this.layoutEngine.layoutGraph(
      graph.nodes.map((n) => ({ id: n.id, width: 220, height: 84 })),
      graph.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
      'DOWN'
    );
    const existingLayout = await this.store.loadLayout();
    const mergedArch = mergeLayoutPreservingPinned(
      existingLayout,
      'architecture',
      elkPos,
      graph.nodes.map((n) => n.id)
    );
    const nextLayout: ArchLayout = {
      schemaVersion: 1,
      updatedAt: this.now(),
      views: {
        ...(existingLayout?.views ?? {}),
        architecture: {
          nodes: mergedArch,
          ...(existingLayout?.views.architecture?.viewport
            ? { viewport: existingLayout.views.architecture.viewport }
            : {}),
        },
      },
    };
    await this.store.saveLayout(nextLayout);
    return {
      applied: true as const,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      domains: graph.domains.length,
      pinnedPreserved: Object.values(mergedArch).filter((p) => p.pinned).length,
      graph,
    };
  }

  async verifyGraph() {
    const graph = await this.store.loadGraph();
    if (!graph) {
      throw new Error('No .kyncode/arch.graph.json found. Run kyn arch scan and kyn arch apply.');
    }
    const [scan, knowledge] = await Promise.all([this.scanner.scan(), this.collectAllKnowledge()]);
    const allPaths = [
      ...new Set(
        graph.nodes.flatMap((n) => [
          ...n.files,
          ...n.tests,
          ...n.evidence.map((e) => e.file ?? '').filter(Boolean),
        ])
      ),
    ];
    const [fileDigests, fileSymbols] = await Promise.all([
      this.scanner.fileDigests(allPaths),
      this.scanner.fileSymbols(allPaths),
    ]);
    return verifyArchGraph({
      graph,
      scan,
      fileDigests,
      fileSymbols,
      knowledgeNotes: knowledge.notes,
      now: this.now(),
    });
  }

  async listWorkflows() {
    const doc = await this.store.loadWorkflows();
    return {
      schemaVersion: 1 as const,
      project: doc?.project ?? this.projectName,
      workflows: (doc?.workflows ?? []).map((w) => ({
        id: w.id,
        name: w.name,
        category: w.category,
        status: w.status,
        steps: w.steps.length,
        transitions: w.transitions.length,
        summary: w.summary,
      })),
    };
  }

  async showWorkflow(id: string, mode: 'business' | 'technical' | 'all' = 'all') {
    const doc = await this.store.loadWorkflows();
    const wf = doc?.workflows.find((w) => w.id === id);
    if (!wf) throw new Error(`Workflow "${id}" not found in .kyncode/arch.workflows.json.`);
    const check = await this.verifyWorkflows(id);
    if (mode === 'business') {
      return {
        id: wf.id,
        name: wf.name,
        category: wf.category,
        status: wf.status,
        summary: wf.summary.business,
        steps: wf.steps.map((s) => ({
          id: s.id,
          label: s.label,
          kind: s.kind,
          explanation: s.businessExplanation,
          businessRules: s.businessRules,
          evidenceLevel: s.evidenceLevel,
        })),
        transitions: wf.transitions.map((t) => ({
          from: t.from,
          to: t.to,
          outcome: t.outcome,
          label: t.label,
        })),
        verification: check,
      };
    }
    if (mode === 'technical') {
      return {
        id: wf.id,
        name: wf.name,
        category: wf.category,
        status: wf.status,
        summary: wf.summary.technical,
        steps: wf.steps.map((s) => ({
          id: s.id,
          label: s.label,
          kind: s.kind,
          explanation: s.technicalExplanation,
          nodeId: s.nodeId,
          inputs: s.inputs,
          outputs: s.outputs,
          files: s.files,
          symbols: s.symbols,
          tests: s.tests,
          evidenceLevel: s.evidenceLevel,
          evidence: s.evidence,
        })),
        transitions: wf.transitions,
        verification: check,
      };
    }
    return { workflow: wf, verification: check };
  }

  async applyWorkflow(raw: unknown) {
    const wf = validateWorkflow(raw);
    const graph = await this.store.loadGraph();
    if (graph) {
      const nodeIds = new Set(graph.nodes.map((n) => n.id));
      for (const s of wf.steps) {
        if (s.nodeId && !nodeIds.has(s.nodeId)) {
          throw new Error(
            `Workflow "${wf.id}" step "${s.id}" references unknown architecture node "${s.nodeId}".`
          );
        }
      }
    }
    const existingDoc = await this.store.loadWorkflows();
    const nextList: ArchWorkflow[] = [...(existingDoc?.workflows ?? [])];
    const idx = nextList.findIndex((w) => w.id === wf.id);
    if (idx >= 0) nextList[idx] = wf;
    else nextList.push(wf);
    nextList.sort((a, b) => a.id.localeCompare(b.id));
    const doc = validateArchWorkflowsDocument({
      schemaVersion: 1,
      project: existingDoc?.project ?? graph?.project ?? this.projectName,
      updatedAt: this.now(),
      workflows: nextList,
    });
    await this.store.saveWorkflows(doc);

    // Update layout for this workflow preserving any pinned step positions.
    const viewKey = `workflow:${wf.id}`;
    const elkPos = await this.layoutEngine.layoutGraph(
      wf.steps.map((s) => ({ id: s.id, width: 220, height: 84 })),
      wf.transitions.map((t) => ({ id: t.id, from: t.from, to: t.to })),
      'RIGHT'
    );
    const existingLayout = await this.store.loadLayout();
    const mergedView = mergeLayoutPreservingPinned(
      existingLayout,
      viewKey,
      elkPos,
      wf.steps.map((s) => s.id)
    );
    await this.store.saveLayout({
      schemaVersion: 1,
      updatedAt: this.now(),
      views: {
        ...(existingLayout?.views ?? {}),
        [viewKey]: {
          nodes: mergedView,
          ...(existingLayout?.views[viewKey]?.viewport
            ? { viewport: existingLayout.views[viewKey].viewport }
            : {}),
        },
      },
    });
    return {
      applied: true as const,
      workflowId: wf.id,
      updated: idx >= 0,
      steps: wf.steps.length,
      transitions: wf.transitions.length,
      pinnedPreserved: Object.values(mergedView).filter((p) => p.pinned).length,
    };
  }

  async verifyWorkflows(workflowId?: string) {
    const [doc, graph] = await Promise.all([this.store.loadWorkflows(), this.store.loadGraph()]);
    const allWorkflows = doc?.workflows ?? [];
    const selected =
      workflowId !== undefined ? allWorkflows.filter((w) => w.id === workflowId) : allWorkflows;
    if (workflowId !== undefined && selected.length === 0) {
      throw new Error(`Workflow "${workflowId}" not found.`);
    }
    const allPaths = [
      ...new Set(
        selected.flatMap((w) =>
          w.steps.flatMap((s) => [
            ...s.files,
            ...s.tests,
            ...s.evidence.map((e) => e.file ?? '').filter(Boolean),
          ])
        )
      ),
    ];
    const [fileDigests, fileSymbols] = await Promise.all([
      this.scanner.fileDigests(allPaths),
      this.scanner.fileSymbols(allPaths),
    ]);
    return verifyWorkflows({
      workflows: selected,
      graph,
      fileDigests,
      fileSymbols,
      now: this.now(),
    });
  }

  async listProposals() {
    return this.store.listProposals();
  }

  async showProposal(id: string) {
    const proposal = await this.store.loadProposal(id);
    if (!proposal) throw new Error(`Architecture proposal "${id}" not found.`);
    return proposal;
  }

  async applyProposal(raw: unknown) {
    const candidate =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? {
            ...(raw as Record<string, unknown>),
            createdAt: (raw as Record<string, unknown>).createdAt ?? this.now(),
            status: 'planned',
          }
        : raw;
    const proposal = validateArchProposal(candidate);
    await this.store.saveProposal(proposal);
    return {
      saved: true as const,
      status: 'planned' as const,
      proposalId: proposal.id,
      addNodes: proposal.addNodes.length,
      modifyNodes: proposal.modifyNodes.length,
      removeNodeIds: proposal.removeNodeIds.length,
    };
  }

  async saveLayout(raw: unknown) {
    const incoming = validateArchLayout({
      ...(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}),
      updatedAt: this.now(),
    });
    const existing = await this.store.loadLayout();
    const views: ArchLayout['views'] = { ...(existing?.views ?? {}) };
    for (const [viewKey, view] of Object.entries(incoming.views)) {
      views[viewKey] = {
        nodes: {
          ...(existing?.views[viewKey]?.nodes ?? {}),
          ...view.nodes,
        },
        ...(view.viewport
          ? { viewport: view.viewport }
          : existing?.views[viewKey]?.viewport
            ? { viewport: existing.views[viewKey].viewport }
            : {}),
      };
    }
    const merged: ArchLayout = { schemaVersion: 1, updatedAt: this.now(), views };
    await this.store.saveLayout(merged);
    return { saved: true as const, views: Object.keys(views).sort() };
  }

  async buildSnapshot(options?: {
    liveMode?: boolean;
    proposalId?: string;
    baselineCommit?: string;
  }): Promise<ExplorerSnapshot> {
    const [
      committedGraph,
      workflowsDoc,
      existingLayout,
      proposals,
      scan,
      controlReport,
      controlHistory,
      runtimeReport,
      qualityHistory,
      harnessList,
      knowledge,
    ] = await Promise.all([
      this.store.loadGraph(),
      this.store.loadWorkflows(),
      this.store.loadLayout(),
      this.store.listProposals(),
      this.scanner.scan(),
      this.live.control.report(),
      this.live.control.auditHistory(),
      this.live.runtime.report(),
      this.live.quality.auditHistory(),
      this.live.harness.list(),
      this.collectAllKnowledge(),
    ]);

    const graph = committedGraph ?? scan.suggestedGraph;
    const graphSource: ExplorerSnapshot['graphSource'] = committedGraph
      ? 'committed'
      : 'scanner_preview';
    const workflows = workflowsDoc?.workflows ?? [];
    const selectedProposal =
      options?.proposalId !== undefined
        ? (proposals.find((p) => p.id === options.proposalId) ?? null)
        : (proposals[0] ?? null);

    const activeBaseline =
      options?.baselineCommit ??
      selectedProposal?.baselineCommit ??
      controlHistory.contracts[0]?.baseline;
    const git = await this.gitImpact.inspect(activeBaseline);

    const allPaths = [
      ...new Set([
        ...graph.nodes.flatMap((n) => [
          ...n.files,
          ...n.tests,
          ...n.evidence.map((e) => e.file ?? '').filter(Boolean),
        ]),
        ...workflows.flatMap((w) =>
          w.steps.flatMap((s) => [
            ...s.files,
            ...s.tests,
            ...s.evidence.map((e) => e.file ?? '').filter(Boolean),
          ])
        ),
      ]),
    ];
    const [fileDigests, fileSymbols] = await Promise.all([
      this.scanner.fileDigests(allPaths),
      this.scanner.fileSymbols(allPaths),
    ]);

    const archVerify = verifyArchGraph({
      graph,
      scan,
      fileDigests,
      fileSymbols,
      knowledgeNotes: knowledge.notes,
      now: this.now(),
    });
    const workflowVerify = verifyWorkflows({
      workflows,
      graph,
      fileDigests,
      fileSymbols,
      now: this.now(),
    });

    // Compute deterministic ELK layouts for architecture, planned previews and each workflow.
    const elkLayouts: ExplorerSnapshot['elkLayouts'] = {};
    const effectiveLayouts: Record<string, Record<string, LayoutNodePosition>> = {};

    elkLayouts.architecture = await this.layoutEngine.layoutGraph(
      graph.nodes.map((n) => ({ id: n.id, width: 224, height: 86 })),
      graph.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
      'DOWN'
    );
    effectiveLayouts.architecture = mergeLayoutPreservingPinned(
      existingLayout,
      'architecture',
      elkLayouts.architecture,
      graph.nodes.map((n) => n.id)
    );

    for (const wf of workflows) {
      const viewKey = `workflow:${wf.id}`;
      elkLayouts[viewKey] = await this.layoutEngine.layoutGraph(
        wf.steps.map((s) => ({ id: s.id, width: 224, height: 86 })),
        wf.transitions.map((t) => ({ id: t.id, from: t.from, to: t.to })),
        'RIGHT'
      );
      effectiveLayouts[viewKey] = mergeLayoutPreservingPinned(
        existingLayout,
        viewKey,
        elkLayouts[viewKey],
        wf.steps.map((s) => s.id)
      );
    }

    for (const p of proposals) {
      const viewKey = `proposal:${p.id}`;
      const existingIds = new Set(graph.nodes.map((n) => n.id));
      const pNodes = [
        ...graph.nodes.filter(
          (n) =>
            p.modifyNodes.some((m) => m.id === n.id) ||
            p.removeNodeIds.includes(n.id) ||
            p.addEdges.some((e) => e.from === n.id || e.to === n.id)
        ),
        ...p.addNodes.filter((n) => !existingIds.has(n.id)),
      ];
      const pNodeIds = new Set(pNodes.map((n) => n.id));
      const pEdges = p.addEdges.filter((e) => pNodeIds.has(e.from) && pNodeIds.has(e.to));
      elkLayouts[viewKey] = await this.layoutEngine.layoutGraph(
        pNodes.map((n) => ({ id: n.id, width: 224, height: 86 })),
        pEdges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
        'RIGHT'
      );
      effectiveLayouts[viewKey] = mergeLayoutPreservingPinned(
        existingLayout,
        viewKey,
        elkLayouts[viewKey],
        pNodes.map((n) => n.id)
      );
    }

    const impact = computeImpact({
      graph,
      workflows,
      proposal: selectedProposal,
      git,
      runs: qualityHistory.runs,
      contracts: controlHistory.contracts,
      archVerify,
      knowledgeNotes: knowledge.notes,
      now: this.now(),
    });

    let intelligence: ExplorerSnapshot['intelligence'] = { patterns: [], metrics: null };
    try {
      const corr = await this.live.intelligence.correlate();
      intelligence = {
        patterns: corr.patterns.map((p) => ({
          patternId: p.patternId,
          kind: p.kind,
          workflow: p.workflow,
          target: p.target,
          occurrences: p.occurrences,
          recommendation: p.recommendation,
        })),
        metrics: corr.metrics,
      };
    } catch {
      intelligence = { patterns: [], metrics: null };
    }

    const validRuns = qualityHistory.runs.filter((r) => r.invalidReason === null);
    const passedRuns = validRuns.filter((r) => allPassed(r)).length;
    const failedRuns = validRuns.filter((r) => !allPassed(r)).length;
    const invalidatedRuns = qualityHistory.runs.filter((r) => r.invalidReason !== null).length;

    let autonomous: ExplorerSnapshot['autonomous'];
    if (this.autonomousPort) {
      try {
        autonomous = await this.autonomousPort.snapshot();
      } catch {
        autonomous = undefined;
      }
    }

    return {
      schemaVersion: 1,
      generatedAt: this.now(),
      project: graph.project,
      liveMode: Boolean(options?.liveMode),
      graphSource,
      authority: 'none',
      graph,
      workflows,
      proposals,
      layout: existingLayout ?? { schemaVersion: 1, updatedAt: this.now(), views: {} },
      elkLayouts,
      effectiveLayouts,
      impact,
      archVerify,
      workflowVerify,
      stacks: scan.stacks,
      manifests: scan.manifests,
      control: controlReport,
      runtime: runtimeReport,
      quality: {
        specs: qualityHistory.specs.length,
        runs: qualityHistory.runs.length,
        passed: passedRuns,
        failed: failedRuns,
        invalidated: invalidatedRuns,
        recentRuns: qualityHistory.runs
          .slice()
          .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
          .slice(0, 20)
          .map((r) => ({
            id: r.id,
            specId: r.specId,
            finishedAt: r.finishedAt,
            passed: r.invalidReason === null && allPassed(r),
            invalidReason: r.invalidReason,
          })),
      },
      harness: harnessList.slice(0, 20).map((h) => ({
        runId: h.runId,
        workflow: h.workflow,
        agent: h.agent,
        status: h.status,
        effectiveStatus: h.effectiveStatus,
        attempt: h.attempt,
      })),
      knowledge,
      intelligence,
      ...(autonomous ? { autonomous } : {}),
    };
  }
}
