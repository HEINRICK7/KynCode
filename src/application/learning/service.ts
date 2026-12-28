import { analyze, suggestions } from '../../domain/learning/analytics.js';
import {
  validateUsage,
  validateUsageDraft,
  validateReview,
  type UsageRecord,
  type LearningReview,
} from '../../domain/learning/records.js';
import { replay } from '../../domain/harness/model.js';
import { digest } from '../../domain/shared/record-validation.js';
import type { QualityScope, RecordStore, QualityService } from '../quality/service.js';
import type { HarnessService } from '../harness/service.js';

export class LearningService {
  constructor(
    private readonly scope: QualityScope,
    private readonly quality: Pick<QualityService, 'auditHistory'>,
    private readonly harness: Pick<HarnessService, 'auditHistory'>,
    private readonly usage: RecordStore<UsageRecord>,
    private readonly reviews: RecordStore<LearningReview>,
    private readonly hash: (value: unknown) => string,
    private readonly slotId: (namespace: string, key: unknown) => string,
    private readonly now: () => string
  ) {}
  private async usageRecords() {
    const records = (await this.usage.list()).map(validateUsage);
    const ids = new Set<string>(),
      refs = new Set<string>();
    for (const record of records) {
      const ref = JSON.stringify([record.source, record.reference]);
      if (
        record.projectId !== this.scope.projectId ||
        record.id !== this.slotId('usage', [record.harnessId, record.attempt]) ||
        ids.has(record.id) ||
        refs.has(ref)
      )
        throw new Error('Invalid or duplicate usage evidence.');
      ids.add(record.id);
      refs.add(ref);
    }
    return records;
  }
  private async audit() {
    // Read tracked harness records before associated quality receipts, which must already exist.
    const histories = await this.harness.auditHistory();
    return { ...(await this.quality.auditHistory()), histories, usage: await this.usageRecords() };
  }
  async report(workflow?: string, budgets?: { tokens?: number; costMicrosUsd?: number }) {
    return {
      ...analyze(await this.audit(), this.now(), workflow, budgets),
      projectId: this.scope.projectId,
      scope: 'local-clone',
    };
  }
  async recordUsage(input: unknown) {
    const draft = validateUsageDraft(input);
    const histories = await this.harness.auditHistory();
    const state = histories.map(replay).find((s) => s.runId === draft.harnessId);
    if (
      !state ||
      state.projectId !== this.scope.projectId ||
      state.worktreeId !== this.scope.worktreeId
    )
      throw new Error('Usage requires a harness owned by this worktree.');
    if (
      draft.attempt > state.attempt ||
      (draft.attempt === state.attempt && state.status === 'running')
    )
      throw new Error('Usage may be recorded only for a closed or explicitly superseded attempt.');
    const record = validateUsage({
      ...draft,
      schemaVersion: 1,
      id: this.slotId('usage', [draft.harnessId, draft.attempt]),
      ...this.scope,
      recordedAt: this.now(),
    });
    const previous = await this.usageRecords();
    if (
      previous.some(
        (r) =>
          r.id === record.id || (r.source === record.source && r.reference === record.reference)
      )
    )
      throw new Error('Usage already recorded for this attempt or source reference.');
    await this.usage.append(record);
    return record;
  }
  async listUsage() {
    const input = await this.audit();
    analyze(input, this.now()); // Refuse orphan or duplicate attempts even when listing.
    return input.usage.sort(
      (a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id)
    );
  }
  async reviewHistory() {
    const records = (await this.reviews.list()).map(validateReview);
    const ids = new Set<string>();
    for (const r of records) {
      if (
        r.projectId !== this.scope.projectId ||
        r.id !== this.slotId('learning-review', r.proposalId) ||
        ids.has(r.id)
      )
        throw new Error('Invalid learning review identity or scope.');
      ids.add(r.id);
    }
    return records.sort(
      (a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id)
    );
  }
  async proposals(workflow?: string) {
    const report = await this.report(workflow);
    const reviews = new Map((await this.reviewHistory()).map((r) => [r.proposalId, r]));
    return suggestions(report).map((proposal) => {
      const id = this.hash({ projectId: this.scope.projectId, proposal });
      const review = reviews.get(id) ?? null;
      return {
        ...proposal,
        id,
        review,
        disposition: review?.decision ?? 'pending',
        policyChanged: false,
      };
    });
  }
  async review(id: string, decision: string, note: string, workflow?: string) {
    digest(id);
    const proposal = (await this.proposals(workflow)).find((p) => p.id === id);
    if (!proposal)
      throw new Error('Proposal not current for this project/filter; regenerate proposals.');
    if (proposal.review)
      throw new Error('Proposal already reviewed; new evidence creates a new proposal.');
    const record = validateReview({
      schemaVersion: 1,
      id: this.slotId('learning-review', id),
      ...this.scope,
      recordedAt: this.now(),
      proposalId: id,
      decision,
      note,
    });
    await this.reviews.append(record);
    return { ...record, policyChanged: false };
  }
}
