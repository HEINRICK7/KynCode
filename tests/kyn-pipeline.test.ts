import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { defaultUnifiedConfig } from '../src/domain/autonomous/config.js';
import {
  nextPipelineStage,
  replayPipeline,
  type PipelineEvent,
} from '../src/domain/pipeline/model.js';
import {
  PipelineService,
  type GitCheckpointPort,
  type PipelineReportPort,
  type PipelineStorePort,
} from '../src/application/pipeline/service.js';

function createHarness(opts: {
  maxRetries?: number;
  domainDocsOk?: boolean;
  tierResults?: Record<string, boolean>;
  contractsOk?: boolean;
}) {
  const events: PipelineEvent[] = [];
  const reports = new Map<string, string>();
  const hooks: string[] = [];
  const restored: string[] = [];
  let snapCounter = 0;

  const store: PipelineStorePort = {
    async listEvents() {
      return [...events];
    },
    async appendEvent(ev) {
      events.push(ev);
    },
  };
  const git: GitCheckpointPort = {
    async headCommit() {
      return 'a'.repeat(40);
    },
    async captureSnapshot(pipelineId, label) {
      const hex = (++snapCounter).toString(16).padStart(40, '0');
      return { ref: `refs/kyncode/checkpoints/${pipelineId}/${label}`, treeOid: hex };
    },
    async restoreSnapshot(treeOid) {
      restored.push(treeOid);
    },
    async listChangedFiles() {
      return ['src/contexts/billing/domain/invoice.ts', 'packages/web/src/App.tsx'];
    },
  };
  const reportPort: PipelineReportPort = {
    async writeReport(relativePath, content) {
      reports.set(relativePath, content);
      return relativePath;
    },
    async checkDomainDocs() {
      return {
        schemaVersion: 1,
        ok: opts.domainDocsOk ?? true,
        contexts: ['billing'],
        docs: [],
        glossaryCount: 1,
        duplicates: opts.domainDocsOk === false ? [{ term: 'Fatura', occurrences: [] }] : [],
        missingContexts: [],
        warnings: [],
      };
    },
  };
  const cfg = defaultUnifiedConfig('hexagonal', true);
  cfg.execution.maxAutoFixRetries = opts.maxRetries ?? 3;
  const service = new PipelineService(
    cfg,
    store,
    git,
    reportPort,
    {
      async check() {
        return {
          schemaVersion: 1,
          ok: true,
          preset: 'hexagonal',
          sourceRoot: 'src',
          filesChecked: 2,
          importsChecked: 1,
          violations: [],
          cycles: [],
          summary: {
            boundaryViolations: 0,
            frameworkLeaks: 0,
            generatedTransportLeaks: 0,
            cycles: 0,
          },
        };
      },
    },
    {
      async run(tier) {
        const passed = opts.tierResults?.[tier] ?? true;
        return {
          schemaVersion: 1,
          id: randomUUID(),
          tier,
          finishedAt: '2027-01-01T10:00:00.000Z',
          passed,
          items: [
            {
              tier: (tier === 'all' ? '1' : tier) as '1' | '2' | '3',
              id: `tier-${tier}-check`,
              kind: 'command',
              status: passed ? 'passed' : 'failed',
              durationMs: 12,
              diagnostic: passed ? null : `boom tier ${tier}`,
            },
          ],
          domainCoverage: null,
        };
      },
    },
    {
      async check() {
        const ok = opts.contractsOk ?? true;
        return {
          schemaVersion: 1,
          configured: true,
          ok,
          lockPresent: true,
          syncRequired: !ok,
          changedTriggers: ok ? [] : ['src/http/routes.ts'],
          manualEditViolations: [],
          missingProtected: [],
        };
      },
    },
    {
      async hook(kind) {
        hooks.push(kind);
        return { deduplicated: false, entry: {} as never };
      },
      async summary() {
        return {
          dir: '.kyncode/memory',
          total: 1,
          decisions: 1,
          conventions: 0,
          gateFailures: 0,
          recentDecisions: [
            {
              id: randomUUID(),
              createdAt: '2027-01-01T10:00:00.000Z',
              title: 'Usar eventos de domínio',
              summary: 'Desacopla bounded contexts.',
              rationale: 'Evita ciclos.',
              boundedContext: 'billing',
            },
          ],
          recentFailures: [],
        };
      },
    },
    () => randomUUID(),
    () => '2027-01-01T10:00:00.000Z'
  );
  return { service, events, reports, hooks, restored };
}

describe('Autonomous staged pipeline', () => {
  it('progresses sequentially across all four stages and produces summary report for human merge review', async () => {
    expect(nextPipelineStage('spec_domain_docs')).toBe('domain_core');
    expect(nextPipelineStage('domain_core')).toBe('adapters_contracts');
    expect(nextPipelineStage('adapters_contracts')).toBe('client_frontend_e2e');
    expect(nextPipelineStage('client_frontend_e2e')).toBeNull();

    const h = createHarness({});
    const started = await h.service.start({
      name: 'billing-mvp',
      objective: 'Implementar emissão de faturas',
      tasks: ['invoice-aggregate'],
    });
    expect(started.currentStage).toBe('spec_domain_docs');

    const s1 = await h.service.advance(started.pipelineId);
    expect(s1.outcome).toBe('advanced');
    const s2 = await h.service.advance(started.pipelineId);
    expect(s2.outcome).toBe('advanced');
    const s3 = await h.service.advance(started.pipelineId);
    expect(s3.outcome).toBe('advanced');
    const s4 = await h.service.advance(started.pipelineId);
    expect(s4.outcome).toBe('completed');
    expect(s4.state.readyForHumanMergeReview).toBe(true);
    expect(h.hooks).toEqual(['onCheckpoint', 'onCheckpoint', 'onCheckpoint', 'onCheckpoint']);

    const summaryMd = h.reports.get('.kyncode/reports/summary.md') ?? '';
    expect(summaryMd).toContain('billing');
    expect(summaryMd).toContain('Usar eventos de domínio');
    expect(summaryMd).toContain(
      'Merge na branch principal e aprovação de políticas exigem revisão humana'
    );
    expect(replayPipeline(h.events).status).toBe('completed');
  });

  it('retries failed stages and auto-rolls back after maxAutoFixRetries, writing pending-review.md', async () => {
    const h = createHarness({ maxRetries: 3, tierResults: { '1': false } });
    const started = await h.service.start({
      name: 'orders-fix',
      objective: 'Corrigir pedido',
      tasks: ['order-task'],
    });
    expect((await h.service.advance(started.pipelineId)).outcome).toBe('advanced'); // spec_domain_docs

    const r1 = await h.service.advance(started.pipelineId);
    expect(r1.outcome).toBe('retry_required');
    if (r1.outcome === 'retry_required') expect(r1.remainingRetries).toBe(2);

    const r2 = await h.service.advance(started.pipelineId);
    expect(r2.outcome).toBe('retry_required');

    const r3 = await h.service.advance(started.pipelineId);
    expect(r3.outcome).toBe('rolled_back');
    expect(h.restored).toHaveLength(1);
    const rolledState = await h.service.status(started.pipelineId);
    const lastVerifiedPost = [...rolledState.checkpoints]
      .reverse()
      .find((c) => c.stage === 'spec_domain_docs' && c.phase === 'post');
    expect(lastVerifiedPost).toBeDefined();
    expect(h.restored[0]).toBe(lastVerifiedPost!.treeOid);
    expect(h.hooks.filter((k) => k === 'onGateFailure')).toHaveLength(3);
    expect(h.reports.get('.kyncode/reports/pending-review.md')).toContain('Rollback Automático');
    expect(h.reports.get('.kyncode/reports/pending-review.md')).toContain('order-task');
    expect(rolledState.status).toBe('needs_review');
  });
});
