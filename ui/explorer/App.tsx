import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DetailDrawer } from './DetailDrawer.js';
import { GraphCanvas, type CanvasEdgeInput, type CanvasNodeInput } from './GraphCanvas.js';
import type {
  ArchEdge,
  ArchGraph,
  ArchNode,
  ArchProposal,
  CompareFocus,
  EvidenceLevel,
  ExplanationMode,
  ExplorerMode,
  ExplorerSnapshot,
  ExplorerView,
  LayoutNodePosition,
  SelectedItem,
} from './types.js';

interface AppProps {
  initialData: ExplorerSnapshot;
}

interface SearchHit {
  key: string;
  kind: 'node' | 'workflow' | 'step';
  id: string;
  title: string;
  subtitle: string;
  domain?: string;
  workflowId?: string;
}

function projectProposal(
  graph: ArchGraph,
  proposal: ArchProposal | null,
  focus: 'before' | 'after' | 'compare' | 'delta'
) {
  const addedNodeIds = new Set<string>();
  const modifiedNodeIds = new Set<string>();
  const removedNodeIds = new Set<string>();
  const removedEdgeIds = new Set<string>();
  if (!proposal || focus === 'before') {
    return {
      nodes: graph.nodes,
      edges: graph.edges,
      addedNodeIds,
      modifiedNodeIds,
      removedNodeIds,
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
  } else if (focus === 'compare') {
    for (const n of graph.nodes) {
      nodeMap.set(n.id, removeSet.has(n.id) ? n : applyMod(n));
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
  }
  for (const an of proposal.addNodes) {
    if (!nodeMap.has(an.id)) {
      nodeMap.set(an.id, an);
      addedNodeIds.add(an.id);
    }
  }

  const edgeMap = new Map<string, ArchEdge>();
  if (focus === 'after') {
    for (const e of graph.edges) {
      if (!removedEdgeIds.has(e.id) && nodeMap.has(e.from) && nodeMap.has(e.to)) {
        edgeMap.set(e.id, e);
      }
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
    if (!edgeMap.has(ae.id)) edgeMap.set(ae.id, ae);
  }
  return {
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()],
    addedNodeIds,
    modifiedNodeIds,
    removedNodeIds,
    removedEdgeIds,
  };
}

function mergeServerLayoutsPreservingPins(
  prev: Record<string, Record<string, LayoutNodePosition>>,
  freshEffective: Record<string, Record<string, LayoutNodePosition>>
): Record<string, Record<string, LayoutNodePosition>> {
  const next: Record<string, Record<string, LayoutNodePosition>> = {};
  for (const [viewKey, serverNodes] of Object.entries(freshEffective)) {
    const localNodes = prev[viewKey] ?? {};
    const mergedView: Record<string, LayoutNodePosition> = {};
    for (const [nodeId, serverPos] of Object.entries(serverNodes)) {
      const localPos = localNodes[nodeId];
      if (localPos?.pinned) {
        mergedView[nodeId] = localPos;
      } else {
        mergedView[nodeId] = serverPos;
      }
    }
    next[viewKey] = mergedView;
  }
  return next;
}

const CONTRACT_STATUS_PT: Record<string, string> = {
  running: 'em execução',
  completed: 'concluído',
  paused: 'pausado',
  failed: 'falhou',
  canceled: 'cancelado',
  unavailable: 'indisponível',
};

export function App({ initialData }: AppProps) {
  const [data, setData] = useState<ExplorerSnapshot>(initialData);
  const [view, setView] = useState<ExplorerView>('architecture');
  const [mode, setMode] = useState<ExplorerMode>('current');
  const [explainMode, setExplainMode] = useState<ExplanationMode>('business');
  const [compareFocus, setCompareFocus] = useState<CompareFocus>('compare');
  const [domainViewMode, setDomainViewMode] = useState<'domains' | 'modules'>(
    initialData.graph.nodes.length > 20 ? 'domains' : 'modules'
  );
  const [domainFilter, setDomainFilter] = useState('all');
  const [focusNeighborhoodNodeId, setFocusNeighborhoodNodeId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [layerFilter, setLayerFilter] = useState('all');
  const [evidenceFilter, setEvidenceFilter] = useState('all');
  const [highlightWorktree, setHighlightWorktree] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>(
    initialData.workflows[0]?.id ?? ''
  );
  const [selectedProposalId, setSelectedProposalId] = useState<string>(
    initialData.selectedProposalId ??
      initialData.impact.proposalId ??
      initialData.proposals[0]?.id ??
      ''
  );
  const [reviewFeedback, setReviewFeedback] = useState('');
  const [reviewContext, setReviewContext] = useState('');
  const [reviewStatusMsg, setReviewStatusMsg] = useState<string | null>(null);
  const [reviewChallenge, setReviewChallenge] = useState<{
    challenge: string;
    digest: string;
    commandHint: string;
  } | null>(null);
  const [selectedItem, setSelectedItem] = useState<SelectedItem | null>(null);
  const [layouts, setLayouts] = useState<Record<string, Record<string, LayoutNodePosition>>>(
    initialData.effectiveLayouts
  );
  const [liveStatus, setLiveStatus] = useState<'connected' | 'error'>('connected');
  const [lastSyncAt, setLastSyncAt] = useState<string>(initialData.generatedAt);
  const [toast, setToast] = useState<string | null>(null);
  const pollSeqRef = useRef(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  }, []);

  // Clear stale drawer selection when switching navigation context.
  useEffect(() => {
    setSelectedItem(null);
    setFocusNodeId(null);
  }, [
    view,
    mode,
    selectedProposalId,
    selectedWorkflowId,
    domainFilter,
    domainViewMode,
    compareFocus,
  ]);

  // Sequential non-overlapping loopback polling with sequence guard and layout merging.
  useEffect(() => {
    if (!data.liveMode) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const tick = async () => {
      if (cancelled) return;
      const mySeq = ++pollSeqRef.current;
      controller = new AbortController();
      try {
        const res = await fetch('/api/snapshot', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const fresh = (await res.json()) as ExplorerSnapshot;
        if (cancelled || mySeq !== pollSeqRef.current) return;
        setData(fresh);
        setLayouts((prev) => mergeServerLayoutsPreservingPins(prev, fresh.effectiveLayouts));
        setLiveStatus('connected');
        setLastSyncAt(fresh.generatedAt);
      } catch {
        if (!cancelled && mySeq === pollSeqRef.current) {
          setLiveStatus('error');
        }
      } finally {
        if (!cancelled) {
          timer = setTimeout(() => {
            void tick();
          }, 3000);
        }
      }
    };

    timer = setTimeout(() => {
      void tick();
    }, 3000);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (controller) controller.abort();
    };
  }, [data.liveMode]);

  const activeProposal = useMemo(
    () => data.proposals.find((p) => p.id === selectedProposalId) ?? data.proposals[0] ?? null,
    [data.proposals, selectedProposalId]
  );

  const activeImpact = useMemo(
    () => (activeProposal && data.proposalImpacts?.[activeProposal.id]) || data.impact,
    [activeProposal, data.proposalImpacts, data.impact]
  );

  const activeWorkflow = useMemo(
    () => data.workflows.find((w) => w.id === selectedWorkflowId) ?? data.workflows[0] ?? null,
    [data.workflows, selectedWorkflowId]
  );

  // Reconcile drawer selection if live refresh removes the selected item.
  useEffect(() => {
    if (!selectedItem) return;
    if (selectedItem.kind === 'node') {
      const exists =
        data.graph.nodes.some((n) => n.id === selectedItem.id) ||
        Boolean(activeProposal?.addNodes.some((n) => n.id === selectedItem.id));
      if (!exists) setSelectedItem(null);
    } else if (selectedItem.kind === 'step') {
      const exists = Boolean(activeWorkflow?.steps.some((s) => s.id === selectedItem.id));
      if (!exists) setSelectedItem(null);
    } else if (selectedItem.kind === 'edge') {
      const exists =
        data.graph.edges.some((e) => e.id === selectedItem.id) ||
        Boolean(activeProposal?.addEdges.some((e) => e.id === selectedItem.id)) ||
        Boolean(activeWorkflow?.transitions.some((t) => t.id === selectedItem.id));
      if (!exists) setSelectedItem(null);
    }
  }, [data, selectedItem, activeProposal, activeWorkflow]);

  const handleNodeDragEnd = useCallback((viewKey: string, id: string, x: number, y: number) => {
    setLayouts((prev) => ({
      ...prev,
      [viewKey]: {
        ...(prev[viewKey] ?? {}),
        [id]: { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, pinned: true },
      },
    }));
  }, []);

  const handleResetElk = useCallback(
    (viewKey: string) => {
      const elk = data.elkLayouts[viewKey];
      if (elk) {
        const next: Record<string, LayoutNodePosition> = {};
        for (const [id, pos] of Object.entries(elk)) {
          next[id] = { x: pos.x, y: pos.y, pinned: false };
        }
        setLayouts((prev) => ({ ...prev, [viewKey]: next }));
      }
      setFitTrigger((n) => n + 1);
      showToast('Layout reorganizado e enquadrado.');
    },
    [data.elkLayouts, showToast]
  );

  const handleExportLayout = useCallback(() => {
    const payload = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      views: Object.fromEntries(
        Object.entries(layouts).map(([viewKey, nodes]) => [viewKey, { nodes }])
      ),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'arch.layout.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('arch.layout.json exportado — aplique via kyn arch layout --input arch.layout.json.');
  }, [layouts, showToast]);

  const query = search.trim().toLowerCase();
  const layers = useMemo(
    () => [...new Set(data.graph.nodes.map((n) => n.layer))].sort(),
    [data.graph.nodes]
  );
  const domainsList = useMemo(
    () => [...data.graph.domains].sort((a, b) => a.label.localeCompare(b.label)),
    [data.graph.domains]
  );

  const hasAnyArchFilter =
    layerFilter !== 'all' ||
    evidenceFilter !== 'all' ||
    domainFilter !== 'all' ||
    Boolean(focusNeighborhoodNodeId);

  const showDomainOverview =
    view === 'architecture' &&
    mode === 'current' &&
    domainViewMode === 'domains' &&
    !hasAnyArchFilter;

  const activeViewKey = useMemo(() => {
    if (view === 'workflows' && activeWorkflow) return `workflow:${activeWorkflow.id}`;
    if (showDomainOverview) return 'domains-overview';
    if (mode === 'planned' && activeProposal) return `proposal:${activeProposal.id}`;
    if (mode === 'compare' && activeProposal) {
      if (compareFocus === 'after') return `proposal-after:${activeProposal.id}`;
      if (compareFocus === 'compare') return `proposal-compare:${activeProposal.id}`;
    }
    return 'architecture';
  }, [view, activeWorkflow, showDomainOverview, mode, activeProposal, compareFocus]);

  const projectedProposal = useMemo(() => {
    if (mode === 'planned' && activeProposal) {
      return projectProposal(data.graph, activeProposal, 'delta');
    }
    if (mode === 'compare' && activeProposal) {
      return projectProposal(data.graph, activeProposal, compareFocus);
    }
    return projectProposal(data.graph, null, 'before');
  }, [data.graph, mode, activeProposal, compareFocus]);

  // Unified search across nodes, workflows, and workflow steps.
  const searchResults = useMemo<SearchHit[]>(() => {
    if (!query) return [];
    const hits: SearchHit[] = [];
    for (const n of projectedProposal.nodes) {
      const hay =
        `${n.id} ${n.label} ${n.domain} ${n.layer} ${n.responsibility} ${n.files.join(' ')} ${n.symbols.join(' ')}`.toLowerCase();
      if (hay.includes(query)) {
        hits.push({
          key: `node:${n.id}`,
          kind: 'node',
          id: n.id,
          title: n.label,
          subtitle: `${n.domain} · ${n.layer}`,
          domain: n.domain,
        });
      }
    }
    for (const wf of data.workflows) {
      const wfHay =
        `${wf.id} ${wf.name} ${wf.category} ${wf.summary.business} ${wf.summary.technical}`.toLowerCase();
      if (wfHay.includes(query)) {
        hits.push({
          key: `workflow:${wf.id}`,
          kind: 'workflow',
          id: wf.id,
          title: wf.name,
          subtitle: `Workflow · ${wf.steps.length} etapas`,
          workflowId: wf.id,
        });
      }
      for (const s of wf.steps) {
        const sHay =
          `${s.id} ${s.label} ${s.responsibility} ${s.files.join(' ')} ${s.symbols.join(' ')}`.toLowerCase();
        if (sHay.includes(query)) {
          hits.push({
            key: `step:${wf.id}:${s.id}`,
            kind: 'step',
            id: s.id,
            title: s.label,
            subtitle: `Etapa em ${wf.name}`,
            workflowId: wf.id,
          });
        }
      }
    }
    return hits.slice(0, 24);
  }, [query, projectedProposal.nodes, data.workflows]);

  const domainOverviewCanvas = useMemo<{
    nodes: CanvasNodeInput[];
    edges: CanvasEdgeInput[];
  }>(() => {
    const counts = new Map<
      string,
      { nodes: ArchNode[]; dirty: number; divs: number; layers: Set<string> }
    >();
    for (const d of data.graph.domains) {
      counts.set(d.id, { nodes: [], dirty: 0, divs: 0, layers: new Set() });
    }
    for (const n of data.graph.nodes) {
      let bucket = counts.get(n.domain);
      if (!bucket) {
        bucket = { nodes: [], dirty: 0, divs: 0, layers: new Set() };
        counts.set(n.domain, bucket);
      }
      bucket.nodes.push(n);
      bucket.layers.add(n.layer);
      const st = activeImpact.nodeStatuses[n.id];
      if (st?.modifiedInWorktree) bucket.dirty += 1;
      if (st && st.divergences.length > 0) bucket.divs += st.divergences.length;
    }
    const domainOfNode = new Map(data.graph.nodes.map((n) => [n.id, n.domain]));
    const aggEdges = new Map<
      string,
      { from: string; to: string; count: number; level: EvidenceLevel }
    >();
    for (const e of data.graph.edges) {
      const df = domainOfNode.get(e.from);
      const dt = domainOfNode.get(e.to);
      if (!df || !dt || df === dt) continue;
      const key = `${df}::${dt}`;
      const prev = aggEdges.get(key);
      if (prev) prev.count += 1;
      else aggEdges.set(key, { from: df, to: dt, count: 1, level: e.evidenceLevel });
    }
    const nodes: CanvasNodeInput[] = data.graph.domains
      .filter((d) => (counts.get(d.id)?.nodes.length ?? 0) > 0)
      .map((d) => {
        const b = counts.get(d.id)!;
        const level: EvidenceLevel = b.divs > 0 ? 'inconsistent' : 'verified_code';
        return {
          id: `domain:${d.id}`,
          data: {
            label: d.label,
            layerTag: `${b.nodes.length} módulo(s) · ${[...b.layers].sort().join(', ')}`,
            subtitle: d.description,
            evidenceLevel: level,
            badgeText: `${b.nodes.length} nós`,
            isDomainSummary: true,
            pinned: false,
            dirty: Boolean(highlightWorktree && b.dirty > 0),
            inContract: false,
            selected: false,
            dimmed:
              query.length > 0 &&
              !`${d.id} ${d.label} ${d.description}`.toLowerCase().includes(query) &&
              !b.nodes.some((n) => `${n.label} ${n.files.join(' ')}`.toLowerCase().includes(query)),
          },
        };
      });
    const edges: CanvasEdgeInput[] = [...aggEdges.values()].map((ae) => ({
      id: `dom-edge:${ae.from}:${ae.to}`,
      source: `domain:${ae.from}`,
      target: `domain:${ae.to}`,
      label: `${ae.count} conexão(ões)`,
      evidenceLevel: ae.level,
    }));
    return { nodes, edges };
  }, [data.graph, activeImpact, highlightWorktree, query]);

  const archCanvas = useMemo<{ nodes: CanvasNodeInput[]; edges: CanvasEdgeInput[] }>(() => {
    let sourceNodes = projectedProposal.nodes;
    let sourceEdges = projectedProposal.edges;

    if (focusNeighborhoodNodeId) {
      const neighbors = new Set<string>([focusNeighborhoodNodeId]);
      for (const e of sourceEdges) {
        if (e.from === focusNeighborhoodNodeId) neighbors.add(e.to);
        if (e.to === focusNeighborhoodNodeId) neighbors.add(e.from);
      }
      sourceNodes = sourceNodes.filter((n) => neighbors.has(n.id));
    }

    const filteredNodes = sourceNodes.filter((n) => {
      if (domainFilter !== 'all' && n.domain !== domainFilter) return false;
      if (layerFilter !== 'all' && n.layer !== layerFilter) return false;
      if (evidenceFilter !== 'all' && n.verificationState !== evidenceFilter) return false;
      return true;
    });
    const visibleIds = new Set(filteredNodes.map((n) => n.id));

    const nodes: CanvasNodeInput[] = filteredNodes.map((n) => {
      const st = activeImpact.nodeStatuses[n.id];
      const text =
        `${n.id} ${n.label} ${n.domain} ${n.layer} ${n.responsibility} ${n.files.join(' ')}`.toLowerCase();
      const dimmed = query.length > 0 && !text.includes(query);
      const isPlannedMod = projectedProposal.modifiedNodeIds.has(n.id);
      const isRemoved = projectedProposal.removedNodeIds.has(n.id);
      const effectiveLevel: EvidenceLevel =
        mode === 'planned' && isPlannedMod
          ? 'inferred'
          : isRemoved
            ? 'inconsistent'
            : st && st.divergences.length > 0
              ? 'inconsistent'
              : n.verificationState;
      const derivedImpact = isRemoved
        ? 'planned_removed'
        : mode === 'compare'
          ? st?.impactStatus
          : undefined;
      return {
        id: n.id,
        data: {
          label: n.label,
          layerTag: `${n.domain} · ${n.layer}`,
          subtitle:
            explainMode === 'business'
              ? n.businessSummary || n.responsibility
              : n.technicalSummary || n.responsibility,
          evidenceLevel: effectiveLevel,
          pinned: Boolean(layouts[activeViewKey]?.[n.id]?.pinned),
          dirty: Boolean(highlightWorktree && st?.modifiedInWorktree),
          inContract: Boolean(st?.inActiveContractScope),
          impactStatus: derivedImpact,
          qualityStatus: st?.qualityStatus,
          selected: selectedItem?.id === n.id,
          dimmed,
        },
      };
    });

    const nodesById = new Map(filteredNodes.map((n) => [n.id, n]));
    const guardViolations = data.autonomous?.archGuard.violations ?? [];
    const edges: CanvasEdgeInput[] = sourceEdges
      .filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to))
      .map((e) => {
        const fromFiles = nodesById.get(e.from)?.files ?? [];
        const toFiles = nodesById.get(e.to)?.files ?? [];
        const violation = guardViolations.some(
          (v) => fromFiles.includes(v.fromFile) && toFiles.includes(v.toTarget)
        );
        const removed = projectedProposal.removedEdgeIds.has(e.id);
        return {
          id: e.id,
          source: e.from,
          target: e.to,
          label: e.label,
          evidenceLevel: violation || removed ? 'inconsistent' : e.evidenceLevel,
          violation,
        };
      });

    return { nodes, edges };
  }, [
    projectedProposal,
    focusNeighborhoodNodeId,
    domainFilter,
    layerFilter,
    evidenceFilter,
    activeImpact,
    query,
    mode,
    explainMode,
    highlightWorktree,
    layouts,
    activeViewKey,
    selectedItem,
  ]);

  const wfCanvas = useMemo<{ nodes: CanvasNodeInput[]; edges: CanvasEdgeInput[] }>(() => {
    if (!activeWorkflow) return { nodes: [], edges: [] };
    const nodes: CanvasNodeInput[] = activeWorkflow.steps.map((s) => {
      const st = s.nodeId ? activeImpact.nodeStatuses[s.nodeId] : undefined;
      const text = `${s.id} ${s.label} ${s.responsibility} ${s.files.join(' ')}`.toLowerCase();
      return {
        id: s.id,
        data: {
          label: s.label,
          layerTag: s.kind,
          subtitle: explainMode === 'business' ? s.businessExplanation : s.technicalExplanation,
          evidenceLevel: s.evidenceLevel,
          pinned: Boolean(layouts[`workflow:${activeWorkflow.id}`]?.[s.id]?.pinned),
          dirty: Boolean(highlightWorktree && st?.modifiedInWorktree),
          inContract: Boolean(st?.inActiveContractScope),
          qualityStatus: st?.qualityStatus,
          selected: selectedItem?.id === s.id,
          dimmed: query.length > 0 && !text.includes(query),
        },
      };
    });
    const edges: CanvasEdgeInput[] = activeWorkflow.transitions.map((t) => ({
      id: t.id,
      source: t.from,
      target: t.to,
      label: t.label,
      evidenceLevel: t.evidenceLevel,
    }));
    return { nodes, edges };
  }, [activeWorkflow, activeImpact, explainMode, layouts, highlightWorktree, selectedItem, query]);

  const openNodeDrawer = useCallback(
    (id: string) => {
      if (showDomainOverview && id.startsWith('domain:')) {
        setDomainFilter(id.slice('domain:'.length));
        setDomainViewMode('modules');
        setSelectedItem(null);
        return;
      }
      if (view === 'workflows' && activeWorkflow) {
        const step = activeWorkflow.steps.find((s) => s.id === id);
        if (!step) return;
        const connectedEdges = activeWorkflow.transitions
          .filter((t) => t.from === id || t.to === id)
          .map((t) => ({
            direction: t.from === id ? ('out' as const) : ('in' as const),
            label: t.label,
            target: t.from === id ? t.to : t.from,
            level: t.evidenceLevel,
          }));
        setSelectedItem({
          kind: 'step',
          id: step.id,
          title: step.label,
          subtitle: `${activeWorkflow.name} · ${step.kind}`,
          evidenceLevel: step.evidenceLevel,
          responsibility: step.responsibility,
          businessText: step.businessExplanation,
          technicalText: step.technicalExplanation,
          inputs: step.inputs,
          outputs: step.outputs,
          businessRules: step.businessRules,
          files: step.files,
          symbols: step.symbols,
          tests: step.tests,
          evidence: step.evidence,
          liveStatus: step.nodeId ? activeImpact.nodeStatuses[step.nodeId] : undefined,
          connectedEdges,
        });
        return;
      }
      const node = projectedProposal.nodes.find((n) => n.id === id);
      if (!node) return;
      const connectedEdges = projectedProposal.edges
        .filter((e) => e.from === id || e.to === id)
        .map((e) => ({
          direction: e.from === id ? ('out' as const) : ('in' as const),
          label: e.label,
          target: e.from === id ? e.to : e.from,
          level: e.evidenceLevel,
        }));
      setSelectedItem({
        kind: 'node',
        id: node.id,
        title: node.label,
        subtitle: `${node.domain} · ${node.layer} · ${node.kind}`,
        evidenceLevel: node.verificationState,
        responsibility: node.responsibility,
        businessText: node.businessSummary,
        technicalText: node.technicalSummary,
        files: node.files,
        symbols: node.symbols,
        tests: node.tests,
        evidence: node.evidence,
        liveStatus: activeImpact.nodeStatuses[node.id],
        connectedEdges,
      });
    },
    [showDomainOverview, view, activeWorkflow, projectedProposal, activeImpact]
  );

  const selectCanvasEdge = useCallback(
    (id: string) => {
      if (showDomainOverview) return;
      if (view === 'workflows' && activeWorkflow) {
        const t = activeWorkflow.transitions.find((x) => x.id === id);
        if (!t) return;
        setSelectedItem({
          kind: 'edge',
          id: t.id,
          title: t.label,
          subtitle: `${t.from} → ${t.to} (${t.outcome})`,
          evidenceLevel: t.evidenceLevel,
          responsibility: `Transição de fluxo (${t.outcome})`,
          evidence: t.evidence,
        });
        return;
      }
      const e = projectedProposal.edges.find((x) => x.id === id);
      if (!e) return;
      setSelectedItem({
        kind: 'edge',
        id: e.id,
        title: e.label,
        subtitle: `${e.from} → ${e.to} (${e.relation})`,
        evidenceLevel: e.evidenceLevel,
        responsibility: e.reason,
        reason: e.reason,
        evidence: e.evidence,
      });
    },
    [showDomainOverview, view, activeWorkflow, projectedProposal.edges]
  );

  const handleSelectSearchHit = useCallback(
    (hit: SearchHit) => {
      setSearchFocused(false);
      if (hit.kind === 'workflow' && hit.workflowId) {
        setView('workflows');
        setSelectedWorkflowId(hit.workflowId);
        return;
      }
      if (hit.kind === 'step' && hit.workflowId) {
        setView('workflows');
        setSelectedWorkflowId(hit.workflowId);
        setTimeout(() => {
          setFocusNodeId(hit.id);
          const wf = data.workflows.find((w) => w.id === hit.workflowId);
          const step = wf?.steps.find((s) => s.id === hit.id);
          if (wf && step) {
            setSelectedItem({
              kind: 'step',
              id: step.id,
              title: step.label,
              subtitle: `${wf.name} · ${step.kind}`,
              evidenceLevel: step.evidenceLevel,
              responsibility: step.responsibility,
              businessText: step.businessExplanation,
              technicalText: step.technicalExplanation,
              inputs: step.inputs,
              outputs: step.outputs,
              businessRules: step.businessRules,
              files: step.files,
              symbols: step.symbols,
              tests: step.tests,
              evidence: step.evidence,
              liveStatus: step.nodeId ? activeImpact.nodeStatuses[step.nodeId] : undefined,
            });
          }
        }, 40);
        return;
      }
      setView('architecture');
      setDomainViewMode('modules');
      setDomainFilter(hit.domain ?? 'all');
      setLayerFilter('all');
      setEvidenceFilter('all');
      setFocusNeighborhoodNodeId(null);
      setTimeout(() => {
        setFocusNodeId(hit.id);
        openNodeDrawer(hit.id);
      }, 60);
    },
    [data.workflows, activeImpact, openNodeDrawer]
  );

  const contracts = data.control.contracts ?? [];
  const runtimeBindings = data.runtime.bindings ?? [];
  const activeCount = contracts.filter((c) => c.status === 'running').length;
  const blockedCount = contracts.filter(
    (c) => c.auditUnavailable || (c.audit?.blockers.length ?? 0) > 0
  ).length;
  const conflictsCount = contracts.filter((c) => c.conflicts.length > 0).length;

  const coverageNotices = useMemo(() => {
    const out: string[] = [];
    const cov = data.scanCoverage;
    if (cov) {
      if (cov.truncatedFiles > 0)
        out.push(`${cov.truncatedFiles} arquivo(s) acima do limite de varredura foram omitidos.`);
      if (cov.skippedSymlinks > 0)
        out.push(`${cov.skippedSymlinks} link(s) simbólico(s) ignorado(s) por segurança.`);
      if (cov.truncatedSuggestedNodes > 0 || cov.truncatedSuggestedEdges > 0)
        out.push(
          `Sugestão truncada (${cov.truncatedSuggestedNodes} nós, ${cov.truncatedSuggestedEdges} arestas omitidos).`
        );
      if (cov.nonAstFilesCount > 0)
        out.push(
          `${cov.nonAstFilesCount} arquivo(s) fora de ${cov.astSupportedStacks.join('/')} sem análise AST profunda.`
        );
    }
    return out;
  }, [data.scanCoverage]);

  const currentCanvas = showDomainOverview ? domainOverviewCanvas : archCanvas;

  return (
    <div className="explorer-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="btn mobile-menu-btn"
            aria-expanded={mobileMenuOpen}
            aria-controls="explorer-sidebar"
            onClick={() => setMobileMenuOpen((v) => !v)}
          >
            Menu e filtros
          </button>
          <span className="brand-mark">KynCode</span>
          <span
            className="project-meta"
            title={`${data.project} / ${activeImpact.branch} @${activeImpact.headCommit}`}
          >
            <strong>{data.project}</strong>
            <span>/</span>
            <span className="mono">
              {activeImpact.branch} @{activeImpact.headCommit}
            </span>
          </span>
          {data.liveMode && (
            <span
              className={`pill ${liveStatus === 'connected' ? 'pill-ok' : 'pill-failed'}`}
              title={`Última sincronização: ${lastSyncAt}`}
            >
              {liveStatus === 'connected' ? 'Ao vivo' : 'Sem conexão'} ·{' '}
              {new Date(lastSyncAt).toLocaleTimeString('pt-BR')}
            </span>
          )}
        </div>

        <div className="topbar-center">
          <div className="seg" role="group" aria-label="Modo de visualização">
            <button
              type="button"
              aria-pressed={mode === 'current'}
              className={mode === 'current' ? 'active' : ''}
              onClick={() => setMode('current')}
            >
              Atual
            </button>
            <button
              type="button"
              aria-pressed={mode === 'planned'}
              className={mode === 'planned' ? 'active' : ''}
              onClick={() => setMode('planned')}
            >
              Planejado
            </button>
            <button
              type="button"
              aria-pressed={mode === 'compare'}
              className={mode === 'compare' ? 'active' : ''}
              onClick={() => setMode('compare')}
            >
              Comparação
            </button>
          </div>
          <div className="seg" role="group" aria-label="Modo de explicação">
            <button
              type="button"
              aria-pressed={explainMode === 'business'}
              className={explainMode === 'business' ? 'active' : ''}
              onClick={() => setExplainMode('business')}
            >
              Negócio
            </button>
            <button
              type="button"
              aria-pressed={explainMode === 'technical'}
              className={explainMode === 'technical' ? 'active' : ''}
              onClick={() => setExplainMode('technical')}
            >
              Técnico
            </button>
          </div>
        </div>

        <div className="topbar-right">
          <div className="search-wrap">
            <input
              type="search"
              aria-label="Buscar nó, arquivo ou workflow"
              className="search-input"
              placeholder="Buscar nó, arquivo ou fluxo"
              value={search}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => {
                setSearch(e.target.value);
                setSearchFocused(true);
              }}
            />
            {query && (
              <span className="search-count" aria-live="polite">
                {searchResults.length}
              </span>
            )}
            {searchFocused && query && (
              <div className="search-dropdown" role="listbox" aria-label="Resultados da busca">
                {searchResults.length === 0 ? (
                  <div className="search-empty">
                    <span>Nenhum resultado para “{search}”.</span>
                    <button type="button" className="btn" onMouseDown={() => setSearch('')}>
                      Limpar busca
                    </button>
                  </div>
                ) : (
                  searchResults.map((hit) => (
                    <button
                      key={hit.key}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="search-item"
                      onMouseDown={() => handleSelectSearchHit(hit)}
                    >
                      <strong>{hit.title}</strong>
                      <span>{hit.subtitle}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <button type="button" className="btn" onClick={() => handleResetElk(activeViewKey)}>
            Reorganizar (ELK)
          </button>
          <button type="button" className="btn btn-primary" onClick={handleExportLayout}>
            Exportar layout
          </button>
        </div>
      </header>

      <div className={`body-grid ${selectedItem ? 'with-drawer' : ''}`}>
        <nav
          id="explorer-sidebar"
          className={`sidebar ${mobileMenuOpen ? 'open' : ''}`}
          aria-label="Visões do explorador"
        >
          <div className="nav-group">
            <div className="section-title">Visões</div>
            <button
              type="button"
              aria-current={view === 'architecture' ? 'page' : undefined}
              className={`nav-btn ${view === 'architecture' ? 'active' : ''}`}
              onClick={() => {
                setView('architecture');
                setMobileMenuOpen(false);
              }}
            >
              <span>Arquitetura</span>
              <span className="nav-count">{data.graph.nodes.length}</span>
            </button>
            <button
              type="button"
              aria-current={view === 'workflows' ? 'page' : undefined}
              className={`nav-btn ${view === 'workflows' ? 'active' : ''}`}
              onClick={() => {
                setView('workflows');
                setMobileMenuOpen(false);
              }}
            >
              <span>Workflows</span>
              <span className="nav-count">{data.workflows.length}</span>
            </button>
            <button
              type="button"
              aria-current={view === 'impact' ? 'page' : undefined}
              className={`nav-btn ${view === 'impact' ? 'active' : ''}`}
              onClick={() => {
                setView('impact');
                setMobileMenuOpen(false);
              }}
            >
              <span>Impacto</span>
              <span className="nav-count">{activeImpact.dirtyFiles.length}</span>
            </button>
            <button
              type="button"
              aria-current={view === 'quality' ? 'page' : undefined}
              className={`nav-btn ${view === 'quality' ? 'active' : ''}`}
              onClick={() => {
                setView('quality');
                setMobileMenuOpen(false);
              }}
            >
              <span>Qualidade</span>
              <span className="nav-count">{contracts.length}</span>
            </button>
            <button
              type="button"
              aria-current={view === 'knowledge' ? 'page' : undefined}
              className={`nav-btn ${view === 'knowledge' ? 'active' : ''}`}
              onClick={() => {
                setView('knowledge');
                setMobileMenuOpen(false);
              }}
            >
              <span>Conhecimento</span>
              <span className="nav-count">{data.knowledge.notes.length}</span>
            </button>
          </div>

          {view === 'workflows' && data.workflows.length > 0 && (
            <div>
              <div className="section-title">Workflows</div>
              <div className="nav-group">
                {data.workflows.map((wf) => (
                  <button
                    key={wf.id}
                    type="button"
                    aria-current={activeWorkflow?.id === wf.id ? 'page' : undefined}
                    className={`nav-btn ${activeWorkflow?.id === wf.id ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedWorkflowId(wf.id);
                      setMobileMenuOpen(false);
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{wf.name}</span>
                    <span className="nav-count">{wf.steps.length}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {(mode === 'planned' || mode === 'compare' || view === 'impact') &&
            data.proposals.length > 0 && (
              <div>
                <div className="section-title">Proposta</div>
                <select
                  aria-label="Selecionar proposta planejada"
                  className="filter-select"
                  value={activeProposal?.id ?? ''}
                  onChange={(e) => setSelectedProposalId(e.target.value)}
                >
                  {data.proposals.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

          <div>
            <div className="section-title">Filtros</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <select
                className="filter-select"
                value={domainFilter}
                onChange={(e) => {
                  setDomainFilter(e.target.value);
                  if (e.target.value !== 'all') setDomainViewMode('modules');
                }}
                aria-label="Filtrar domínio"
              >
                <option value="all">Todos os domínios</option>
                {domainsList.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
              <select
                className="filter-select"
                value={layerFilter}
                onChange={(e) => {
                  setLayerFilter(e.target.value);
                  if (e.target.value !== 'all') setDomainViewMode('modules');
                }}
                aria-label="Filtrar camada"
              >
                <option value="all">Todas as camadas</option>
                {layers.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
              <select
                className="filter-select"
                value={evidenceFilter}
                onChange={(e) => {
                  setEvidenceFilter(e.target.value);
                  if (e.target.value !== 'all') setDomainViewMode('modules');
                }}
                aria-label="Filtrar evidência"
              >
                <option value="all">Todos os níveis de evidência</option>
                <option value="verified_code">Verificada no código</option>
                <option value="observed_runtime">Observada em execução</option>
                <option value="planned">Planejada</option>
                <option value="inferred">Inferida</option>
                <option value="inconsistent">Inconsistente</option>
              </select>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={highlightWorktree}
                  onChange={(e) => setHighlightWorktree(e.target.checked)}
                />
                <span>Destacar worktree ativo</span>
              </label>
              {(hasAnyArchFilter || query) && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setDomainFilter('all');
                    setLayerFilter('all');
                    setEvidenceFilter('all');
                    setFocusNeighborhoodNodeId(null);
                    setSearch('');
                  }}
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </div>

          <div style={{ marginTop: 'auto', fontSize: 11, color: '#526277', padding: '0 4px' }}>
            <div>Stacks: {data.stacks.join(', ') || '—'}</div>
            <div style={{ marginTop: 4 }}>
              Divergências: {data.archVerify.summary.divergencesCount} arq ·{' '}
              {data.workflowVerify.divergences.length} fluxo
            </div>
            <div style={{ marginTop: 4 }}>Somente leitura · sem rede ou LLM</div>
          </div>
        </nav>

        <main className="main-pane">
          {data.graphSource === 'scanner_preview' && (
            <div className="banner-strip banner-preview">
              <span>
                Visualização preliminar do scanner AST (sem <code>.kyncode/arch.graph.json</code>{' '}
                aplicado). Todas as relações são propostas sem autoridade.
              </span>
              <span className="mono">
                kyn arch scan &gt; scan.json &amp;&amp; kyn arch apply --input scan.json --from-scan
              </span>
            </div>
          )}

          {!activeImpact.baselineValid && activeImpact.baselineWarning && (
            <div className="banner-strip banner-warn-solid" role="alert">
              <span>{activeImpact.baselineWarning}</span>
            </div>
          )}

          {(data.knowledge.error || data.intelligence.error) && (
            <div className="banner-strip banner-warn-solid" role="alert">
              <span>
                {[data.knowledge.error, data.intelligence.error].filter(Boolean).join(' · ')}
              </span>
            </div>
          )}

          {coverageNotices.length > 0 && (
            <div className="banner-strip banner-preview">
              <span>Cobertura do scanner: {coverageNotices.join(' · ')}</span>
            </div>
          )}

          {mode === 'planned' && (
            <div className="banner-strip banner-planned">
              {activeProposal ? (
                <>
                  <span>
                    <strong>Proposta: {activeProposal.title}</strong> —{' '}
                    {explainMode === 'business'
                      ? activeProposal.summary.business
                      : activeProposal.summary.technical}
                  </span>
                  <div className="legend">
                    <span className="pill pill-planned">Implementação: Planejada</span>
                    <span>Novos: {activeProposal.addNodes.length}</span>
                    <span>Afetados: {activeProposal.modifyNodes.length}</span>
                    <span>Removidos: {activeProposal.removeNodeIds.length}</span>
                  </div>
                </>
              ) : (
                <span>
                  Nenhuma proposta planejada. Registre uma via{' '}
                  <code className="mono">kyn arch propose --input proposta.json</code>.
                </span>
              )}
            </div>
          )}

          {mode === 'compare' && (
            <div className="banner-strip">
              <div className="seg" role="group" aria-label="Foco da comparação">
                <button
                  type="button"
                  aria-pressed={compareFocus === 'before'}
                  className={compareFocus === 'before' ? 'active' : ''}
                  onClick={() => setCompareFocus('before')}
                >
                  Antes
                </button>
                <button
                  type="button"
                  aria-pressed={compareFocus === 'after'}
                  className={compareFocus === 'after' ? 'active' : ''}
                  onClick={() => setCompareFocus('after')}
                >
                  Depois
                </button>
                <button
                  type="button"
                  aria-pressed={compareFocus === 'compare'}
                  className={compareFocus === 'compare' ? 'active' : ''}
                  onClick={() => setCompareFocus('compare')}
                >
                  Comparar
                </button>
              </div>
              <div className="legend mono">
                <span>baseline: {activeImpact.baselineCommit}</span>
                <span className="pill pill-ok">
                  presentes: {activeImpact.plannedImplemented.length}
                </span>
                <span className="pill pill-warning">
                  parciais: {activeImpact.plannedPartial.length}
                </span>
                <span className="pill pill-failed">
                  ausentes: {activeImpact.plannedMissing.length}
                </span>
                <span className="pill pill-neutral">
                  removidos: {activeImpact.plannedRemoved.length}
                </span>
                <span className="pill pill-warning">
                  não previstos:{' '}
                  {activeImpact.unplannedAdditions.length +
                    activeImpact.unplannedModifications.length}
                </span>
              </div>
            </div>
          )}

          {view === 'architecture' && (
            <>
              <div className="banner-strip">
                <div className="legend">
                  {mode === 'current' && (
                    <div className="seg" role="group" aria-label="Nível de detalhe">
                      <button
                        type="button"
                        aria-pressed={domainViewMode === 'domains' && !hasAnyArchFilter}
                        className={
                          domainViewMode === 'domains' && !hasAnyArchFilter ? 'active' : ''
                        }
                        onClick={() => {
                          setDomainFilter('all');
                          setLayerFilter('all');
                          setEvidenceFilter('all');
                          setFocusNeighborhoodNodeId(null);
                          setDomainViewMode('domains');
                        }}
                      >
                        Domínios
                      </button>
                      <button
                        type="button"
                        aria-pressed={domainViewMode === 'modules' || hasAnyArchFilter}
                        className={domainViewMode === 'modules' || hasAnyArchFilter ? 'active' : ''}
                        onClick={() => setDomainViewMode('modules')}
                      >
                        Módulos
                      </button>
                    </div>
                  )}
                  {domainFilter !== 'all' && (
                    <button type="button" className="btn" onClick={() => setDomainFilter('all')}>
                      Todos os domínios / {domainFilter} ×
                    </button>
                  )}
                  {focusNeighborhoodNodeId && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setFocusNeighborhoodNodeId(null)}
                    >
                      Vizinhança: {focusNeighborhoodNodeId} ×
                    </button>
                  )}
                  <span className="pill pill-verified_code">Verificada</span>
                  <span className="pill pill-planned">Planejada</span>
                  <span className="pill pill-inferred">Inferida</span>
                  <span className="pill pill-inconsistent">Inconsistente</span>
                </div>
                <span className="mono" style={{ color: '#526277' }}>
                  {currentCanvas.nodes.length} nós · {currentCanvas.edges.length} conexões
                </span>
              </div>
              {currentCanvas.nodes.length === 0 ? (
                <div className="empty-state">
                  <p style={{ margin: '0 0 10px' }}>
                    Nenhum componente corresponde aos filtros selecionados.
                  </p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setDomainFilter('all');
                      setLayerFilter('all');
                      setEvidenceFilter('all');
                      setFocusNeighborhoodNodeId(null);
                    }}
                  >
                    Limpar filtros
                  </button>
                </div>
              ) : (
                <GraphCanvas
                  viewKey={activeViewKey}
                  nodes={currentCanvas.nodes}
                  edges={currentCanvas.edges}
                  positions={showDomainOverview ? {} : (layouts[activeViewKey] ?? {})}
                  isFilteredSubset={showDomainOverview || hasAnyArchFilter}
                  focusNodeId={focusNodeId}
                  fitTrigger={fitTrigger}
                  onSelectNode={openNodeDrawer}
                  onSelectEdge={selectCanvasEdge}
                  onNodeDragEnd={handleNodeDragEnd}
                />
              )}
            </>
          )}

          {view === 'workflows' &&
            (activeWorkflow ? (
              <>
                <div className="banner-strip">
                  <div>
                    <strong>{activeWorkflow.name}</strong>{' '}
                    <span className="pill pill-neutral">{activeWorkflow.category}</span>{' '}
                    <span
                      className={`pill pill-${activeWorkflow.status === 'implemented' ? 'ok' : activeWorkflow.status === 'planned' ? 'planned' : 'warning'}`}
                    >
                      {activeWorkflow.status}
                    </span>
                  </div>
                  <span className="mono" style={{ color: '#526277' }}>
                    {activeWorkflow.steps.length} etapas · {activeWorkflow.transitions.length}{' '}
                    transições
                  </span>
                </div>
                <GraphCanvas
                  viewKey={`workflow:${activeWorkflow.id}`}
                  nodes={wfCanvas.nodes}
                  edges={wfCanvas.edges}
                  positions={layouts[`workflow:${activeWorkflow.id}`] ?? {}}
                  focusNodeId={focusNodeId}
                  fitTrigger={fitTrigger}
                  onSelectNode={openNodeDrawer}
                  onSelectEdge={selectCanvasEdge}
                  onNodeDragEnd={handleNodeDragEnd}
                />
                <div className="explain-panel">
                  <h3>Explicar fluxo ({explainMode === 'business' ? 'Negócio' : 'Técnico'})</h3>
                  <p>
                    {explainMode === 'business'
                      ? activeWorkflow.summary.business
                      : activeWorkflow.summary.technical}
                  </p>
                </div>
              </>
            ) : (
              <div className="empty-state">
                Nenhum workflow documentado ainda. Registre fluxos reais usando{' '}
                <code className="mono">kyn workflow apply --input workflow.json</code>.
              </div>
            ))}

          {view === 'impact' && (
            <div className="panel-scroll">
              <div className="metrics-row">
                <div className="metric-box">
                  <span>Arquivos alterados</span>
                  <b>{activeImpact.dirtyFiles.length}</b>
                </div>
                <div className="metric-box">
                  <span>Planejados presentes</span>
                  <b>{activeImpact.plannedImplemented.length}</b>
                </div>
                <div className="metric-box">
                  <span>Planejados parciais</span>
                  <b>{activeImpact.plannedPartial.length}</b>
                </div>
                <div className="metric-box">
                  <span>Planejados ausentes</span>
                  <b>{activeImpact.plannedMissing.length}</b>
                </div>
                <div className="metric-box">
                  <span>Não previstos</span>
                  <b>
                    {activeImpact.unplannedAdditions.length +
                      activeImpact.unplannedModifications.length}
                  </b>
                </div>
                <div className="metric-box">
                  <span>Referências quebradas</span>
                  <b>{activeImpact.brokenReferences.length}</b>
                </div>
              </div>

              <section className="card">
                <h2>Comparação: Baseline × Planejado × Worktree</h2>
                <p style={{ margin: '0 0 12px', fontSize: 12.5, color: '#526277' }}>
                  Branch <code className="mono">{activeImpact.branch}</code> · baseline{' '}
                  <code className="mono">{activeImpact.baselineCommit}</code> · atual{' '}
                  <code className="mono">{activeImpact.headCommit}</code>
                  {activeImpact.proposalId ? (
                    <>
                      {' '}
                      · proposta <code className="mono">{activeImpact.proposalId}</code>
                    </>
                  ) : null}
                </p>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Categoria</th>
                        <th>Itens</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Workflows impactados</td>
                        <td className="mono">
                          {activeImpact.impactedWorkflowIds.join(', ') || '—'}
                        </td>
                      </tr>
                      <tr>
                        <td>Planejados presentes (verificar gate)</td>
                        <td className="mono">
                          {activeImpact.plannedImplemented.join(', ') || '—'}
                        </td>
                      </tr>
                      <tr>
                        <td>Planejados parciais</td>
                        <td className="mono">{activeImpact.plannedPartial.join(', ') || '—'}</td>
                      </tr>
                      <tr>
                        <td>Planejados ausentes</td>
                        <td className="mono">{activeImpact.plannedMissing.join(', ') || '—'}</td>
                      </tr>
                      <tr>
                        <td>Planejados removidos</td>
                        <td className="mono">{activeImpact.plannedRemoved.join(', ') || '—'}</td>
                      </tr>
                      <tr>
                        <td>Adições não previstas</td>
                        <td className="mono">
                          {activeImpact.unplannedAdditions.join(', ') || '—'}
                        </td>
                      </tr>
                      <tr>
                        <td>Modificações não previstas</td>
                        <td className="mono">
                          {activeImpact.unplannedModifications.join(', ') || '—'}
                        </td>
                      </tr>
                      <tr>
                        <td>Referências quebradas</td>
                        <td className="mono">{activeImpact.brokenReferences.join(', ') || '—'}</td>
                      </tr>
                      <tr>
                        <td>Renomeações Git</td>
                        <td className="mono">
                          {activeImpact.renamedFiles.map((r) => `${r.from} → ${r.to}`).join(', ') ||
                            '—'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>

              {activeImpact.dirtyFiles.length > 0 && (
                <section className="card">
                  <h2>Arquivos alterados no worktree ({activeImpact.dirtyFiles.length})</h2>
                  <ul className="drawer-list">
                    {activeImpact.dirtyFiles.slice(0, 50).map((f) => (
                      <li key={f} className="mono">
                        {f}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="card">
                <h2>Divergências de verificação</h2>
                {data.archVerify.divergences.length === 0 &&
                data.workflowVerify.divergences.length === 0 ? (
                  <p style={{ margin: 0, color: '#14613a', fontSize: 13 }}>
                    Nenhuma divergência crítica encontrada entre os arquivos e os grafos
                    registrados.
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Código</th>
                          <th>Alvo</th>
                          <th>Detalhe</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...data.archVerify.divergences, ...data.workflowVerify.divergences].map(
                          (d, idx) => (
                            <tr key={idx}>
                              <td>
                                <span className="pill pill-inconsistent">{d.code}</span>
                              </td>
                              <td className="mono">{d.targetId}</td>
                              <td>{d.message}</td>
                            </tr>
                          )
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {view === 'quality' && (
            <div className="panel-scroll">
              <div className="metrics-row">
                <div className="metric-box">
                  <span>Contratos</span>
                  <b>{data.control.total}</b>
                </div>
                <div className="metric-box">
                  <span>Em execução</span>
                  <b>{activeCount}</b>
                </div>
                <div className="metric-box">
                  <span>Bloqueados no worktree</span>
                  <b>{blockedCount}</b>
                </div>
                <div className="metric-box">
                  <span>Conflitos potenciais</span>
                  <b>{conflictsCount}</b>
                </div>
                <div className="metric-box">
                  <span>Execuções (ok/falha/inv)</span>
                  <b>
                    {data.quality.passed}/{data.quality.failed}/{data.quality.invalidated}
                  </b>
                </div>
              </div>

              <section className="card">
                <h2>Controle de agentes</h2>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Contrato</th>
                        <th>Estado</th>
                        <th>Consumo declarado</th>
                        <th>Revisão de entrega</th>
                        <th>Sobreposições</th>
                      </tr>
                    </thead>
                    <tbody>
                      {contracts.length === 0 ? (
                        <tr>
                          <td colSpan={5}>
                            Nenhum contrato registrado. Crie um via{' '}
                            <code className="mono">kyn contract create</code>.
                          </td>
                        </tr>
                      ) : (
                        contracts.map((c) => (
                          <tr key={c.id}>
                            <td>
                              <div className="mono">{c.id.slice(0, 8)}</div>
                              <div style={{ color: '#526277', fontSize: 11 }}>
                                {c.agent} · tentativa {c.attempt}
                              </div>
                            </td>
                            <td>
                              <span
                                className={`pill ${c.status === 'completed' ? 'pill-ok' : c.status === 'running' ? 'pill-live' : 'pill-neutral'}`}
                              >
                                {CONTRACT_STATUS_PT[c.status] ?? c.status}
                              </span>
                            </td>
                            <td>
                              {c.usage.tracked
                                ? `${c.usage.tokens.toLocaleString('pt-BR')} tokens · $${(c.usage.costMicros / 1e6).toFixed(4)}`
                                : 'Sem orçamento'}
                            </td>
                            <td>
                              {c.auditUnavailable
                                ? 'Indisponível'
                                : c.audit
                                  ? c.audit.ready
                                    ? 'Pronto'
                                    : c.audit.blockers.join(' · ')
                                  : c.evidenceState === 'stale'
                                    ? 'Evidência obsoleta'
                                    : c.evidenceState === 'current'
                                      ? 'Evidência atual'
                                      : 'Histórico / outro worktree'}
                            </td>
                            <td>{c.conflicts.length}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="card">
                <h2>Runtime nativo</h2>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Vínculo</th>
                        <th>Permitidos</th>
                        <th>Negados</th>
                        <th>Pós correlacionado</th>
                        <th>Sem par</th>
                        <th>Revisões assinadas</th>
                        <th>Harness</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runtimeBindings.length === 0 ? (
                        <tr>
                          <td colSpan={7}>
                            Nenhum vínculo de runtime nativo. Configure via{' '}
                            <code className="mono">kyn runtime bind</code>.
                          </td>
                        </tr>
                      ) : (
                        runtimeBindings.map((b) => (
                          <tr key={b.id}>
                            <td>
                              <strong>{b.provider}</strong>{' '}
                              <span className="mono">{b.id.slice(0, 8)}</span>
                            </td>
                            <td>{b.allowed}</td>
                            <td>
                              {b.denied} ({b.reviewRequired} revisão)
                            </td>
                            <td>{b.observedPosts}</td>
                            <td>
                              <span
                                className={`pill ${b.unmatched ? 'pill-warning' : 'pill-neutral'}`}
                              >
                                {b.unmatched}
                              </span>
                            </td>
                            <td>
                              {b.reviews.filter((r) => r.signed).length}/{b.reviews.length}
                            </td>
                            <td>{CONTRACT_STATUS_PT[b.status] ?? b.status}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {data.autonomous && (
                <section className="card">
                  <h2>Harness Autônomo & Accountability</h2>
                  <p style={{ margin: '0 0 10px', fontSize: 13, color: '#475569' }}>
                    Preset: <strong>{data.autonomous.preset}</strong> · Arch Guard:{' '}
                    <span
                      className={`pill ${data.autonomous.archGuard.ok ? 'pill-ok' : 'pill-inconsistent'}`}
                    >
                      {data.autonomous.archGuard.ok
                        ? 'OK'
                        : `${data.autonomous.archGuard.violationCount} violações / ${data.autonomous.archGuard.cycleCount} ciclos`}
                    </span>{' '}
                    · Memória: {data.autonomous.memorySummary.decisions} decisões,{' '}
                    {data.autonomous.memorySummary.conventions} convenções,{' '}
                    {data.autonomous.memorySummary.gateFailures} falhas de gate
                  </p>
                  {data.autonomous.archGuard.violations.length > 0 && (
                    <table className="data-table" style={{ marginBottom: 12 }}>
                      <thead>
                        <tr>
                          <th>Regra</th>
                          <th>Origem</th>
                          <th>Detalhe</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.autonomous.archGuard.violations.map((v, i) => (
                          <tr key={i}>
                            <td>
                              <span className="pill pill-inconsistent">{v.rule}</span>
                            </td>
                            <td className="mono">{v.fromFile}</td>
                            <td>{v.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Pipeline</th>
                        <th>Status</th>
                        <th>Estágio atual</th>
                        <th>Checkpoints</th>
                        <th>Revisão humana</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.autonomous.pipelines.length === 0 ? (
                        <tr>
                          <td colSpan={5}>
                            Nenhum pipeline registrado. Inicie com kyn pipeline start.
                          </td>
                        </tr>
                      ) : (
                        data.autonomous.pipelines.map((p) => (
                          <tr key={p.id}>
                            <td>
                              <strong>{p.name}</strong>
                              <div className="mono" style={{ fontSize: 11, color: '#526277' }}>
                                {p.id.slice(0, 8)}
                              </div>
                            </td>
                            <td>
                              <span
                                className={`pill ${p.status === 'completed' ? 'pill-ok' : p.status === 'needs_review' ? 'pill-warning' : 'pill-live'}`}
                              >
                                {p.status}
                              </span>
                            </td>
                            <td className="mono">{p.currentStage ?? 'concluído'}</td>
                            <td>{p.checkpoints}</td>
                            <td>
                              {p.readyForHumanMergeReview
                                ? 'Pronto para merge review'
                                : p.isolatedCount > 0
                                  ? `${p.isolatedCount} isolada(s)`
                                  : 'Em andamento'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                  {(data.autonomous.boundedContextDiffs?.length ?? 0) > 0 && (
                    <div style={{ marginTop: 14 }}>
                      <h3 style={{ margin: '0 0 8px', fontSize: 13 }}>
                        Diff por Bounded Context
                        {data.autonomous.latestDomainCoveragePct !== null &&
                          data.autonomous.latestDomainCoveragePct !== undefined && (
                            <span style={{ marginLeft: 8, fontWeight: 500, color: '#475569' }}>
                              · Cobertura domínio: {data.autonomous.latestDomainCoveragePct}%
                              {data.autonomous.domainCoverageDeltaPct !== null &&
                              data.autonomous.domainCoverageDeltaPct !== undefined
                                ? ` (${data.autonomous.domainCoverageDeltaPct >= 0 ? '+' : ''}${data.autonomous.domainCoverageDeltaPct}pp)`
                                : ''}
                            </span>
                          )}
                      </h3>
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Contexto</th>
                            <th>Arquivos alterados</th>
                            <th>Violações</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.autonomous.boundedContextDiffs!.map((bc) => (
                            <tr key={bc.context}>
                              <td className="mono">{bc.context}</td>
                              <td className="mono" style={{ fontSize: 11 }}>
                                {bc.files.length} ({bc.files.slice(0, 3).join(', ')}
                                {bc.files.length > 3 ? ', …' : ''})
                              </td>
                              <td>
                                <span
                                  className={`pill ${bc.violationCount > 0 ? 'pill-inconsistent' : 'pill-ok'}`}
                                >
                                  {bc.violationCount}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {data.liveMode && data.autonomous.reviewActionsEnabled && (
                    <div
                      style={{
                        marginTop: 14,
                        paddingTop: 12,
                        borderTop: '1px solid #e2e8f0',
                        display: 'grid',
                        gap: 8,
                      }}
                    >
                      <h3 style={{ margin: 0, fontSize: 13 }}>
                        Revisão assistida local (protegida por CSRF)
                      </h3>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        <input
                          type="text"
                          value={reviewContext}
                          onChange={(e) => setReviewContext(e.target.value)}
                          placeholder="Bounded context (opcional)"
                          style={{
                            padding: '6px 10px',
                            border: '1px solid #cbd5e1',
                            borderRadius: 6,
                            fontSize: 12,
                          }}
                        />
                        <input
                          type="text"
                          value={reviewFeedback}
                          onChange={(e) => setReviewFeedback(e.target.value)}
                          placeholder="Feedback para .kyncode/memory/decisions.md"
                          style={{
                            flex: 1,
                            minWidth: 220,
                            padding: '6px 10px',
                            border: '1px solid #cbd5e1',
                            borderRadius: 6,
                            fontSize: 12,
                          }}
                        />
                        <button
                          type="button"
                          className="btn"
                          onClick={async () => {
                            const token = (
                              window as unknown as { __KYNCODE_REVIEW_TOKEN__?: string }
                            ).__KYNCODE_REVIEW_TOKEN__;
                            if (!token || !reviewFeedback.trim()) return;
                            try {
                              const res = await fetch('/api/review/feedback', {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  'X-KynCode-CSRF': token,
                                },
                                body: JSON.stringify({
                                  title: 'Feedback de revisão no Explorer',
                                  summary: reviewFeedback.trim(),
                                  boundedContext: reviewContext.trim() || undefined,
                                }),
                              });
                              const body = (await res.json()) as {
                                ok?: boolean;
                                saved?: { id: string };
                                error?: string;
                              };
                              if (!res.ok || !body.ok) {
                                setReviewStatusMsg(body.error ?? 'Falha ao salvar feedback.');
                                return;
                              }
                              setReviewFeedback('');
                              setReviewStatusMsg(
                                `Feedback salvo em .kyncode/memory/decisions.md (${body.saved?.id.slice(0, 8)}).`
                              );
                            } catch {
                              setReviewStatusMsg('Erro de rede local ao enviar feedback.');
                            }
                          }}
                        >
                          Devolver com Feedback (Memória)
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={async () => {
                            const token = (
                              window as unknown as { __KYNCODE_REVIEW_TOKEN__?: string }
                            ).__KYNCODE_REVIEW_TOKEN__;
                            if (!token) return;
                            try {
                              const res = await fetch('/api/review/approve-challenge', {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  'X-KynCode-CSRF': token,
                                },
                                body: JSON.stringify({
                                  targetId: data.project,
                                  note: reviewFeedback.trim() || 'Revisão via Project Explorer',
                                }),
                              });
                              const body = (await res.json()) as {
                                ok?: boolean;
                                challenge?: string;
                                digest?: string;
                                commandHint?: string;
                                error?: string;
                              };
                              if (!res.ok || !body.ok) {
                                setReviewStatusMsg(body.error ?? 'Falha ao gerar desafio.');
                                return;
                              }
                              setReviewChallenge({
                                challenge: body.challenge ?? '',
                                digest: body.digest ?? '',
                                commandHint: body.commandHint ?? '',
                              });
                            } catch {
                              setReviewStatusMsg('Erro de rede local ao gerar desafio.');
                            }
                          }}
                        >
                          Gerar Desafio Ed25519
                        </button>
                      </div>
                      {reviewStatusMsg && (
                        <div style={{ fontSize: 12, color: '#14613a' }}>{reviewStatusMsg}</div>
                      )}
                      {reviewChallenge && (
                        <pre
                          className="mono"
                          style={{
                            margin: 0,
                            padding: 10,
                            background: '#f8fafc',
                            border: '1px solid #cbd5e1',
                            borderRadius: 6,
                            fontSize: 11,
                            overflowX: 'auto',
                          }}
                        >
                          {`${reviewChallenge.challenge}\ndigest=${reviewChallenge.digest}\n\n${reviewChallenge.commandHint}`}
                        </pre>
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {view === 'knowledge' && (
            <div className="panel-scroll">
              <div className="metrics-row">
                <div className="metric-box">
                  <span>Vault inicializado</span>
                  <b>{data.knowledge.vaultInitialized ? 'Sim' : 'Não'}</b>
                </div>
                <div className="metric-box">
                  <span>Notas de projeto</span>
                  <b>{data.knowledge.notes.length}</b>
                </div>
                <div className="metric-box">
                  <span>Notas privadas omitidas</span>
                  <b>{data.knowledge.privateNotesOmitted}</b>
                </div>
                <div className="metric-box">
                  <span>Padrões recorrentes</span>
                  <b>{data.intelligence.patterns.length}</b>
                </div>
              </div>

              <section className="card">
                <h2>Notas do vault Obsidian (somente não privadas)</h2>
                {data.knowledge.error ? (
                  <p style={{ margin: 0, color: '#b42318' }}>{data.knowledge.error}</p>
                ) : data.knowledge.notes.length === 0 ? (
                  <p style={{ margin: 0, color: '#526277' }}>
                    Nenhuma nota pública indexada. Configure via{' '}
                    <code className="mono">kyn knowledge init</code>.
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Nota</th>
                          <th>Tipo</th>
                          <th>Revisão</th>
                          <th>SHA-256</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.knowledge.notes.map((n) => (
                          <tr key={n.path}>
                            <td>
                              <strong>{n.title}</strong>
                              <div className="mono" style={{ color: '#526277' }}>
                                {n.path}
                              </div>
                            </td>
                            <td>{n.type}</td>
                            <td>
                              <span className={`pill pill-${n.reviewStatus}`}>
                                {n.reviewStatus}
                              </span>
                            </td>
                            <td className="mono">{n.sha256.slice(0, 12)}…</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="card">
                <h2>Padrões recorrentes (Intelligence Engine)</h2>
                {data.intelligence.error ? (
                  <p style={{ margin: 0, color: '#b42318' }}>{data.intelligence.error}</p>
                ) : data.intelligence.patterns.length === 0 ? (
                  <p style={{ margin: 0, color: '#526277' }}>
                    Nenhum padrão recorrente detectado nas evidências locais atuais.
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Tipo</th>
                          <th>Workflow / Alvo</th>
                          <th>Ocorrências</th>
                          <th>Recomendação</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.intelligence.patterns.map((p) => (
                          <tr key={p.patternId}>
                            <td>
                              <span className="pill pill-warning">{p.kind}</span>
                            </td>
                            <td className="mono">
                              {p.workflow} / {p.target}
                            </td>
                            <td>{p.occurrences}</td>
                            <td>{p.recommendation}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </main>

        {selectedItem && (
          <DetailDrawer
            item={selectedItem}
            explanationMode={explainMode}
            onClose={() => setSelectedItem(null)}
            onFocusNeighborhood={
              view === 'architecture' && !showDomainOverview
                ? (nodeId) => {
                    setFocusNeighborhoodNodeId(nodeId);
                    setDomainViewMode('modules');
                    setDomainFilter('all');
                  }
                : undefined
            }
          />
        )}
      </div>

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
