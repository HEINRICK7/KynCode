import { useCallback, useMemo } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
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
}

const EVIDENCE_LABEL: Record<EvidenceLevel, string> = {
  verified_code: 'Verificado',
  observed_runtime: 'Observado',
  planned: 'Planejado',
  inferred: 'Inferido',
  inconsistent: 'Inconsistente',
};

function ExplorerNodeCard({ data }: NodeProps<Node<ExplorerNodeData>>) {
  const classes = [
    'node-card',
    `ev-${data.evidenceLevel}`,
    data.dirty ? 'worktree-dirty' : '',
    data.impactStatus && data.impactStatus !== 'unchanged' ? `impact-${data.impactStatus}` : '',
    data.selected ? 'selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes} style={{ opacity: data.dimmed ? 0.35 : 1 }}>
      <Handle type="target" position={Position.Left} style={{ background: '#94a3b8' }} />
      <Handle type="target" position={Position.Top} style={{ background: '#94a3b8' }} />
      <div className="node-top">
        <span className="node-layer">{data.layerTag}</span>
        <span className={`pill pill-${data.evidenceLevel}`}>
          {EVIDENCE_LABEL[data.evidenceLevel] ?? data.evidenceLevel}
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
        {data.qualityStatus && data.qualityStatus !== 'none' && (
          <span className={`pill pill-${data.qualityStatus}`}>Gate: {data.qualityStatus}</span>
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

export function GraphCanvas({
  viewKey,
  nodes,
  edges,
  positions,
  onSelectNode,
  onSelectEdge,
  onNodeDragEnd,
}: GraphCanvasProps) {
  const rfNodes = useMemo<Node<ExplorerNodeData>[]>(
    () =>
      nodes.map((n, index) => {
        const pos = positions[n.id] ?? {
          x: (index % 4) * 260,
          y: Math.floor(index / 4) * 140,
          pinned: false,
        };
        return {
          id: n.id,
          type: 'explorerNode',
          position: { x: pos.x, y: pos.y },
          data: { ...n.data, pinned: pos.pinned },
        };
      }),
    [nodes, positions]
  );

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

  const handleDragStop = useCallback(
    (_: unknown, node: Node) => {
      onNodeDragEnd(viewKey, node.id, node.position.x, node.position.y);
    },
    [onNodeDragEnd, viewKey]
  );

  return (
    <div className="canvas-wrap" data-testid="explorer-canvas">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        fitView
        minZoom={0.2}
        maxZoom={2}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        onEdgeClick={(_, edge) => onSelectEdge(edge.id)}
        onNodeDragStop={handleDragStop}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1} color="#dce2ea" />
        <Controls />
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
