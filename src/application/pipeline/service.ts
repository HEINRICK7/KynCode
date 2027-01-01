import type { KynUnifiedConfig, PipelineStageId } from '../../domain/autonomous/config.js';
import type { DomainDocsReport } from '../../domain/context/domain-docs.js';
import {
  renderPendingReviewMarkdown,
  renderSummaryReportMarkdown,
  replayPipeline,
  type PipelineEvent,
  type PipelineState,
} from '../../domain/pipeline/model.js';
import type { ArchGuardService } from '../arch-guard/service.js';
import type { ContractSyncService } from '../contracts/service.js';
import type { TieredGatesService } from '../gates/service.js';
import type { MemoryJournalService } from '../memory/journal-service.js';

export interface PipelineStorePort {
  listEvents(): Promise<PipelineEvent[]>;
  appendEvent(event: PipelineEvent): Promise<void>;
}

export interface GitCheckpointPort {
  headCommit(): Promise<string | null>;
  captureSnapshot(pipelineId: string, label: string): Promise<{ ref: string; treeOid: string }>;
  restoreSnapshot(treeOid: string): Promise<void>;
  listChangedFiles(baselineCommit: string | null): Promise<string[]>;
}

export interface PipelineReportPort {
  writeReport(relativePath: string, content: string): Promise<string>;
  checkDomainDocs(): Promise<DomainDocsReport>;
}

export class PipelineService {
  constructor(
    private readonly config: KynUnifiedConfig,
    private readonly store: PipelineStorePort,
    private readonly git: GitCheckpointPort,
    private readonly reports: PipelineReportPort,
    private readonly archGuard: Pick<ArchGuardService, 'check'>,
    private readonly gates: Pick<TieredGatesService, 'run'>,
    private readonly contracts: Pick<ContractSyncService, 'check'>,
    private readonly journal: Pick<MemoryJournalService, 'hook' | 'summary'>,
    private readonly newId: () => string,
    private readonly now: () => string
  ) {}

  private async eventsFor(pipelineId: string): Promise<PipelineEvent[]> {
    const all = await this.store.listEvents();
    return all.filter((e) => e.pipelineId === pipelineId).sort((a, b) => a.seq - b.seq);
  }

  async list(): Promise<PipelineState[]> {
    const all = await this.store.listEvents();
    const byId = new Map<string, PipelineEvent[]>();
    for (const ev of all) {
      const list = byId.get(ev.pipelineId) ?? [];
      list.push(ev);
      byId.set(ev.pipelineId, list);
    }
    return [...byId.values()]
      .map((events) => replayPipeline(events.sort((a, b) => a.seq - b.seq)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async status(pipelineId: string): Promise<PipelineState> {
    const events = await this.eventsFor(pipelineId);
    if (!events.length) throw new Error(`Pipeline not found: ${pipelineId}`);
    return replayPipeline(events);
  }

  async start(input: {
    name: string;
    objective: string;
    autonomous?: boolean;
    tasks?: string[];
  }): Promise<PipelineState> {
    const pipelineId = this.newId();
    const baselineHead = await this.git.headCommit();
    const startEvent: PipelineEvent = {
      schemaVersion: 1,
      id: this.newId(),
      pipelineId,
      seq: 1,
      at: this.now(),
      type: 'started',
      data: {
        name: input.name.trim(),
        objective: input.objective.trim(),
        autonomousMode: input.autonomous ?? this.config.execution.autonomousMode,
        maxAutoFixRetries: this.config.execution.maxAutoFixRetries,
        rollbackOnFailure: this.config.execution.rollbackOnFailure,
        baselineHead,
        tasks: (input.tasks ?? []).map((t) => t.trim()).filter(Boolean),
        routes: this.config.router,
      },
    };
    await this.store.appendEvent(startEvent);

    const snap = await this.git.captureSnapshot(pipelineId, 'baseline');
    await this.store.appendEvent({
      schemaVersion: 1,
      id: this.newId(),
      pipelineId,
      seq: 2,
      at: this.now(),
      type: 'checkpoint_created',
      data: {
        stage: 'baseline',
        phase: 'post',
        ref: snap.ref,
        treeOid: snap.treeOid,
        memoryCheckpointId: null,
      },
    });
    return this.status(pipelineId);
  }

  async advance(pipelineId: string, options: { note?: string; isolatedTask?: string } = {}) {
    let state = await this.status(pipelineId);
    if (state.status === 'completed' || !state.currentStage) {
      return { outcome: 'already_completed' as const, state, reportPath: state.summaryReportPath };
    }
    const stage: PipelineStageId = state.currentStage;
    const hasPre = state.checkpoints.some((c) => c.stage === stage && c.phase === 'pre');
    if (!hasPre) {
      const preSnap = await this.git.captureSnapshot(pipelineId, `${stage}-pre`);
      await this.store.appendEvent({
        schemaVersion: 1,
        id: this.newId(),
        pipelineId,
        seq: state.seq + 1,
        at: this.now(),
        type: 'checkpoint_created',
        data: {
          stage,
          phase: 'pre',
          ref: preSnap.ref,
          treeOid: preSnap.treeOid,
          memoryCheckpointId: null,
        },
      });
      state = await this.status(pipelineId);
    }

    const attempt = state.stageAttempts[stage] + 1;
    let passed = true;
    let tierLabel = 'docs';
    let gateReceiptId: string | null = null;
    const diagnostics: string[] = [];

    if (stage === 'spec_domain_docs') {
      const docs = await this.reports.checkDomainDocs();
      if (!docs.ok) {
        passed = false;
        if (docs.duplicates.length) {
          diagnostics.push(
            `Conflicting glossary terms: ${docs.duplicates.map((d) => d.term).join(', ')}`
          );
        }
        if (docs.missingContexts.length) {
          diagnostics.push(`Missing domain docs: ${docs.missingContexts.join(', ')}`);
        }
      }
    } else if (stage === 'domain_core') {
      tierLabel = '1+2';
      const t1 = await this.gates.run('1');
      const t2 = t1.passed ? await this.gates.run('2') : null;
      gateReceiptId = (t2 ?? t1).id;
      for (const item of [...t1.items, ...(t2?.items ?? [])]) {
        if (item.status === 'failed') {
          passed = false;
          diagnostics.push(`[Tier ${item.tier}] ${item.id}: ${item.diagnostic ?? 'failed'}`);
        }
      }
    } else if (stage === 'adapters_contracts') {
      tierLabel = '1+2+contracts';
      const t1 = await this.gates.run('1');
      const t2 = t1.passed ? await this.gates.run('2') : null;
      const cCheck = t1.passed && t2?.passed ? await this.contracts.check() : null;
      gateReceiptId = (t2 ?? t1).id;
      for (const item of [...t1.items, ...(t2?.items ?? [])]) {
        if (item.status === 'failed') {
          passed = false;
          diagnostics.push(`[Tier ${item.tier}] ${item.id}: ${item.diagnostic ?? 'failed'}`);
        }
      }
      if (cCheck && !cCheck.ok) {
        passed = false;
        diagnostics.push(
          `[Contracts] changedTriggers=${cCheck.changedTriggers.length} manualEdits=${cCheck.manualEditViolations.length} missing=${cCheck.missingProtected.length}`
        );
      }
    } else {
      tierLabel = '3';
      const t3 = await this.gates.run('3');
      gateReceiptId = t3.id;
      for (const item of t3.items) {
        if (item.status === 'failed') {
          passed = false;
          diagnostics.push(`[Tier ${item.tier}] ${item.id}: ${item.diagnostic ?? 'failed'}`);
        }
      }
    }

    if (!passed) {
      await this.store.appendEvent({
        schemaVersion: 1,
        id: this.newId(),
        pipelineId,
        seq: state.seq + 1,
        at: this.now(),
        type: 'stage_attempt_failed',
        data: { stage, attempt, tier: tierLabel, diagnostics },
      });
      try {
        await this.journal.hook('onGateFailure', {
          title: `Pipeline ${state.name} failed at ${stage}`,
          summary: diagnostics.join(' | ').slice(0, 1500),
          boundedContext: stage,
          tags: ['pipeline', stage],
          evidence: [`pipeline:${pipelineId}`],
        });
      } catch {
        // Do not mask pipeline state.
      }
      state = await this.status(pipelineId);

      if (attempt >= state.maxAutoFixRetries && state.rollbackOnFailure) {
        // Restore the last verified green checkpoint (previous stage post or baseline),
        // not a pre-attempt snapshot that may already include the failing edits.
        const targetCp =
          [...state.checkpoints].reverse().find((c) => c.phase === 'post') ??
          [...state.checkpoints].reverse().find((c) => c.stage === stage && c.phase === 'pre') ??
          state.checkpoints[0];
        await this.git.restoreSnapshot(targetCp.treeOid);
        const rollbackAt = this.now();
        const reason = `Exceeded maxAutoFixRetries (${state.maxAutoFixRetries}) on stage ${stage}`;
        const isolatedTask = options.isolatedTask ?? state.tasks[0] ?? stage;
        await this.store.appendEvent({
          schemaVersion: 1,
          id: this.newId(),
          pipelineId,
          seq: state.seq + 1,
          at: rollbackAt,
          type: 'stage_rolled_back',
          data: {
            stage,
            targetRef: targetCp.ref,
            targetTreeOid: targetCp.treeOid,
            reason,
            isolatedTask,
          },
        });
        state = await this.status(pipelineId);
        const pendingPath = await this.reports.writeReport(
          '.kyncode/reports/pending-review.md',
          renderPendingReviewMarkdown(
            state,
            state.rollbacks.at(-1)!,
            state.failures.filter((f) => f.stage === stage)
          )
        );
        return {
          outcome: 'rolled_back' as const,
          stage,
          attempt,
          diagnostics,
          pendingReviewPath: pendingPath,
          state,
        };
      }

      return {
        outcome: 'retry_required' as const,
        stage,
        attempt,
        remainingRetries: Math.max(0, state.maxAutoFixRetries - attempt),
        diagnostics,
        state,
      };
    }

    const postSnap = await this.git.captureSnapshot(pipelineId, `${stage}-post`);
    await this.store.appendEvent({
      schemaVersion: 1,
      id: this.newId(),
      pipelineId,
      seq: state.seq + 1,
      at: this.now(),
      type: 'checkpoint_created',
      data: {
        stage,
        phase: 'post',
        ref: postSnap.ref,
        treeOid: postSnap.treeOid,
        memoryCheckpointId: null,
      },
    });
    state = await this.status(pipelineId);

    const summary = options.note?.trim() || `Stage ${stage} passed (${tierLabel}).`;
    await this.store.appendEvent({
      schemaVersion: 1,
      id: this.newId(),
      pipelineId,
      seq: state.seq + 1,
      at: this.now(),
      type: 'stage_passed',
      data: {
        stage,
        attempt,
        gateReceiptId,
        memoryCheckpointId: null,
        summary,
      },
    });
    try {
      await this.journal.hook('onCheckpoint', {
        title: `Stage passed: ${stage}`,
        summary,
        boundedContext: stage,
        tags: ['pipeline-checkpoint', stage],
        evidence: [postSnap.ref],
      });
    } catch {
      // Do not mask pipeline pass.
    }
    state = await this.status(pipelineId);

    if (state.currentStage === null) {
      const reportPath = await this.report(pipelineId);
      await this.store.appendEvent({
        schemaVersion: 1,
        id: this.newId(),
        pipelineId,
        seq: state.seq + 1,
        at: this.now(),
        type: 'completed',
        data: { summaryReportPath: reportPath, readyForHumanMergeReview: true },
      });
      state = await this.status(pipelineId);
      return { outcome: 'completed' as const, stage, summaryReportPath: reportPath, state };
    }

    return { outcome: 'advanced' as const, stage, nextStage: state.currentStage, state };
  }

  async rollback(pipelineId: string, options: { stage?: string; reason: string }) {
    const state = await this.status(pipelineId);
    const target = options.stage
      ? [...state.checkpoints].reverse().find((c) => c.stage === options.stage)
      : [...state.checkpoints].reverse()[0];
    if (!target) {
      throw new Error(`No reversible checkpoint found for stage "${options.stage ?? 'latest'}".`);
    }
    await this.git.restoreSnapshot(target.treeOid);
    const stage: PipelineStageId = state.currentStage ?? 'spec_domain_docs';
    await this.store.appendEvent({
      schemaVersion: 1,
      id: this.newId(),
      pipelineId,
      seq: state.seq + 1,
      at: this.now(),
      type: 'stage_rolled_back',
      data: {
        stage,
        targetRef: target.ref,
        targetTreeOid: target.treeOid,
        reason: options.reason.trim() || 'Manual rollback requested',
        isolatedTask: null,
      },
    });
    return this.status(pipelineId);
  }

  async report(pipelineId: string, outPath = '.kyncode/reports/summary.md'): Promise<string> {
    const state = await this.status(pipelineId);
    const [touchedFiles, arch, memSummary] = await Promise.all([
      this.git.listChangedFiles(state.baselineHead),
      this.archGuard.check({
        preset: this.config.architecture.preset,
        sourceRoot: this.config.architecture.sourceRoot,
        rules: this.config.architecture.rules,
        forbidCycles: this.config.architecture.forbidCycles,
        frontendGeneratedPaths: this.config.architecture.frontendGeneratedPaths,
        frontendModelPaths: this.config.architecture.frontendModelPaths,
      }),
      this.journal.summary(),
    ]);
    const boundedContexts = [
      ...new Set(
        touchedFiles
          .map((f) => {
            const m = /(?:contexts|modules)\/([^/]+)\//.exec(f);
            if (m) return m[1];
            const pkg = /^packages\/([^/]+)\//.exec(f);
            if (pkg) return pkg[1];
            return null;
          })
          .filter((x): x is string => Boolean(x))
      ),
    ].sort();
    const markdown = renderSummaryReportMarkdown(state, {
      touchedFiles,
      boundedContexts,
      archGuardOk: arch.ok,
      archViolations: arch.violations.map((v) => ({ rule: v.rule, message: v.message })),
      decisions: memSummary.recentDecisions,
      gateFailures: memSummary.recentFailures,
    });
    return this.reports.writeReport(outPath, markdown);
  }
}
