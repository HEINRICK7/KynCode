// Uses unmodified elkjs (EPL-2.0 OR GPL-3.0-or-later) solely in Node.js for deterministic layout.
// See NOTICE.md for full third-party distribution licensing details.
import type { LayoutEnginePort } from '../../application/explorer/service.js';

type ElkChild = { id: string; width: number; height: number; x?: number; y?: number };
type ElkConstructor = new () => {
  layout(graph: {
    id: string;
    layoutOptions: Record<string, string>;
    children: ElkChild[];
    edges: { id: string; sources: string[]; targets: string[] }[];
  }): Promise<{ children?: ElkChild[] }>;
};

let cachedElk: InstanceType<ElkConstructor> | null = null;

async function getElk() {
  if (cachedElk) return cachedElk;
  const mod = (await import('elkjs/lib/elk.bundled.js')) as unknown as {
    default?: ElkConstructor;
  };
  const ElkClass = (mod.default ?? mod) as ElkConstructor;
  cachedElk = new ElkClass();
  return cachedElk;
}

export class ElkLayoutEngine implements LayoutEnginePort {
  async layoutGraph(
    nodes: readonly { id: string; width?: number; height?: number }[],
    edges: readonly { id: string; from: string; to: string }[],
    direction: 'RIGHT' | 'DOWN'
  ): Promise<Record<string, { x: number; y: number }>> {
    if (nodes.length === 0) return {};
    const sortedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
    const nodeIds = new Set(sortedNodes.map((n) => n.id));
    const sortedEdges = [...edges]
      .filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to))
      .sort((a, b) => a.id.localeCompare(b.id));

    const elk = await getElk();
    const result = await elk.layout({
      id: 'kyncode-root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.layered.spacing.nodeNodeBetweenLayers': '140',
        'elk.spacing.nodeNode': '76',
        'elk.padding': '[top=24,left=24,bottom=24,right=24]',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      },
      children: sortedNodes.map((n) => ({
        id: n.id,
        width: n.width ?? 224,
        height: n.height ?? 144,
      })),
      edges: sortedEdges.map((e) => ({
        id: e.id,
        sources: [e.from],
        targets: [e.to],
      })),
    });

    const coords: Record<string, { x: number; y: number }> = {};
    for (const child of result.children ?? []) {
      coords[child.id] = {
        x: Math.round((child.x ?? 0) * 100) / 100,
        y: Math.round((child.y ?? 0) * 100) / 100,
      };
    }
    return coords;
  }
}
