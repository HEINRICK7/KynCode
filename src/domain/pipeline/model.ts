// Pure event-sourced autonomous staged pipeline state machine & report formatters (no Node imports).
import {
  PIPELINE_STAGE_IDS,
  type PipelineStageId,
  type StageRouteSpec,
} from '../autonomous/config.js';
import { validateId } from '../memory/checkpoint.js';

export interface PipelineCheckpointRecord {
  stage: PipelineStageId | 'baseline';
  phase: 'pre' | 'post';
  ref: string;
  treeOid: string;
  memoryCheckpointId: string | null;
  at: string;
}

export interface PipelineFailureRecord {
  stage: PipelineStageId;
  attempt: number;
  tier: string;
  diagnostics: string[];
  at: string;
}

export interface PipelineRollbackRecord {
  stage: PipelineStageId;
  targetRef: string;
  targetTreeOid: string;
  reason: string;
  isolatedTask: string | null;
  at: string;
}

export type PipelineEvent =
  | {
      schemaVersion: 1;
      id: string;
      pipelineId: string;
      seq: number;
      at: string;
      type: 'started';
      data: {
        name: string;
        objective: string;
        autonomousMode: boolean;
        maxAutoFixRetries: number;
        rollbackOnFailure: boolean;
        baselineHead: string | null;
        tasks: string[];
        routes: Record<PipelineStageId, StageRouteSpec>;
      };
    }
  | {
      schemaVersion: 1;
      id: string;
      pipelineId: string;
      seq: number;
      at: string;
      type: 'checkpoint_created';
      data: Omit<PipelineCheckpointRecord, 'at'>;
    }
  | {
      schemaVersion: 1;
      id: string;
      pipelineId: string;
      seq: number;
      at: string;
      type: 'stage_attempt_failed';
      data: Omit<PipelineFailureRecord, 'at'>;
    }
  | {
      schemaVersion: 1;
      id: string;
      pipelineId: string;
      seq: number;
      at: string;
      type: 'stage_passed';
      data: {
        stage: PipelineStageId;
        attempt: number;
        gateReceiptId: string | null;
        memoryCheckpointId: string | null;
        summary: string;
      };
    }
  | {
      schemaVersion: 1;
      id: string;
      pipelineId: string;
      seq: number;
      at: string;
      type: 'stage_rolled_back';
      data: Omit<PipelineRollbackRecord, 'at'>;
    }
  | {
      schemaVersion: 1;
      id: string;
      pipelineId: string;
      seq: number;
      at: string;
      type: 'completed';
      data: {
        summaryReportPath: string;
        readyForHumanMergeReview: true;
      };
    };

export interface PipelineState {
  pipelineId: string;
  name: string;
  objective: string;
  autonomousMode: boolean;
  maxAutoFixRetries: number;
  rollbackOnFailure: boolean;
  baselineHead: string | null;
  tasks: string[];
  routes: Record<PipelineStageId, StageRouteSpec>;
  status: 'running' | 'completed' | 'needs_review';
  currentStage: PipelineStageId | null;
  passedStages: PipelineStageId[];
  stageAttempts: Record<PipelineStageId, number>;
  checkpoints: PipelineCheckpointRecord[];
  failures: PipelineFailureRecord[];
  rollbacks: PipelineRollbackRecord[];
  isolatedTasks: string[];
  seq: number;
  startedAt: string;
  updatedAt: string;
  summaryReportPath: string | null;
  readyForHumanMergeReview: boolean;
}

export function nextPipelineStage(stage: PipelineStageId): PipelineStageId | null {
  const idx = PIPELINE_STAGE_IDS.indexOf(stage);
  if (idx < 0 || idx >= PIPELINE_STAGE_IDS.length - 1) return null;
  return PIPELINE_STAGE_IDS[idx + 1];
}

export function replayPipeline(events: readonly PipelineEvent[]): PipelineState {
  const first = events[0];
  if (!first || first.type !== 'started' || first.seq !== 1) {
    throw new Error('Pipeline history must begin with started event at sequence 1.');
  }
  validateId(first.pipelineId, 'pipeline id');
  const stageAttempts: Record<PipelineStageId, number> = {
    spec_domain_docs: 0,
    domain_core: 0,
    adapters_contracts: 0,
    client_frontend_e2e: 0,
  };
  const state: PipelineState = {
    pipelineId: first.pipelineId,
    name: first.data.name,
    objective: first.data.objective,
    autonomousMode: first.data.autonomousMode,
    maxAutoFixRetries: first.data.maxAutoFixRetries,
    rollbackOnFailure: first.data.rollbackOnFailure,
    baselineHead: first.data.baselineHead,
    tasks: [...first.data.tasks],
    routes: first.data.routes,
    status: 'running',
    currentStage: PIPELINE_STAGE_IDS[0],
    passedStages: [],
    stageAttempts,
    checkpoints: [],
    failures: [],
    rollbacks: [],
    isolatedTasks: [],
    seq: 1,
    startedAt: first.at,
    updatedAt: first.at,
    summaryReportPath: null,
    readyForHumanMergeReview: false,
  };

  for (const ev of events.slice(1)) {
    if (ev.pipelineId !== state.pipelineId || ev.seq !== state.seq + 1) {
      throw new Error('Invalid pipeline event sequence or scope.');
    }
    state.seq = ev.seq;
    state.updatedAt = ev.at;
    switch (ev.type) {
      case 'checkpoint_created':
        state.checkpoints.push({ ...ev.data, at: ev.at });
        break;
      case 'stage_attempt_failed':
        state.stageAttempts[ev.data.stage] = Math.max(
          state.stageAttempts[ev.data.stage],
          ev.data.attempt
        );
        state.failures.push({ ...ev.data, at: ev.at });
        break;
      case 'stage_passed':
        state.stageAttempts[ev.data.stage] = Math.max(
          state.stageAttempts[ev.data.stage],
          ev.data.attempt
        );
        if (!state.passedStages.includes(ev.data.stage)) {
          state.passedStages.push(ev.data.stage);
        }
        state.currentStage = nextPipelineStage(ev.data.stage);
        state.status = state.currentStage === null ? 'completed' : 'running';
        if (state.currentStage === null) state.readyForHumanMergeReview = true;
        break;
      case 'stage_rolled_back':
        state.rollbacks.push({ ...ev.data, at: ev.at });
        state.stageAttempts[ev.data.stage] = 0;
        if (ev.data.isolatedTask && !state.isolatedTasks.includes(ev.data.isolatedTask)) {
          state.isolatedTasks.push(ev.data.isolatedTask);
        }
        state.status = 'needs_review';
        break;
      case 'completed':
        state.status = 'completed';
        state.currentStage = null;
        state.summaryReportPath = ev.data.summaryReportPath;
        state.readyForHumanMergeReview = true;
        break;
    }
  }
  return state;
}

export function renderPendingReviewMarkdown(
  state: PipelineState,
  rollback: PipelineRollbackRecord,
  recentFailures: readonly PipelineFailureRecord[]
): string {
  const lines = [
    '# KynCode — Pendências para Revisão Humana (Rollback Automático)',
    '',
    `- **Pipeline:** ${state.name} (\`${state.pipelineId}\`)`,
    `- **Estágio isolado:** \`${rollback.stage}\``,
    `- **Tarefa isolada:** ${rollback.isolatedTask ?? 'Não especificada'}`,
    `- **Checkpoint restaurado:** \`${rollback.targetRef}\` (\`${rollback.targetTreeOid}\`)`,
    `- **Motivo:** ${rollback.reason}`,
    `- **Data:** ${rollback.at}`,
    '',
    '## Diagnósticos das tentativas com falha',
    '',
  ];
  for (const fail of recentFailures) {
    lines.push(
      `### Tentativa ${fail.attempt} — Tier ${fail.tier} (${fail.at})`,
      ...fail.diagnostics.map((d) => `- ${d}`),
      ''
    );
  }
  lines.push(
    '## Próxima ação',
    'Investigue os diagnósticos acima, ajuste o código ou a especificação no worktree e execute `kyn pipeline advance` novamente. Nenhuma alteração foi mesclada automaticamente em `main`.'
  );
  return lines.join('\n') + '\n';
}

export function renderSummaryReportMarkdown(
  state: PipelineState,
  context: {
    touchedFiles: readonly string[];
    boundedContexts: readonly string[];
    archGuardOk: boolean;
    archViolations: readonly { rule: string; message: string }[];
    decisions: readonly { title: string; summary: string; rationale: string | null }[];
    gateFailures: readonly { title: string; summary: string }[];
  }
): string {
  const lines = [
    '# KynCode — Relatório Assíncrono do Harness Autônomo',
    '',
    `- **Pipeline:** ${state.name} (\`${state.pipelineId}\`)`,
    `- **Objetivo:** ${state.objective}`,
    `- **Status:** \`${state.status}\` | **Pronto para revisão/merge humano:** \`${String(state.readyForHumanMergeReview)}\``,
    `- **Estágios aprovados:** ${state.passedStages.length ? state.passedStages.map((s) => `\`${s}\``).join(' → ') : 'nenhum'}`,
    `- **Baseline Git:** \`${state.baselineHead ?? 'sem HEAD'}\``,
    '',
    '## 1. Bounded contexts e arquivos alterados',
    `- **Bounded contexts afetados:** ${context.boundedContexts.length ? context.boundedContexts.join(', ') : 'nenhum identificado'}`,
    `- **Arquivos alterados (${context.touchedFiles.length}):**`,
    ...(context.touchedFiles.length
      ? context.touchedFiles.slice(0, 60).map((f) => `  - \`${f}\``)
      : ['  - (nenhum arquivo pendente)']),
    '',
    '## 2. Roteamento por estágio',
    '| Estágio | Agente preferido | Tier | Status |',
    '| --- | --- | --- | --- |',
    ...PIPELINE_STAGE_IDS.map((stage) => {
      const route = state.routes[stage];
      const st = state.passedStages.includes(stage)
        ? 'aprovado'
        : state.currentStage === stage
          ? state.status
          : 'pendente';
      return `| \`${stage}\` | \`${route.preferredAgent}\` | \`${route.modelTier}\` | ${st} |`;
    }),
    '',
    '## 3. Architecture Guard',
    `- **Status:** ${context.archGuardOk ? 'OK (0 violações)' : `FALHOU (${context.archViolations.length} violações)`}`,
    ...context.archViolations.slice(0, 20).map((v) => `- \`${v.rule}\`: ${v.message}`),
    '',
    '## 4. Decisões autônomas registradas',
    ...(context.decisions.length
      ? context.decisions.map(
          (d) =>
            `- **${d.title}:** ${d.summary}${d.rationale ? ` *(Justificativa: ${d.rationale})*` : ''}`
        )
      : ['- Nenhuma decisão registrada em `.kyncode/memory/decisions.md`.']),
    '',
    '## 5. Falhas e rollbacks',
    `- **Falhas registradas nos gates:** ${state.failures.length} (memória recorrente: ${context.gateFailures.length})`,
    `- **Rollbacks automáticos/manuais:** ${state.rollbacks.length}`,
    ...state.rollbacks.map(
      (rb) =>
        `- \`${rb.stage}\` restaurado para \`${rb.targetRef}\` (${rb.reason})${rb.isolatedTask ? ` — tarefa isolada: ${rb.isolatedTask}` : ''}`
    ),
    '',
    '## 6. Checkpoints reversíveis prontos para revisão/merge humano',
    ...(state.checkpoints.length
      ? state.checkpoints.map(
          (cp) =>
            `- \`${cp.stage}\` (${cp.phase}): \`${cp.ref}\` (tree \`${cp.treeOid.slice(0, 12)}\`)`
        )
      : ['- Nenhum checkpoint registrado.']),
    '',
    '> **Governança:** este relatório é informativo. Merge na branch principal e aprovação de políticas exigem revisão humana explícita.',
  ];
  return lines.join('\n') + '\n';
}

const VALID_PIPELINE_EVENT_TYPES = new Set([
  'started',
  'checkpoint_created',
  'stage_attempt_failed',
  'stage_passed',
  'stage_rolled_back',
  'completed',
]);

export function validatePipelineEvent(input: unknown): PipelineEvent {
  if (!input || typeof input !== 'object') throw new Error('Invalid pipeline event object.');
  const rec = input as Record<string, unknown>;
  if (
    rec.schemaVersion !== 1 ||
    typeof rec.id !== 'string' ||
    typeof rec.pipelineId !== 'string' ||
    typeof rec.seq !== 'number' ||
    !Number.isInteger(rec.seq) ||
    rec.seq < 1 ||
    typeof rec.at !== 'string' ||
    !VALID_PIPELINE_EVENT_TYPES.has(String(rec.type)) ||
    !rec.data ||
    typeof rec.data !== 'object'
  ) {
    throw new Error('Invalid pipeline event fields.');
  }
  return rec as unknown as PipelineEvent;
}
