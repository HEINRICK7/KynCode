import { MetricsService } from '../../application/metrics/service.js';
import { validateTieredGatesReceipt, type TieredGatesReceipt } from '../../domain/gates/model.js';
import { validatePipelineEvent, type PipelineEvent } from '../../domain/pipeline/model.js';
import { connectHarness } from '../harness/workspace.js';
import { connectLearning } from '../learning/workspace.js';
import { connectMemoryJournal } from '../memory/journal-store.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';

export async function connectMetrics(projectRoot: string): Promise<MetricsService> {
  const ws = await openMemoryWorkspace(projectRoot);
  const gatesRepo = new FileRecordRepository<TieredGatesReceipt>(
    ws.storage.base,
    [...ws.storage.prefix, 'gates', 'v1', 'receipts'],
    validateTieredGatesReceipt,
    'gate-receipt',
    262144,
    ws.storage.createBase
  );
  const pipelineRepo = new FileRecordRepository<PipelineEvent>(
    ws.storage.base,
    [...ws.storage.prefix, 'pipeline', 'v1', 'events'],
    validatePipelineEvent,
    'pipeline-event',
    262144,
    ws.storage.createBase
  );

  return new MetricsService(
    {
      async collect() {
        const [gateReceipts, pipelineEvents, journal, harnessRuns, usageList] = await Promise.all([
          gatesRepo.list().catch(() => [] as TieredGatesReceipt[]),
          pipelineRepo.list().catch(() => [] as PipelineEvent[]),
          connectMemoryJournal(ws.root)
            .then((j) => j.summary())
            .catch(() => ({ decisions: 0, conventions: 0, gateFailures: 0 })),
          ws.scope.kind === 'git'
            ? connectHarness(ws.root)
                .then(({ harness }) => harness.list())
                .catch(() => [])
            : Promise.resolve([]),
          ws.scope.kind === 'git'
            ? connectLearning(ws.root)
                .then((learning) => learning.listUsage())
                .catch(() => [])
            : Promise.resolve([]),
        ]);

        const usageByHarness = new Map<string, { tokens: number; costMicros: number }>();
        for (const u of usageList) {
          const cur = usageByHarness.get(u.harnessId) ?? { tokens: 0, costMicros: 0 };
          cur.tokens += (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
          cur.costMicros += u.costMicrosUsd ?? 0;
          usageByHarness.set(u.harnessId, cur);
        }

        return {
          gateReceipts,
          pipelineEvents,
          memorySummary: {
            decisions: journal.decisions,
            conventions: journal.conventions,
            gateFailures: journal.gateFailures,
          },
          harnessRuns: harnessRuns.map((h) => {
            const u = usageByHarness.get(h.runId);
            return {
              agent: h.agent,
              status: h.status,
              attempt: h.attempt,
              ...(u ? { tokens: u.tokens, costMicros: u.costMicros } : {}),
            };
          }),
        };
      },
    },
    () => new Date().toISOString()
  );
}
