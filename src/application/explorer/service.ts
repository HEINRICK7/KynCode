// Pure application service for Project Explorer (v0.12.1).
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
  type ImpactAnalysis,
  type LayoutNodePosition,
} from '../../domain/explorer/model.js';
import {
  computeImpact,
  mergeLayoutPreservingPinned,
  projectProposalGraph,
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
  quality: Pick<QualityService, 'auditHistory'> & Partial<Pick<QualityService, 'status'>>;
  harness: Pick<HarnessService, 'list'>;
  knowledge: Pick<KnowledgeService, 'snapshotForIntelligence'>;
  intelligence: Pick<IntelligenceService, 'correlate'>;
}

function isFullScanOutput(
  raw: unknown
): raw is { scannerIsProposal: true; suggestedGraph: unknown } {
  return Boolean(
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    'scannerIsProposal' in raw &&
    (raw as Record<string, unknown>).scannerIsProposal === true &&
    'suggestedGraph' in raw
  );
}

function layoutCacheKey(
  nodes: readonly { id: string }[],
  edges: readonly { id: string; from: string; to: string }[],
  direction: 'RIGHT' | 'DOWN'
): string {
  const nKey = nodes
    .map((n) => n.id)
    .sort()
    .join('|');
  const eKey = edges
    .map((e) => `${e.id}:${e.from}>${e.to}`)
    .sort()
    .join('|');
  return `${direction}::${nKey}::${eKey}`;
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/[\r\n\t]+/g, ' ').slice(0, 240);
}

export interface ExplorerAutonomousPort {
  snapshot(): Promise<NonNullable<ExplorerSnapshot['autonomous']>>;
}

export class ExplorerService {
  private readonly elkCache = new Map<string, Record<string, { x: number; y: number }>>();
  private lastCleanLiveSnapshot: { key: string; snapshot: ExplorerSnapshot } | null = null;

  constructor(
    private readonly projectName: string,
    private readonly scanner: ProjectScannerPort,
    private readonly store: ExplorerStorePort,
    private readonly gitImpact: GitImpactPort,
    private readonly layoutEngine: LayoutEnginePort,
    private readonly live: ExplorerLiveSources,
    private readonly now: () => string,
    private readonly currentWorktreeId?: string,
    private readonly autonomousPort?: ExplorerAutonomousPort
  ) {}

  private async cachedLayout(
    nodes: readonly { id: string; width?: number; height?: number }[],
    edges: readonly { id: string; from: string; to: string }[],
    direction: 'RIGHT' | 'DOWN'
  ): Promise<Record<string, { x: number; y: number }>> {
    const key = layoutCacheKey(nodes, edges, direction);
    const hit = this.elkCache.get(key);
    if (hit) return hit;
    const computed = await this.layoutEngine.layoutGraph(nodes, edges, direction);
    if (this.elkCache.size > 64) this.elkCache.clear();
    this.elkCache.set(key, computed);
    return computed;
  }

  async scan(): Promise<ArchScanResult> {
    return this.scanner.scan();
  }

  private async collectAllKnowledge(): Promise<{
    vaultInitialized: boolean;
    privateNotesOmitted: number;
    error?: string;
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
    } catch (err) {
      return {
        vaultInitialized: false,
        privateNotesOmitted: 0,
        error: `Falha ao ler vault de conhecimento: ${sanitizeErrorMessage(err)}`,
        notes: [],
      };
    }
  }

  async applyGraph(raw: unknown, options?: { fromScan?: boolean }) {
    let payload: unknown = raw;
    if (isFullScanOutput(raw)) {
      if (!options?.fromScan) {
        throw new Error(
          'Input appears to be the full output of "kyn arch scan". Review and extract ".suggestedGraph", or re-run with --from-scan.'
        );
      }
      payload = raw.suggestedGraph;
    }
    const graph = validateArchGraph({
      ...(payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {}),
      updatedAt:
        payload && typeof payload === 'object' && !Array.isArray(payload) && 'updatedAt' in payload
          ? (payload as Record<string, unknown>).updatedAt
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

    // Compute and validate layout BEFORE saving graph so a layout failure never leaves partial state.
    const elkPos = await this.cachedLayout(
      graph.nodes.map((n) => ({ id: n.id, width: 224, height: 112 })),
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
    const nextLayout: ArchLayout = validateArchLayout({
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
    });

    await this.store.saveGraph(graph);
    await this.store.saveLayout(nextLayout);
    this.lastCleanLiveSnapshot = null;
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

    // Compute and validate layout BEFORE saving workflows so layout errors cannot leave stale state.
    const viewKey = `workflow:${wf.id}`;
    const elkPos = await this.cachedLayout(
      wf.steps.map((s) => ({ id: s.id, width: 224, height: 112 })),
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
    const nextLayout: ArchLayout = validateArchLayout({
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

    await this.store.saveWorkflows(doc);
    await this.store.saveLayout(nextLayout);
    this.lastCleanLiveSnapshot = null;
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
    this.lastCleanLiveSnapshot = null;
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
    this.lastCleanLiveSnapshot = null;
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
      this.live.control.report(),
      this.live.control.auditHistory(),
      this.live.runtime.report(),
      this.live.quality.auditHistory(),
      this.live.harness.list(),
      this.collectAllKnowledge(),
    ]);

    const workflows = workflowsDoc?.workflows ?? [];
    const selectedProposal =
      options?.proposalId !== undefined
        ? (proposals.find((p) => p.id === options.proposalId) ?? null)
        : (proposals[0] ?? null);
    const defaultBaseline =
      options?.baselineCommit ??
      selectedProposal?.baselineCommit ??
      controlHistory.contracts[0]?.baseline;

    // Inspect Git once per distinct baseline across all proposals.
    const uniqueBaselines = new Set<string | undefined>([defaultBaseline]);
    for (const p of proposals)
      uniqueBaselines.add(
        options?.baselineCommit ?? p.baselineCommit ?? controlHistory.contracts[0]?.baseline
      );
    const gitByBaseline = new Map<string, GitWorktreeDiff>();
    for (const bl of uniqueBaselines) {
      const key = bl ?? '__HEAD__';
      if (!gitByBaseline.has(key)) {
        gitByBaseline.set(key, await this.gitImpact.inspect(bl));
      }
    }
    const defaultGit = gitByBaseline.get(defaultBaseline ?? '__HEAD__')!;

    // Return cached clean snapshot during --serve polling when nothing changed.
    if (options?.liveMode && defaultGit.dirtyFiles.length === 0) {
      const cacheKey = JSON.stringify({
        p: options.proposalId ?? null,
        b: defaultGit.baselineCommit,
        h: defaultGit.headCommit,
        gu: committedGraph?.updatedAt ?? null,
        wu: workflowsDoc?.updatedAt ?? null,
        lu: existingLayout?.updatedAt ?? null,
        pr: proposals.map((x) => `${x.id}:${x.createdAt}`),
        qc: qualityHistory.runs.length,
        cc: controlHistory.contracts.length,
        kc: `${knowledge.vaultInitialized}:${knowledge.notes.length}:${knowledge.error ?? ''}`,
      });
      if (this.lastCleanLiveSnapshot && this.lastCleanLiveSnapshot.key === cacheKey) {
        return { ...this.lastCleanLiveSnapshot.snapshot, generatedAt: this.now() };
      }
    }

    const scan = await this.scanner.scan();
    const graph = committedGraph ?? scan.suggestedGraph;
    const graphSource: ExplorerSnapshot['graphSource'] = committedGraph
      ? 'committed'
      : 'scanner_preview';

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
        ...proposals.flatMap((p) => [
          ...p.addNodes.flatMap((n) => [...n.files, ...n.tests]),
          ...p.modifyNodes.flatMap((m) => m.files ?? []),
        ]),
      ]),
    ];
    const [fileDigests, fileSymbols] = await Promise.all([
      this.scanner.fileDigests(allPaths),
      this.scanner.fileSymbols(allPaths),
    ]);
    const existingFiles = new Set<string>();
    for (const [f, d] of fileDigests.entries()) {
      if (d !== null && d !== undefined) existingFiles.add(f);
    }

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

    // Resolve live quality status per specId referenced by graph nodes or proposals.
    const currentQualityStates = new Map<
      string,
      { state: 'planned' | 'stale' | 'blocked' | 'ready' | 'done'; runId: string | null }
    >();
    if (typeof this.live.quality.status === 'function') {
      const specIds = [
        ...new Set([
          ...graph.nodes.flatMap((n) => n.specIds),
          ...proposals.flatMap((p) => p.addNodes.flatMap((n) => n.specIds)),
        ]),
      ];
      for (const specId of specIds) {
        try {
          const st = await this.live.quality.status(specId);
          currentQualityStates.set(specId, { state: st.state, runId: st.run?.id ?? null });
        } catch {
          // Spec may not exist in this local clone; fall back to historical run check.
        }
      }
    }

    // Build active contracts strictly from running contracts in the current worktree.
    const contractStatusById = new Map(
      controlReport.contracts.map((c) => [c.id, { status: c.status, worktreeId: c.worktreeId }])
    );
    const activeContracts = controlHistory.contracts.map((c) => ({
      id: c.id,
      worktreeId: contractStatusById.get(c.id)?.worktreeId ?? c.worktreeId,
      status: contractStatusById.get(c.id)?.status ?? 'unavailable',
      writes: c.policy.writes,
    }));

    // Compute deterministic ELK layouts for architecture, workflows and all proposal projections.
    const elkLayouts: ExplorerSnapshot['elkLayouts'] = {};
    const effectiveLayouts: Record<string, Record<string, LayoutNodePosition>> = {};

    elkLayouts.architecture = await this.cachedLayout(
      graph.nodes.map((n) => ({ id: n.id, width: 224, height: 112 })),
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
      elkLayouts[viewKey] = await this.cachedLayout(
        wf.steps.map((s) => ({ id: s.id, width: 224, height: 112 })),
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

    const proposalImpacts: Record<string, ImpactAnalysis> = {};
    for (const p of proposals) {
      const deltaProj = projectProposalGraph(graph, p, 'delta');
      const deltaKey = `proposal:${p.id}`;
      elkLayouts[deltaKey] = await this.cachedLayout(
        deltaProj.nodes.map((n) => ({ id: n.id, width: 224, height: 112 })),
        deltaProj.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
        'RIGHT'
      );
      effectiveLayouts[deltaKey] = mergeLayoutPreservingPinned(
        existingLayout,
        deltaKey,
        elkLayouts[deltaKey],
        deltaProj.nodes.map((n) => n.id)
      );

      const afterProj = projectProposalGraph(graph, p, 'after');
      const afterKey = `proposal-after:${p.id}`;
      elkLayouts[afterKey] = await this.cachedLayout(
        afterProj.nodes.map((n) => ({ id: n.id, width: 224, height: 112 })),
        afterProj.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
        'DOWN'
      );
      effectiveLayouts[afterKey] = mergeLayoutPreservingPinned(
        existingLayout,
        afterKey,
        elkLayouts[afterKey],
        afterProj.nodes.map((n) => n.id)
      );

      const compareProj = projectProposalGraph(graph, p, 'compare');
      const compareKey = `proposal-compare:${p.id}`;
      elkLayouts[compareKey] = await this.cachedLayout(
        compareProj.nodes.map((n) => ({ id: n.id, width: 224, height: 112 })),
        compareProj.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
        'DOWN'
      );
      effectiveLayouts[compareKey] = mergeLayoutPreservingPinned(
        existingLayout,
        compareKey,
        elkLayouts[compareKey],
        compareProj.nodes.map((n) => n.id)
      );

      const pBaseline =
        options?.baselineCommit ?? p.baselineCommit ?? controlHistory.contracts[0]?.baseline;
      const pGit = gitByBaseline.get(pBaseline ?? '__HEAD__') ?? defaultGit;
      proposalImpacts[p.id] = computeImpact({
        graph,
        workflows,
        proposal: p,
        git: pGit,
        runs: qualityHistory.runs,
        contracts: controlHistory.contracts,
        archVerify,
        knowledgeNotes: knowledge.notes,
        now: this.now(),
        existingFiles,
        activeContracts,
        currentWorktreeId: this.currentWorktreeId,
        currentQualityStates,
      });
    }

    const impact = selectedProposal
      ? proposalImpacts[selectedProposal.id]
      : computeImpact({
          graph,
          workflows,
          proposal: null,
          git: defaultGit,
          runs: qualityHistory.runs,
          contracts: controlHistory.contracts,
          archVerify,
          knowledgeNotes: knowledge.notes,
          now: this.now(),
          existingFiles,
          activeContracts,
          currentWorktreeId: this.currentWorktreeId,
          currentQualityStates,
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
    } catch (err) {
      intelligence = {
        error: `Falha ao correlacionar evidências: ${sanitizeErrorMessage(err)}`,
        patterns: [],
        metrics: null,
      };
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

    const snapshot: ExplorerSnapshot = {
      schemaVersion: 1,
      generatedAt: this.now(),
      project: graph.project,
      liveMode: Boolean(options?.liveMode),
      graphSource,
      authority: 'none',
      graph,
      workflows,
      proposals,
      selectedProposalId: selectedProposal?.id ?? null,
      layout: existingLayout ?? { schemaVersion: 1, updatedAt: this.now(), views: {} },
      elkLayouts,
      effectiveLayouts,
      impact,
      proposalImpacts,
      scanCoverage: scan.coverage,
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

    if (options?.liveMode && defaultGit.dirtyFiles.length === 0) {
      const cacheKey = JSON.stringify({
        p: options.proposalId ?? null,
        b: defaultGit.baselineCommit,
        h: defaultGit.headCommit,
        gu: committedGraph?.updatedAt ?? null,
        wu: workflowsDoc?.updatedAt ?? null,
        lu: existingLayout?.updatedAt ?? null,
        pr: proposals.map((x) => `${x.id}:${x.createdAt}`),
        qc: qualityHistory.runs.length,
        cc: controlHistory.contracts.length,
        kc: `${knowledge.vaultInitialized}:${knowledge.notes.length}:${knowledge.error ?? ''}`,
      });
      this.lastCleanLiveSnapshot = { key: cacheKey, snapshot };
    } else {
      this.lastCleanLiveSnapshot = null;
    }

    return snapshot;
  }
}
