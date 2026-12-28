import { analyze, suggestions } from '../../domain/learning/analytics.js';
import {
  validateKnowledgeTrustAuthority,
  validateKnowledgeTrustPolicy,
  type KnowledgeTrustAuthority,
} from '../../domain/knowledge/model.js';
import {
  assertLearningHumanReviewer,
  ed25519PublicKey,
  ed25519Signature,
  learningReviewChallengePayload,
  learningReviewerEnrollmentPayload,
  validateLearningReviewerBinding,
  validateReview,
  validateUsage,
  validateUsageDraft,
  type LearningReview,
  type LearningReviewerBinding,
  type UsageRecord,
} from '../../domain/learning/records.js';
import { replay } from '../../domain/harness/model.js';
import { digest, instant, shortText } from '../../domain/shared/record-validation.js';
import type { KnowledgeAuthorityStore } from '../knowledge/service.js';
import type { QualityScope, RecordStore, QualityService } from '../quality/service.js';
import type { HarnessService } from '../harness/service.js';
import type { SignatureVerifier } from '../runtime/service.js';

function isAlreadyExists(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return true;
  return error instanceof Error && /already exists|duplicate/i.test(error.message);
}

export class LearningService {
  constructor(
    private readonly scope: QualityScope,
    private readonly quality: Pick<QualityService, 'auditHistory'>,
    private readonly harness: Pick<HarnessService, 'auditHistory'>,
    private readonly usage: RecordStore<UsageRecord>,
    private readonly reviews: RecordStore<LearningReview>,
    private readonly hash: (value: unknown) => string,
    private readonly slotId: (namespace: string, key: unknown) => string,
    private readonly now: () => string,
    private readonly reviewers: RecordStore<LearningReviewerBinding>,
    private readonly signatures: SignatureVerifier,
    private readonly authorityStore: KnowledgeAuthorityStore
  ) {}
  private async resolveAuthority(required: boolean): Promise<KnowledgeTrustAuthority | null> {
    const [localRaw, repoPinRaw] = await Promise.all([
      this.authorityStore.load(),
      this.authorityStore.loadRepoPin(),
    ]);
    const local = localRaw ? validateKnowledgeTrustAuthority(localRaw) : null;
    const repoPin = repoPinRaw ? validateKnowledgeTrustPolicy(repoPinRaw) : null;
    if (local) {
      if (local.projectId !== this.scope.projectId) {
        throw new Error('Project trust authority belongs to a different project.');
      }
      const expectedFingerprint = this.hash(['ed25519-spki', local.authorityPublicKey]);
      if (local.authorityFingerprint !== expectedFingerprint) {
        throw new Error('Tampered project trust authority fingerprint detected.');
      }
    }
    if (local && repoPin && local.authorityPublicKey !== repoPin.authorityPublicKey) {
      throw new Error(
        'Project trust authority mismatch between local authority.json and .kyncode/knowledge-trust.json.'
      );
    }
    if (!local && repoPin) {
      return validateKnowledgeTrustAuthority({
        schemaVersion: 1,
        projectId: this.scope.projectId,
        authorityPublicKey: repoPin.authorityPublicKey,
        authorityFingerprint: this.hash(['ed25519-spki', repoPin.authorityPublicKey]),
        configuredAt: '1970-01-01T00:00:00.000Z',
      });
    }
    if (!local && required) {
      throw new Error(
        'Project trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    return local;
  }
  async reviewerEnrollmentChallenge(input: { reviewer: string; publicKey: string }) {
    const authority = await this.resolveAuthority(true);
    if (!authority) {
      throw new Error(
        'Project trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    const reviewer = assertLearningHumanReviewer(input.reviewer);
    const publicKey = ed25519PublicKey(input.publicKey);
    const challenge = this.hash(
      learningReviewerEnrollmentPayload({
        projectId: this.scope.projectId,
        authorityPublicKey: authority.authorityPublicKey,
        reviewer,
        publicKey,
      })
    );
    return {
      schemaVersion: 1 as const,
      projectId: this.scope.projectId,
      authorityPublicKey: authority.authorityPublicKey,
      authorityFingerprint: authority.authorityFingerprint,
      reviewer,
      publicKey,
      keyFingerprint: this.hash(['ed25519-spki', publicKey]),
      challenge,
    };
  }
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
  async listReviewers(): Promise<LearningReviewerBinding[]> {
    const authority = await this.resolveAuthority(false);
    const records = (await this.reviewers.list()).map(validateLearningReviewerBinding);
    if (records.length === 0) return [];
    if (!authority) {
      throw new Error(
        'Project trust authority is required to verify registered learning reviewers; run kyn knowledge authority init.'
      );
    }
    for (const binding of records) {
      const expectedId = this.slotId('learning-reviewer', [
        binding.projectId,
        binding.reviewer.toLowerCase(),
      ]);
      const expectedFingerprint = this.hash(['ed25519-spki', binding.publicKey]);
      if (
        binding.projectId !== this.scope.projectId ||
        binding.id !== expectedId ||
        binding.keyFingerprint !== expectedFingerprint
      ) {
        throw new Error('Tampered learning reviewer binding detected.');
      }
      if (binding.authorityPublicKey !== authority.authorityPublicKey) {
        throw new Error(
          'Learning reviewer was not enrolled by the configured project trust authority.'
        );
      }
      const expectedChallenge = this.hash(
        learningReviewerEnrollmentPayload({
          projectId: binding.projectId,
          authorityPublicKey: binding.authorityPublicKey,
          reviewer: binding.reviewer,
          publicKey: binding.publicKey,
        })
      );
      if (
        binding.enrollmentChallenge !== expectedChallenge ||
        !this.signatures.verify(
          authority.authorityPublicKey,
          expectedChallenge,
          binding.enrollmentSignature
        )
      ) {
        throw new Error(
          'Invalid or tampered project trust authority signature on learning reviewer enrollment.'
        );
      }
    }
    return records.sort((a, b) => a.reviewer.localeCompare(b.reviewer));
  }
  async registerReviewer(input: {
    reviewer: string;
    publicKey: string;
    authoritySignature: string;
  }) {
    const authority = await this.resolveAuthority(true);
    if (!authority) {
      throw new Error(
        'Project trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    const reviewer = assertLearningHumanReviewer(input.reviewer);
    const publicKey = ed25519PublicKey(input.publicKey);
    const enrollmentSignature = ed25519Signature(input.authoritySignature);
    const enrollmentChallenge = this.hash(
      learningReviewerEnrollmentPayload({
        projectId: this.scope.projectId,
        authorityPublicKey: authority.authorityPublicKey,
        reviewer,
        publicKey,
      })
    );
    if (
      !this.signatures.verify(
        authority.authorityPublicKey,
        enrollmentChallenge,
        enrollmentSignature
      )
    ) {
      throw new Error(
        'Invalid project trust authority Ed25519 signature for learning reviewer enrollment (unauthorized key registration).'
      );
    }
    const binding = validateLearningReviewerBinding({
      schemaVersion: 2,
      id: this.slotId('learning-reviewer', [this.scope.projectId, reviewer.toLowerCase()]),
      projectId: this.scope.projectId,
      reviewer,
      publicKey,
      keyFingerprint: this.hash(['ed25519-spki', publicKey]),
      authorityPublicKey: authority.authorityPublicKey,
      enrollmentChallenge,
      enrollmentSignature,
      registeredAt: this.now(),
    });
    try {
      await this.reviewers.append(binding);
    } catch (error) {
      if (isAlreadyExists(error)) {
        throw new Error('Learning reviewer is already registered; reviewer keys are immutable.');
      }
      throw error;
    }
    return binding;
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
    const reviewerList = await this.listReviewers();
    const reviewerMap = new Map(reviewerList.map((b) => [b.reviewer.toLowerCase(), b]));
    const records = (await this.reviews.list()).map(validateReview);
    const ids = new Set<string>();
    for (const r of records) {
      if (
        r.projectId !== this.scope.projectId ||
        r.id !== this.slotId('learning-review', r.proposalId) ||
        ids.has(r.id)
      )
        throw new Error('Invalid learning review identity or scope.');
      const binding = reviewerMap.get(r.reviewer.toLowerCase());
      if (!binding || binding.publicKey !== r.reviewerPublicKey) {
        throw new Error(
          'Unauthenticated or tampered learning review receipt (unknown reviewer or key mismatch).'
        );
      }
      const expectedChallenge = this.hash(learningReviewChallengePayload(r));
      if (r.challenge !== expectedChallenge) {
        throw new Error('Tampered learning review challenge digest detected.');
      }
      if (!this.signatures.verify(binding.publicKey, expectedChallenge, r.signature)) {
        throw new Error('Invalid or tampered Ed25519 signature on learning review receipt.');
      }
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
  private async prepareReviewContext(input: {
    proposalId: string;
    decision: string;
    reviewer: string;
    note: string;
    recordedAt?: string;
    workflow?: string;
  }) {
    digest(input.proposalId);
    if (input.decision !== 'accept' && input.decision !== 'dismiss') {
      throw new Error('Invalid learning review decision; expected accept or dismiss.');
    }
    const reviewerLabel = assertLearningHumanReviewer(input.reviewer);
    const note = shortText(input.note);
    const recordedAt = input.recordedAt ? instant(input.recordedAt) : this.now();
    const proposal = (await this.proposals(input.workflow)).find((p) => p.id === input.proposalId);
    if (!proposal)
      throw new Error('Proposal not current for this project/filter; regenerate proposals.');
    if (proposal.review)
      throw new Error('Proposal already reviewed; new evidence creates a new proposal.');
    const binding = (await this.listReviewers()).find(
      (b) => b.reviewer.toLowerCase() === reviewerLabel.toLowerCase()
    );
    if (!binding) {
      throw new Error(
        'Learning reviewer is not registered with a trusted Ed25519 public key; run kyn learning reviewer add first.'
      );
    }
    const challenge = this.hash(
      learningReviewChallengePayload({
        projectId: this.scope.projectId,
        worktreeId: this.scope.worktreeId,
        proposalId: input.proposalId,
        decision: input.decision,
        reviewer: binding.reviewer,
        reviewerPublicKey: binding.publicKey,
        note,
        recordedAt,
      })
    );
    return { binding, note, recordedAt, decision: input.decision, challenge };
  }
  async reviewChallenge(input: {
    proposalId: string;
    decision: string;
    reviewer: string;
    note: string;
    recordedAt?: string;
    workflow?: string;
  }) {
    const ctx = await this.prepareReviewContext(input);
    return {
      schemaVersion: 1 as const,
      projectId: this.scope.projectId,
      worktreeId: this.scope.worktreeId,
      proposalId: input.proposalId,
      decision: ctx.decision,
      reviewer: ctx.binding.reviewer,
      keyFingerprint: ctx.binding.keyFingerprint,
      note: ctx.note,
      recordedAt: ctx.recordedAt,
      challenge: ctx.challenge,
    };
  }
  async review(input: {
    proposalId: string;
    decision: string;
    reviewer: string;
    note: string;
    recordedAt: string;
    signature: string;
    workflow?: string;
  }) {
    const ctx = await this.prepareReviewContext(input);
    const signature = ed25519Signature(input.signature);
    if (!this.signatures.verify(ctx.binding.publicKey, ctx.challenge, signature)) {
      throw new Error(
        'Invalid Ed25519 signature for learning review challenge (possible wrong key, forged identity, tampered metadata, or replay).'
      );
    }
    const record = validateReview({
      schemaVersion: 2,
      id: this.slotId('learning-review', input.proposalId),
      ...this.scope,
      recordedAt: ctx.recordedAt,
      proposalId: input.proposalId,
      decision: ctx.decision,
      reviewer: ctx.binding.reviewer,
      reviewerPublicKey: ctx.binding.publicKey,
      challenge: ctx.challenge,
      signature,
      note: ctx.note,
    });
    await this.reviews.append(record);
    return { ...record, policyChanged: false };
  }
}
