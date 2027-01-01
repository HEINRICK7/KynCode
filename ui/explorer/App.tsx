import { useCallback, useEffect, useMemo, useState } from 'react';
import { DetailDrawer } from './DetailDrawer.js';
import { GraphCanvas, type CanvasEdgeInput, type CanvasNodeInput } from './GraphCanvas.js';
import type {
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

export function App({ initialData }: AppProps) {
  const [data, setData] = useState<ExplorerSnapshot>(initialData);
  const [view, setView] = useState<ExplorerView>('architecture');
  const [mode, setMode] = useState<ExplorerMode>('current');
  const [explainMode, setExplainMode] = useState<ExplanationMode>('business');
  const [compareFocus, setCompareFocus] = useState<CompareFocus>('compare');
  const [search, setSearch] = useState('');
  const [layerFilter, setLayerFilter] = useState('all');
  const [evidenceFilter, setEvidenceFilter] = useState('all');
  const [highlightWorktree, setHighlightWorktree] = useState(true);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>(
    initialData.workflows[0]?.id ?? ''
  );
  const [selectedProposalId, setSelectedProposalId] = useState<string>(
    initialData.proposals[0]?.id ?? ''
  );
  const [selectedItem, setSelectedItem] = useState<SelectedItem | null>(null);
  const [layouts, setLayouts] = useState<Record<string, Record<string, LayoutNodePosition>>>(
    initialData.effectiveLayouts
  );
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  }, []);

  // Optional local read-only live refresh strictly against loopback /api/snapshot.
  useEffect(() => {
    if (!data.liveMode) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/snapshot', { cache: 'no-store' });
        if (!res.ok) return;
        const fresh = (await res.json()) as ExplorerSnapshot;
        setData(fresh);
      } catch {
        // Keep last valid snapshot when offline.
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [data.liveMode]);

  const activeProposal = useMemo(
    () => data.proposals.find((p) => p.id === selectedProposalId) ?? data.proposals[0] ?? null,
    [data.proposals, selectedProposalId]
  );

  const activeWorkflow = useMemo(
    () => data.workflows.find((w) => w.id === selectedWorkflowId) ?? data.workflows[0] ?? null,
    [data.workflows, selectedWorkflowId]
  );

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
      if (!elk) return;
      const next: Record<string, LayoutNodePosition> = {};
      for (const [id, pos] of Object.entries(elk)) {
        next[id] = { x: pos.x, y: pos.y, pinned: false };
      }
      setLayouts((prev) => ({ ...prev, [viewKey]: next }));
      showToast('Layout reorganizado com ELK determinístico.');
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

  const activeViewKey =
    view === 'workflows' && activeWorkflow
      ? `workflow:${activeWorkflow.id}`
      : mode === 'planned' && activeProposal
        ? `proposal:${activeProposal.id}`
        : 'architecture';

  const archCanvas = useMemo<{ nodes: CanvasNodeInput[]; edges: CanvasEdgeInput[] }>(() => {
    const existingIds = new Set(data.graph.nodes.map((n) => n.id));
    let sourceNodes = data.graph.nodes;
    let sourceEdges = data.graph.edges;

    if (mode === 'planned' && activeProposal) {
      const touchedIds = new Set([
        ...activeProposal.modifyNodes.map((m) => m.id),
        ...activeProposal.removeNodeIds,
        ...activeProposal.addEdges.flatMap((e) => [e.from, e.to]),
      ]);
      sourceNodes = [
        ...data.graph.nodes.filter((n) => touchedIds.has(n.id)),
        ...activeProposal.addNodes.filter((n) => !existingIds.has(n.id)),
      ];
      const allowedIds = new Set(sourceNodes.map((n) => n.id));
      sourceEdges = activeProposal.addEdges.filter(
        (e) => allowedIds.has(e.from) && allowedIds.has(e.to)
      );
    } else if (mode === 'compare' && activeProposal) {
      if (compareFocus === 'after' || compareFocus === 'compare') {
        sourceNodes = [
          ...data.graph.nodes,
          ...activeProposal.addNodes.filter((n) => !existingIds.has(n.id)),
        ];
        sourceEdges = [...data.graph.edges, ...activeProposal.addEdges];
      }
    }

    const filteredNodes = sourceNodes.filter((n) => {
      if (layerFilter !== 'all' && n.layer !== layerFilter) return false;
      if (evidenceFilter !== 'all' && n.verificationState !== evidenceFilter) return false;
      return true;
    });
    const visibleIds = new Set(filteredNodes.map((n) => n.id));

    const nodes: CanvasNodeInput[] = filteredNodes.map((n) => {
      const st = data.impact.nodeStatuses[n.id];
      const text =
        `${n.id} ${n.label} ${n.domain} ${n.layer} ${n.responsibility} ${n.files.join(' ')}`.toLowerCase();
      const dimmed = query.length > 0 && !text.includes(query);
      const isPlannedMod = activeProposal?.modifyNodes.some((m) => m.id === n.id) ?? false;
      const effectiveLevel: EvidenceLevel =
        mode === 'planned' && isPlannedMod
          ? 'inferred'
          : st && st.divergences.length > 0
            ? 'inconsistent'
            : n.verificationState;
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
          impactStatus: mode === 'compare' ? st?.impactStatus : undefined,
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
        return {
          id: e.id,
          source: e.from,
          target: e.to,
          label: e.label,
          evidenceLevel: violation ? 'inconsistent' : e.evidenceLevel,
          violation,
        };
      });

    return { nodes, edges };
  }, [
    data,
    mode,
    compareFocus,
    activeProposal,
    layerFilter,
    evidenceFilter,
    query,
    explainMode,
    highlightWorktree,
    layouts,
    activeViewKey,
    selectedItem,
  ]);

  const wfCanvas = useMemo<{ nodes: CanvasNodeInput[]; edges: CanvasEdgeInput[] }>(() => {
    if (!activeWorkflow) return { nodes: [], edges: [] };
    const nodes: CanvasNodeInput[] = activeWorkflow.steps.map((s) => {
      const st = s.nodeId ? data.impact.nodeStatuses[s.nodeId] : undefined;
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
  }, [
    activeWorkflow,
    data.impact.nodeStatuses,
    explainMode,
    highlightWorktree,
    layouts,
    query,
    selectedItem,
  ]);

  const selectCanvasNode = useCallback(
    (id: string) => {
      if (view === 'workflows' && activeWorkflow) {
        const s = activeWorkflow.steps.find((st) => st.id === id);
        if (!s) return;
        const connectedEdges = activeWorkflow.transitions
          .filter((t) => t.from === id || t.to === id)
          .map((t) => ({
            direction: (t.from === id ? 'out' : 'in') as 'in' | 'out',
            label: t.label,
            target: t.from === id ? t.to : t.from,
            level: t.evidenceLevel,
          }));
        setSelectedItem({
          kind: 'step',
          id: s.id,
          title: s.label,
          subtitle: `${activeWorkflow.name} · ${s.kind}`,
          evidenceLevel: s.evidenceLevel,
          responsibility: s.responsibility,
          businessText: s.businessExplanation,
          technicalText: s.technicalExplanation,
          inputs: s.inputs,
          outputs: s.outputs,
          businessRules: s.businessRules,
          files: s.files,
          symbols: s.symbols,
          tests: s.tests,
          evidence: s.evidence,
          liveStatus: s.nodeId ? data.impact.nodeStatuses[s.nodeId] : undefined,
          connectedEdges,
        });
        return;
      }

      const pool = [...data.graph.nodes, ...(activeProposal?.addNodes ?? [])];
      const n = pool.find((item) => item.id === id);
      if (!n) return;
      const connectedEdges = [...data.graph.edges, ...(activeProposal?.addEdges ?? [])]
        .filter((e) => e.from === id || e.to === id)
        .map((e) => ({
          direction: (e.from === id ? 'out' : 'in') as 'in' | 'out',
          label: e.label,
          target: e.from === id ? e.to : e.from,
          level: e.evidenceLevel,
        }));
      setSelectedItem({
        kind: 'node',
        id: n.id,
        title: n.label,
        subtitle: `${n.domain} · ${n.layer} · ${n.kind}`,
        evidenceLevel: n.verificationState,
        responsibility: n.responsibility,
        businessText: n.businessSummary,
        technicalText: n.technicalSummary,
        files: n.files,
        symbols: n.symbols,
        tests: n.tests,
        evidence: n.evidence,
        liveStatus: data.impact.nodeStatuses[n.id],
        connectedEdges,
      });
    },
    [view, activeWorkflow, activeProposal, data.graph, data.impact.nodeStatuses]
  );

  const selectCanvasEdge = useCallback(
    (id: string) => {
      if (view === 'workflows' && activeWorkflow) {
        const t = activeWorkflow.transitions.find((tr) => tr.id === id);
        if (!t) return;
        setSelectedItem({
          kind: 'edge',
          id: t.id,
          title: `${t.from} → ${t.to}`,
          subtitle: `Transição · ${t.outcome}`,
          evidenceLevel: t.evidenceLevel,
          responsibility: t.label,
          evidence: t.evidence,
        });
        return;
      }
      const e = [...data.graph.edges, ...(activeProposal?.addEdges ?? [])].find(
        (ed) => ed.id === id
      );
      if (!e) return;
      setSelectedItem({
        kind: 'edge',
        id: e.id,
        title: `${e.from} → ${e.to}`,
        subtitle: `Conexão · ${e.relation}`,
        evidenceLevel: e.evidenceLevel,
        responsibility: e.label,
        reason: e.reason,
        evidence: e.evidence,
      });
    },
    [view, activeWorkflow, activeProposal, data.graph.edges]
  );

  const contracts = data.control.contracts ?? [];
  const runtimeBindings = data.runtime.bindings ?? [];
  const activeCount = contracts.filter((c) => c.status === 'running').length;
  const blockedCount = contracts.filter(
    (c) => c.auditUnavailable || (c.audit?.blockers.length ?? 0) > 0
  ).length;
  const conflictsCount = contracts.filter((c) => c.conflicts.length > 0).length;

  return (
    <div className="explorer-shell">
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand-mark">KynCode</span>
          <div className="project-meta">
            <strong>{data.project}</strong>
            <span>/</span>
            <span className="mono">{data.impact.branch}</span>
            <span className="mono">@{data.impact.headCommit}</span>
            {data.liveMode && <span className="pill pill-live">Ao vivo (read-only)</span>}
          </div>
        </div>

        <div className="topbar-center">
          <div className="seg" role="group" aria-label="Modo de visualização">
            <button
              type="button"
              className={mode === 'current' ? 'active' : ''}
              onClick={() => setMode('current')}
            >
              Atual
            </button>
            <button
              type="button"
              className={mode === 'planned' ? 'active' : ''}
              onClick={() => setMode('planned')}
            >
              Planejado
            </button>
            <button
              type="button"
              className={mode === 'compare' ? 'active' : ''}
              onClick={() => setMode('compare')}
            >
              Comparação
            </button>
          </div>
          <div className="seg" role="group" aria-label="Modo de explicação">
            <button
              type="button"
              className={explainMode === 'business' ? 'active' : ''}
              onClick={() => setExplainMode('business')}
            >
              Negócio
            </button>
            <button
              type="button"
              className={explainMode === 'technical' ? 'active' : ''}
              onClick={() => setExplainMode('technical')}
            >
              Técnico
            </button>
          </div>
        </div>

        <div className="topbar-right">
          <input
            type="search"
            className="search-input"
            placeholder="Buscar nó, arquivo ou fluxo"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className="btn" onClick={() => handleResetElk(activeViewKey)}>
            Reorganizar (ELK)
          </button>
          <button type="button" className="btn btn-primary" onClick={handleExportLayout}>
            Exportar layout
          </button>
        </div>
      </header>

      <div className={`body-grid ${selectedItem ? 'with-drawer' : ''}`}>
        <nav className="sidebar" aria-label="Visões do explorador">
          <div className="nav-group">
            <div className="section-title">Visões</div>
            <button
              type="button"
              className={`nav-btn ${view === 'architecture' ? 'active' : ''}`}
              onClick={() => setView('architecture')}
            >
              <span>Arquitetura</span>
              <span className="nav-count">{data.graph.nodes.length}</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${view === 'workflows' ? 'active' : ''}`}
              onClick={() => setView('workflows')}
            >
              <span>Workflows</span>
              <span className="nav-count">{data.workflows.length}</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${view === 'impact' ? 'active' : ''}`}
              onClick={() => setView('impact')}
            >
              <span>Impacto</span>
              <span className="nav-count">{data.impact.dirtyFiles.length}</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${view === 'quality' ? 'active' : ''}`}
              onClick={() => setView('quality')}
            >
              <span>Qualidade</span>
              <span className="nav-count">{contracts.length}</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${view === 'knowledge' ? 'active' : ''}`}
              onClick={() => setView('knowledge')}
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
                    className={`nav-btn ${activeWorkflow?.id === wf.id ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedWorkflowId(wf.id);
                      setSelectedItem(null);
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{wf.name}</span>
                    <span className="nav-count">{wf.steps.length}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {(mode === 'planned' || mode === 'compare') && data.proposals.length > 0 && (
            <div>
              <div className="section-title">Proposta</div>
              <select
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
                value={layerFilter}
                onChange={(e) => setLayerFilter(e.target.value)}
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
                onChange={(e) => setEvidenceFilter(e.target.value)}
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
                aplicado). Todas as relações são propostas não autoritativas.
              </span>
              <span className="mono">kyn arch apply --input grafo.json</span>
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
                  className={compareFocus === 'before' ? 'active' : ''}
                  onClick={() => setCompareFocus('before')}
                >
                  Antes
                </button>
                <button
                  type="button"
                  className={compareFocus === 'after' ? 'active' : ''}
                  onClick={() => setCompareFocus('after')}
                >
                  Depois
                </button>
                <button
                  type="button"
                  className={compareFocus === 'compare' ? 'active' : ''}
                  onClick={() => setCompareFocus('compare')}
                >
                  Comparar
                </button>
              </div>
              <div className="legend mono">
                <span>baseline: {data.impact.baselineCommit}</span>
                <span className="pill pill-ok">
                  implementados: {data.impact.plannedImplemented.length}
                </span>
                <span className="pill pill-failed">
                  ausentes: {data.impact.plannedMissing.length}
                </span>
                <span className="pill pill-warning">
                  não previstos:{' '}
                  {data.impact.unplannedAdditions.length +
                    data.impact.unplannedModifications.length}
                </span>
              </div>
            </div>
          )}

          {view === 'architecture' && (
            <>
              <div className="banner-strip">
                <div className="legend">
                  <span className="pill pill-verified_code">Verificada</span>
                  <span className="pill pill-observed_runtime">Observada</span>
                  <span className="pill pill-planned">Planejada</span>
                  <span className="pill pill-inferred">Inferida</span>
                  <span className="pill pill-inconsistent">Inconsistente</span>
                </div>
                <span className="mono" style={{ color: '#526277' }}>
                  {archCanvas.nodes.length} nós · {archCanvas.edges.length} conexões
                </span>
              </div>
              <GraphCanvas
                viewKey={activeViewKey}
                nodes={archCanvas.nodes}
                edges={archCanvas.edges}
                positions={layouts[activeViewKey] ?? {}}
                onSelectNode={selectCanvasNode}
                onSelectEdge={selectCanvasEdge}
                onNodeDragEnd={handleNodeDragEnd}
              />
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
                  onSelectNode={selectCanvasNode}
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
                  <b>{data.impact.dirtyFiles.length}</b>
                </div>
                <div className="metric-box">
                  <span>Planejados implementados</span>
                  <b>{data.impact.plannedImplemented.length}</b>
                </div>
                <div className="metric-box">
                  <span>Planejados ausentes</span>
                  <b>{data.impact.plannedMissing.length}</b>
                </div>
                <div className="metric-box">
                  <span>Não previstos</span>
                  <b>
                    {data.impact.unplannedAdditions.length +
                      data.impact.unplannedModifications.length}
                  </b>
                </div>
                <div className="metric-box">
                  <span>Referências quebradas</span>
                  <b>{data.impact.brokenReferences.length}</b>
                </div>
              </div>

              <section className="card">
                <h2>Comparação: Baseline × Planejado × Worktree</h2>
                <p style={{ margin: '0 0 12px', fontSize: 12.5, color: '#526277' }}>
                  Branch <code className="mono">{data.impact.branch}</code> · baseline{' '}
                  <code className="mono">{data.impact.baselineCommit}</code> · atual{' '}
                  <code className="mono">{data.impact.headCommit}</code>
                </p>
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
                      <td className="mono">{data.impact.impactedWorkflowIds.join(', ') || '—'}</td>
                    </tr>
                    <tr>
                      <td>Planejados implementados</td>
                      <td className="mono">{data.impact.plannedImplemented.join(', ') || '—'}</td>
                    </tr>
                    <tr>
                      <td>Planejados ausentes</td>
                      <td className="mono">{data.impact.plannedMissing.join(', ') || '—'}</td>
                    </tr>
                    <tr>
                      <td>Adições não previstas</td>
                      <td className="mono">{data.impact.unplannedAdditions.join(', ') || '—'}</td>
                    </tr>
                    <tr>
                      <td>Modificações não previstas</td>
                      <td className="mono">
                        {data.impact.unplannedModifications.join(', ') || '—'}
                      </td>
                    </tr>
                    <tr>
                      <td>Referências quebradas</td>
                      <td className="mono">{data.impact.brokenReferences.join(', ') || '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </section>

              {data.impact.dirtyFiles.length > 0 && (
                <section className="card">
                  <h2>Arquivos alterados no worktree ({data.impact.dirtyFiles.length})</h2>
                  <ul className="drawer-list">
                    {data.impact.dirtyFiles.slice(0, 50).map((f) => (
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
                )}
              </section>
            </div>
          )}

          {view === 'quality' && (
            <div className="panel-scroll">
              <div className="metrics-row">
                <div className="metric-box">
                  <span>Contracts</span>
                  <b>{data.control.total}</b>
                </div>
                <div className="metric-box">
                  <span>Running</span>
                  <b>{activeCount}</b>
                </div>
                <div className="metric-box">
                  <span>Blocked in worktree</span>
                  <b>{blockedCount}</b>
                </div>
                <div className="metric-box">
                  <span>Potential conflicts</span>
                  <b>{conflictsCount}</b>
                </div>
                <div className="metric-box">
                  <span>Quality runs (pass/fail/inv)</span>
                  <b>
                    {data.quality.passed}/{data.quality.failed}/{data.quality.invalidated}
                  </b>
                </div>
              </div>

              <section className="card">
                <h2>Agent control</h2>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Contract</th>
                      <th>Status</th>
                      <th>Usage</th>
                      <th>Delivery review</th>
                      <th>Overlaps</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contracts.length === 0 ? (
                      <tr>
                        <td colSpan={5}>No contracts yet. Create one using kyn contract create.</td>
                      </tr>
                    ) : (
                      contracts.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <div className="mono">{c.id.slice(0, 8)}</div>
                            <div style={{ color: '#526277', fontSize: 11 }}>
                              {c.agent} · attempt {c.attempt}
                            </div>
                          </td>
                          <td>
                            <span
                              className={`pill ${c.status === 'completed' ? 'pill-ok' : c.status === 'running' ? 'pill-live' : 'pill-neutral'}`}
                            >
                              {c.status}
                            </span>
                          </td>
                          <td>
                            {c.usage.tracked
                              ? `${c.usage.tokens.toLocaleString('en-US')} tokens · $${(c.usage.costMicros / 1e6).toFixed(4)}`
                              : 'Not budgeted'}
                          </td>
                          <td>
                            {c.auditUnavailable
                              ? 'Unavailable'
                              : c.audit
                                ? c.audit.ready
                                  ? 'Ready'
                                  : c.audit.blockers.join(' · ')
                                : c.evidenceState === 'stale'
                                  ? 'Completion evidence stale'
                                  : c.evidenceState === 'current'
                                    ? 'Completion evidence current'
                                    : 'Historical / other worktree'}
                          </td>
                          <td>{c.conflicts.length}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </section>

              <section className="card">
                <h2>Native runtime</h2>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Binding</th>
                      <th>Allowed</th>
                      <th>Denied</th>
                      <th>Matched post</th>
                      <th>Unmatched</th>
                      <th>Signed reviews</th>
                      <th>Harness</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runtimeBindings.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          No native runtime bindings. Use kyn runtime bind to configure one.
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
                            {b.denied} ({b.reviewRequired} review)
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
                          <td>{b.status}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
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
                {data.knowledge.notes.length === 0 ? (
                  <p style={{ margin: 0, color: '#526277' }}>
                    Nenhuma nota pública indexada. Configure via{' '}
                    <code className="mono">kyn knowledge init</code>.
                  </p>
                ) : (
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
                            <span className={`pill pill-${n.reviewStatus}`}>{n.reviewStatus}</span>
                          </td>
                          <td className="mono">{n.sha256.slice(0, 12)}…</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              <section className="card">
                <h2>Padrões recorrentes (Intelligence Engine)</h2>
                {data.intelligence.patterns.length === 0 ? (
                  <p style={{ margin: 0, color: '#526277' }}>
                    Nenhum padrão recorrente detectado nas evidências locais atuais.
                  </p>
                ) : (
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
