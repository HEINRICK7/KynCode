// Pure ROI metrics aggregation & data-driven router recommendations (no Node imports).
import type { TieredGatesReceipt } from '../gates/model.js';
import type { PipelineEvent } from '../pipeline/model.js';
import { replayPipeline } from '../pipeline/model.js';

export interface AgentRoiRow {
  agent: string;
  runs: number;
  completed: number;
  failedOrPaused: number;
  successRatePct: number;
  avgAttempts: number;
  tokensReported: number;
  costMicrosReported: number;
}

export interface RoiMetricsReport {
  schemaVersion: 1;
  generatedAt: string;
  gates: {
    receipts: number;
    passed: number;
    failed: number;
    archViolationsBlocked: number;
    contractDriftsBlocked: number;
    domainCoverageTrendPct: number[];
    latestDomainCoveragePct: number | null;
  };
  pipelines: {
    total: number;
    completed: number;
    needsReview: number;
    rollbacksTriggered: number;
    retriesAvoidedByCheckpoint: number;
  };
  memory: {
    decisions: number;
    conventions: number;
    gateFailures: number;
  };
  agents: AgentRoiRow[];
  routerRecommendation: {
    source: 'roi_metrics' | 'heuristic_default';
    preferredAgent: string | null;
    rationale: string;
  };
}

export interface RoiInput {
  now: string;
  gateReceipts: readonly TieredGatesReceipt[];
  pipelineEvents: readonly PipelineEvent[];
  memorySummary: { decisions: number; conventions: number; gateFailures: number };
  harnessRuns: readonly {
    agent: string;
    status: string;
    attempt: number;
    tokens?: number;
    costMicros?: number;
  }[];
}

export function computeRoiMetrics(input: RoiInput): RoiMetricsReport {
  const sortedReceipts = [...input.gateReceipts].sort((a, b) =>
    a.finishedAt.localeCompare(b.finishedAt)
  );
  let archViolationsBlocked = 0;
  let contractDriftsBlocked = 0;
  const domainCoverageTrendPct: number[] = [];

  for (const r of sortedReceipts) {
    if (r.domainCoverage && r.domainCoverage.matchedFiles > 0) {
      domainCoverageTrendPct.push(r.domainCoverage.linePct);
    }
    for (const item of r.items) {
      if (item.status === 'failed' && item.kind === 'arch-guard') archViolationsBlocked++;
      if (item.status === 'failed' && item.kind === 'contracts-check') contractDriftsBlocked++;
    }
  }

  const byPipeline = new Map<string, PipelineEvent[]>();
  for (const ev of input.pipelineEvents) {
    const list = byPipeline.get(ev.pipelineId) ?? [];
    list.push(ev);
    byPipeline.set(ev.pipelineId, list);
  }
  const states = [...byPipeline.values()].map((evs) =>
    replayPipeline(evs.sort((a, b) => a.seq - b.seq))
  );
  const rollbacksTriggered = states.reduce((s, p) => s + p.rollbacks.length, 0);
  const retriesAvoidedByCheckpoint = states.reduce((s, p) => s + p.passedStages.length, 0);

  const agentMap = new Map<
    string,
    {
      runs: number;
      completed: number;
      failedOrPaused: number;
      attempts: number;
      tokens: number;
      costMicros: number;
    }
  >();
  for (const h of input.harnessRuns) {
    const cur = agentMap.get(h.agent) ?? {
      runs: 0,
      completed: 0,
      failedOrPaused: 0,
      attempts: 0,
      tokens: 0,
      costMicros: 0,
    };
    cur.runs++;
    cur.attempts += h.attempt;
    if (h.status === 'completed') cur.completed++;
    else if (h.status === 'paused' || h.status === 'blocked' || h.status === 'failed')
      cur.failedOrPaused++;
    cur.tokens += h.tokens ?? 0;
    cur.costMicros += h.costMicros ?? 0;
    agentMap.set(h.agent, cur);
  }

  const agents: AgentRoiRow[] = [...agentMap.entries()]
    .map(([agent, stats]) => ({
      agent,
      runs: stats.runs,
      completed: stats.completed,
      failedOrPaused: stats.failedOrPaused,
      successRatePct: Number(((stats.completed / Math.max(1, stats.runs)) * 100).toFixed(1)),
      avgAttempts: Number((stats.attempts / Math.max(1, stats.runs)).toFixed(2)),
      tokensReported: stats.tokens,
      costMicrosReported: stats.costMicros,
    }))
    .sort((a, b) => b.successRatePct - a.successRatePct || a.avgAttempts - b.avgAttempts);

  const eligible = agents.filter((a) => a.runs >= 3);
  const routerRecommendation = eligible.length
    ? {
        source: 'roi_metrics' as const,
        preferredAgent: eligible[0].agent,
        rationale: `${eligible[0].agent} leads local ROI (${eligible[0].successRatePct}% success across ${eligible[0].runs} runs, avg ${eligible[0].avgAttempts} attempts).`,
      }
    : {
        source: 'heuristic_default' as const,
        preferredAgent: null,
        rationale:
          'Insufficient local harness history (< 3 closed runs for any agent); using configured heuristic defaults.',
      };

  return {
    schemaVersion: 1,
    generatedAt: input.now,
    gates: {
      receipts: sortedReceipts.length,
      passed: sortedReceipts.filter((r) => r.passed).length,
      failed: sortedReceipts.filter((r) => !r.passed).length,
      archViolationsBlocked,
      contractDriftsBlocked,
      domainCoverageTrendPct: domainCoverageTrendPct.slice(-12),
      latestDomainCoveragePct: domainCoverageTrendPct.at(-1) ?? null,
    },
    pipelines: {
      total: states.length,
      completed: states.filter((s) => s.status === 'completed').length,
      needsReview: states.filter((s) => s.status === 'needs_review').length,
      rollbacksTriggered,
      retriesAvoidedByCheckpoint,
    },
    memory: input.memorySummary,
    agents,
    routerRecommendation,
  };
}

export function renderRoiMarkdown(report: RoiMetricsReport): string {
  const lines = [
    '# KynCode — Relatório de ROI Local',
    '',
    `- **Gerado em:** ${report.generatedAt}`,
    `- **Gates executados:** ${report.gates.receipts} (${report.gates.passed} aprovados / ${report.gates.failed} falhos)`,
    `- **Violações arquiteturais barradas:** ${report.gates.archViolationsBlocked}`,
    `- **Drifts / edições manuais em contratos barrados:** ${report.gates.contractDriftsBlocked}`,
    `- **Cobertura de domínio mais recente:** ${report.gates.latestDomainCoveragePct !== null ? `${report.gates.latestDomainCoveragePct}%` : 'n/d'}`,
    `- **Pipelines:** ${report.pipelines.total} (${report.pipelines.completed} concluídos, ${report.pipelines.rollbacksTriggered} rollbacks automáticos/manuais)`,
    `- **Memória registrada:** ${report.memory.decisions} decisões, ${report.memory.conventions} convenções, ${report.memory.gateFailures} falhas recorrentes`,
    '',
    '## Desempenho por agente',
    '| Agente | Execuções | Sucesso (%) | Tentativas médias | Tokens | Custo (USD) |',
    '| --- | --- | --- | --- | --- | --- |',
    ...(report.agents.length
      ? report.agents.map(
          (a) =>
            `| \`${a.agent}\` | ${a.runs} | ${a.successRatePct}% | ${a.avgAttempts} | ${a.tokensReported} | $${(a.costMicrosReported / 1e6).toFixed(4)} |`
        )
      : ['| (sem execuções registradas) | 0 | 0% | 0 | 0 | $0.0000 |']),
    '',
    '## Recomendação de roteamento',
    `- **Fonte:** \`${report.routerRecommendation.source}\``,
    `- **Nota:** ${report.routerRecommendation.rationale}`,
  ];
  return lines.join('\n') + '\n';
}
