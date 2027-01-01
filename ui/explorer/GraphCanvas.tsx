import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import type { EvidenceLevel, LayoutNodePosition } from './types.js';

export interface ExplorerNodeData extends Record<string, unknown> {
  label: string;
  layerTag: string;
  subtitle: string;
  evidenceLevel: EvidenceLevel;
  pinned: boolean;
  dirty: boolean;
  inContract: boolean;
  impactStatus?: string;
  qualityStatus?: string;
  selected: boolean;
  dimmed: boolean;
  badgeText?: string;
  isDomainSummary?: boolean;
}

const EVIDENCE_LABEL: Record<EvidenceLevel, string> = {
  verified_code: 'Verificado',
  observed_runtime: 'Observado',
  planned: 'Planejado',
  inferred: 'Inferido',
  inconsistent: 'Inconsistente',
};

const QUALITY_LABEL: Record<string, string> = {
  passed: 'Gate: ok',
  failed: 'Gate: falhou',
  invalidated: 'Gate: invalidado',
  stale: 'Gate: obsoleto',
};

const IMPACT_LABEL: Record<string, string> = {
  planned_implemented: 'Presente',
  planned_partial: 'Parcial',
  planned_missing: 'Ausente',
  planned_modified: 'Modificado',
  planned_removed: 'Removido',
  unplanned_addition: 'Não previsto (+)',
  unplanned_modification: 'Não previsto (~)',
  broken_reference: 'Referência quebrada',
};

function ExplorerNodeCard({ data }: NodeProps<Node<ExplorerNodeData>>) {
  const classes = [
    'node-card',
    data.isDomainSummary ? 'node-domain' : '',
    `ev-${data.evidenceLevel}`,
    data.dirty ? 'worktree-dirty' : '',
    data.impactStatus && data.impactStatus !== 'unchanged' ? `impact-${data.impactStatus}` : '',
    data.selected ? 'selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes} style={{ opacity: data.dimmed ? 0.38 : 1 }}>
      <Handle type="target" position={Position.Left} style={{ background: '#94a3b8' }} />
      <Handle type="target" position={Position.Top} style={{ background: '#94a3b8' }} />
      <div className="node-top">
        <span className="node-layer">{data.layerTag}</span>
        <span className={`pill pill-${data.evidenceLevel}`}>
          {data.badgeText ?? EVIDENCE_LABEL[data.evidenceLevel] ?? data.evidenceLevel}
        </span>
      </div>
      <div className="node-title" title={data.label}>
        {data.label}
      </div>
      <div className="node-sub">{data.subtitle}</div>
      <div className="node-badges">
        {data.pinned && <span className="pill pill-neutral">Fixado</span>}
        {data.dirty && <span className="pill pill-warning">Alterado</span>}
        {data.inContract && <span className="pill pill-live">Contrato</span>}
        {data.impactStatus &&
          data.impactStatus !== 'unchanged' &&
          IMPACT_LABEL[data.impactStatus] && (
            <span className={`pill pill-${data.impactStatus}`}>
              {IMPACT_LABEL[data.impactStatus]}
            </span>
          )}
        {data.qualityStatus && data.qualityStatus !== 'none' && (
          <span className={`pill pill-${data.qualityStatus}`}>
            {QUALITY_LABEL[data.qualityStatus] ?? `Gate: ${data.qualityStatus}`}
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Right} style={{ background: '#64748b' }} />
      <Handle type="source" position={Position.Bottom} style={{ background: '#64748b' }} />
    </div>
  );
}

const nodeTypes = { explorerNode: ExplorerNodeCard };

export interface CanvasEdgeInput {
  id: string;
  source: string;
  target: string;
  label: string;
  evidenceLevel: EvidenceLevel;
  violation?: boolean;
}

export interface CanvasNodeInput {
  id: string;
  data: ExplorerNodeData;
}

interface GraphCanvasProps {
  viewKey: string;
  nodes: CanvasNodeInput[];
  edges: CanvasEdgeInput[];
  positions: Record<string, LayoutNodePosition>;
  isFilteredSubset?: boolean;
  focusNodeId?: string | null;
  fitTrigger?: number;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onNodeDragEnd: (viewKey: string, id: string, x: number, y: number) => void;
}

function edgeStyle(level: EvidenceLevel) {
  if (level === 'planned') return { stroke: '#1d4ed8', strokeDasharray: '6 4', strokeWidth: 2 };
  if (level === 'inferred') return { stroke: '#64748b', strokeDasharray: '2 4', strokeWidth: 1.5 };
  if (level === 'inconsistent') return { stroke: '#b42318', strokeWidth: 2.2 };
  if (level === 'observed_runtime') return { stroke: '#1d4ed8', strokeWidth: 2 };
  return { stroke: '#2f7d57', strokeWidth: 1.8 };
}

function CanvasInner({
  viewKey,
  nodes,
  edges,
  positions,
  isFilteredSubset = false,
  focusNodeId = null,
  fitTrigger = 0,
  onSelectNode,
  onSelectEdge,
  onNodeDragEnd,
}: GraphCanvasProps) {
  const { fitView } = useReactFlow();
  const lastFocusRef = useRef<string | null>(null);

  const rfNodes = useMemo<Node<ExplorerNodeData>[]>(() => {
    const sortedForGrid = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
    const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(sortedForGrid.length))));
    const gridPos = new Map<string, { x: number; y: number }>();
    sortedForGrid.forEach((n, idx) => {
      gridPos.set(n.id, {
        x: 24 + (idx % cols) * 320,
        y: 24 + Math.floor(idx / cols) * 230,
      });
    });

    return nodes.map((n) => {
      const saved = positions[n.id];
      const useCompact = isFilteredSubset || !saved;
      const fallback = gridPos.get(n.id) ?? { x: 24, y: 24 };
      const pos = useCompact
        ? { x: fallback.x, y: fallback.y, pinned: Boolean(saved?.pinned) }
        : saved;
      return {
        id: n.id,
        type: 'explorerNode',
        position: { x: pos.x, y: pos.y },
        data: { ...n.data, pinned: !isFilteredSubset && Boolean(saved?.pinned) },
      };
    });
  }, [nodes, positions, isFilteredSubset]);

  const rfEdges = useMemo<Edge[]>(
    () =>
      edges.map((e) => {
        const st = e.violation
          ? { stroke: '#dc2626', strokeWidth: 2.8 }
          : edgeStyle(e.evidenceLevel);
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          label: e.violation ? `⚠ ${e.label}` : e.label,
          style: st,
          labelStyle: {
            fontSize: 10,
            fill: e.violation ? '#991b1b' : '#334155',
            fontWeight: e.violation ? 700 : 500,
          },
          labelBgStyle: { fill: e.violation ? '#fee2e2' : '#ffffff', fillOpacity: 0.92 },
          markerEnd: { type: MarkerType.ArrowClosed, color: st.stroke },
        };
      }),
    [edges]
  );

  const visibleSignature = useMemo(
    () =>
      nodes
        .map((n) => n.id)
        .sort()
        .join('|'),
    [nodes]
  );

  // Reframe the visible subset whenever the view, filter result, or explicit fit trigger changes.
  useEffect(() => {
    if (rfNodes.length === 0) return;
    let cancelled = false;
    const raf1 = requestAnimationFrame(() => {
      const raf2 = requestAnimationFrame(() => {
        if (cancelled) return;
        void fitView({
          nodes: rfNodes.map((n) => ({ id: n.id })),
          padding: rfNodes.length <= 4 ? 0.28 : 0.14,
          maxZoom: 1.15,
          duration: 180,
        });
      });
      if (cancelled) cancelAnimationFrame(raf2);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
    };
  }, [viewKey, visibleSignature, isFilteredSubset, fitTrigger, fitView, rfNodes.length]);

  // Pan/zoom directly to a node selected from search.
  useEffect(() => {
    if (!focusNodeId || lastFocusRef.current === focusNodeId) return;
    if (!nodes.some((n) => n.id === focusNodeId)) return;
    lastFocusRef.current = focusNodeId;
    const raf = requestAnimationFrame(() => {
      void fitView({
        nodes: [{ id: focusNodeId }],
        padding: 0.55,
        maxZoom: 1.15,
        duration: 220,
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusNodeId, nodes, fitView]);

  useEffect(() => {
    if (!focusNodeId) lastFocusRef.current = null;
  }, [focusNodeId]);

  const handleDragStop = useCallback(
    (_: unknown, node: Node) => {
      if (isFilteredSubset) return;
      onNodeDragEnd(viewKey, node.id, node.position.x, node.position.y);
    },
    [onNodeDragEnd, viewKey, isFilteredSubset]
  );

  const handleFitVisible = useCallback(() => {
    if (rfNodes.length === 0) return;
    void fitView({
      nodes: rfNodes.map((n) => ({ id: n.id })),
      padding: rfNodes.length <= 4 ? 0.28 : 0.14,
      maxZoom: 1.15,
      duration: 180,
    });
  }, [fitView, rfNodes]);

  return (
    <div className="canvas-wrap" data-testid="explorer-canvas">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.16, maxZoom: 1.15 }}
        minZoom={0.05}
        maxZoom={2}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        onEdgeClick={(_, edge) => onSelectEdge(edge.id)}
        onNodeDragStop={handleDragStop}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} color="#dce2ea" />
        <Controls onFitView={handleFitVisible} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => {
            const d = n.data as ExplorerNodeData;
            if (d?.dirty) return '#d97706';
            if (d?.evidenceLevel === 'planned') return '#1d4ed8';
            if (d?.evidenceLevel === 'inconsistent') return '#b42318';
            if (d?.evidenceLevel === 'verified_code') return '#2f7d57';
            return '#64748b';
          }}
        />
      </ReactFlow>
    </div>
  );
}

export function GraphCanvas(props: GraphCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
