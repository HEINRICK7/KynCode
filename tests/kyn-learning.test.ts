import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LearningService } from '../src/application/learning/service.js';
import { analyze, suggestions, type AuditInput } from '../src/domain/learning/analytics.js';
import {
  assertLearningHumanReviewer,
  learningReviewChallengePayload,
  validateLearningReviewerBinding,
  validateReview,
  validateUsageDraft,
} from '../src/domain/learning/records.js';
import { validateRegistryManifest } from '../src/domain/registry/model.js';
import { connectKnowledge } from '../src/infrastructure/knowledge/workspace.js';
import { connectLearning } from '../src/infrastructure/learning/workspace.js';
import { hashRecord, stableRecordId } from '../src/infrastructure/storage/stable-id.js';
import { ed25519Verifier } from '../src/infrastructure/runtime/workspace.js';
import { FileRecordRepository } from '../src/infrastructure/storage/file-record-repository.js';
import type { QualityRun, Specification } from '../src/domain/quality/model.js';
import { validateHarnessEvent } from '../src/domain/harness/model.js';
import { validateKnowledgeTrustAuthority } from '../src/domain/knowledge/model.js';
const projectId = 'a'.repeat(64),
  worktreeId = 'b'.repeat(64),
  snapshot = 'c'.repeat(64),
  configDigest = 'd'.repeat(64);
const specId = '11111111-1111-4111-8111-111111111111',
  harnessId = '22222222-2222-4222-8222-222222222222';
const now = '2026-12-28T10:00:00.000Z';
const spec: Specification = {
  schemaVersion: 1,
  id: specId,
  projectId,
  createdAt: now,
  workflow: 'pix',
  title: 'Pix',
  objective: 'Deduplicate',
  criteria: [{ id: 'check', description: 'Test', gates: ['tests'] }],
};
function run(
  n: number,
  passed = false,
  invalidReason: QualityRun['invalidReason'] = null
): QualityRun {
  return {
    schemaVersion: 1,
    id: '33333333-3333-4333-8333-33333333333' + n,
    specId,
    projectId,
    worktreeId,
    specDigest: 'e'.repeat(64),
    configDigest,
    before: snapshot,
    after: invalidReason ? null : snapshot,
    gateIds: ['tests'],
    results: [
      {
        gateId: 'tests',
        status: passed ? 'passed' : 'failed',
        exitCode: passed ? 0 : 7,
        durationMs: 100,
        stdoutDigest: snapshot,
        stderrDigest: snapshot,
        outputBytes: 50,
        diagnostics: ['PRIVATE_CANARY'],
      },
    ],
    invalidReason,
    finishedAt: now,
  };
}
const started = validateHarnessEvent({
  schemaVersion: 1,
  id: harnessId,
  runId: harnessId,
  seq: 1,
  at: now,
  projectId,
  worktreeId,
  type: 'started',
  data: {
    specId,
    workflow: 'pix',
    agent: 'codex',
    session: 's1',
    maxAttempts: 3,
    timeoutMinutes: 60,
    snapshot,
    checkpointId: null,
  },
});
const failed = validateHarnessEvent({
  ...started,
  id: '44444444-4444-4444-8444-444444444444',
  seq: 2,
  at: '2026-12-28T10:01:00.000Z',
  type: 'failed',
  data: { reason: 'PRIVATE_REASON', checkpointId: null },
});
const resumed = validateHarnessEvent({
  ...started,
  id: '55555555-5555-4555-8555-555555555555',
  seq: 3,
  at: '2026-12-28T10:02:00.000Z',
  type: 'resumed',
  data: { session: 's2', snapshot, checkpointId: '66666666-6666-4666-8666-666666666666' },
});
const input: AuditInput = {
  specs: [spec],
  runs: [run(1), run(2), run(3, true), run(4, false, 'snapshot_unavailable')],
  completions: [],
  histories: [[started, failed, resumed]],
  usage: [],
};
describe('evidence-based learning', () => {
  it('counts quality runs once, distinguishes invalidation and does not expose raw diagnostics', () => {
    const report = analyze(input, now);
    expect(report.quality).toMatchObject({ runs: 4, passed: 1, failed: 2, invalidated: 1 });
    expect(report.harness).toMatchObject({ runs: 1, attempts: 2, retries: 1, reportedFailures: 1 });
    expect(report.usage).toMatchObject({
      attempts: 2,
      tokenAttempts: 0,
      costAttempts: 0,
      reportedInputTokens: null,
      reportedCostMicrosUsd: null,
    });
    expect(JSON.stringify(report)).not.toContain('PRIVATE_');
    const proposed = suggestions(report);
    expect(proposed).toHaveLength(1);
    expect(proposed[0].evidenceIds).toEqual([run(1).id, run(2).id]);
    expect(JSON.stringify(proposed)).not.toContain('PRIVATE_');
  });
  it('reports missing usage separately from zero and flags incomplete budget coverage', () => {
    const usage = validateUsageDraft({
      harnessId,
      attempt: 1,
      source: 'provider_report',
      reference: 'receipt-1',
      model: 'model-a',
      inputTokens: 100,
      outputTokens: 20,
      costMicrosUsd: 150,
    });
    const report = analyze(
      {
        ...input,
        usage: [
          {
            ...usage,
            id: '77777777-7777-4777-8777-777777777777',
            schemaVersion: 1,
            projectId,
            worktreeId,
            recordedAt: now,
          },
        ],
      },
      now,
      undefined,
      { tokens: 1000, costMicrosUsd: 100 }
    );
    expect(report.usage).toMatchObject({
      tokenAttempts: 1,
      costAttempts: 1,
      reportedInputTokens: 100,
      reportedOutputTokens: 20,
      reportedCostMicrosUsd: 150,
    });
    expect(report.usage.budgets.tokens?.status).toBe('unknown_incomplete');
    expect(report.usage.budgets.costMicrosUsd?.status).toBe('reported_exceeded');
  });
  it('rejects unusable usage, incomplete token pairs and unsafe metadata', () => {
    const base = {
      harnessId,
      attempt: 1,
      source: 'operator_report',
      reference: 'ref-1',
      model: 'model-a',
      inputTokens: 0,
      outputTokens: 0,
      costMicrosUsd: null,
    };
    expect(validateUsageDraft(base).inputTokens).toBe(0);
    for (const invalid of [
      { inputTokens: -1 },
      { inputTokens: null },
      { attempt: 0 },
      { costMicrosUsd: NaN },
      { reference: 'api_key=abcdefghijklmnop' },
      { inputTokens: null, outputTokens: null, costMicrosUsd: null },
    ]) {
      expect(() => validateUsageDraft({ ...base, ...invalid })).toThrow();
    }
  });
});
describe('registry manifest', () => {
  const entry = {
    id: 'review',
    kind: 'skill',
    description: 'Review business rules',
    enabled: true,
    capabilities: ['review'],
    source: { kind: 'local', path: 'skills/review/SKILL.md' },
  };
  it('accepts explicit local skill or remote metadata but refuses sensitive paths and credentials', () => {
    expect(validateRegistryManifest({ schemaVersion: 1, entries: [entry] })).toHaveLength(1);
    expect(
      validateRegistryManifest({
        schemaVersion: 1,
        entries: [
          {
            ...entry,
            kind: 'mcp',
            source: { kind: 'remote', url: 'https://example.invalid/mcp', revision: 'v1' },
          },
        ],
      })
    ).toHaveLength(1);
    for (const path of [
      '../SKILL.md',
      '.env',
      'skills/review/.env.md',
      'skills/review/credentials.md',
      '/tmp/SKILL.md',
      'skills//SKILL.md',
    ]) {
      expect(() =>
        validateRegistryManifest({
          schemaVersion: 1,
          entries: [{ ...entry, source: { kind: 'local', path } }],
        })
      ).toThrow();
    }
    for (const url of [
      'http://example.invalid/mcp',
      'https://user:pass@example.invalid/mcp',
      'https://example.invalid/mcp?token=abc',
      'file:///tmp/a',
    ]) {
      expect(() =>
        validateRegistryManifest({
          schemaVersion: 1,
          entries: [{ ...entry, kind: 'mcp', source: { kind: 'remote', url, revision: 'v1' } }],
        })
      ).toThrow();
    }
    expect(() => validateRegistryManifest({ schemaVersion: 1, entries: [entry, entry] })).toThrow();
  });
});

describe('metrics invariants', () => {
  it('does not combine recurrence across a changed gate configuration', () => {
    const result = analyze(
      { ...input, runs: [run(1), { ...run(2), configDigest: 'f'.repeat(64) }] },
      now
    );
    expect(result.quality.gates).toHaveLength(2);
    expect(suggestions(result)).toHaveLength(0);
  });
  it('distinguishes fully covered zero-cost use from missing data and filters workflows', () => {
    const usage = validateUsageDraft({
      harnessId,
      attempt: 1,
      source: 'operator_report',
      reference: 'zero-receipt',
      model: 'local-model',
      inputTokens: 0,
      outputTokens: 0,
      costMicrosUsd: 0,
    });
    const record = {
      ...usage,
      id: '77777777-7777-4777-8777-777777777777',
      schemaVersion: 1 as const,
      projectId,
      worktreeId,
      recordedAt: now,
    };
    const closed = { ...input, histories: [[started, failed]], usage: [record] };
    const report = analyze(closed, now, 'pix', { tokens: 0, costMicrosUsd: 0 });
    expect(report.usage.budgets.tokens?.status).toBe('within_reported');
    expect(report.usage.reportedCostMicrosUsd).toBe(0);
    expect(analyze(closed, now, 'unrelated').usage.reportedCostMicrosUsd).toBeNull();
    expect(() => analyze({ ...closed, usage: [record, record] }, now)).toThrow(
      /unique closed attempt/i
    );
    expect(() => analyze({ ...closed, histories: [] }, now)).toThrow(/unique closed attempt/i);
  });
});

describe('Ed25519 authenticated learning reviews', () => {
  it('rejects unsigned v1 reviews, agent identities, wrong signatures and metadata tampering', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const attacker = generateKeyPairSync('ed25519');
    const pubBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const proposalId = 'e'.repeat(64);
    const challenge = hashRecord(
      learningReviewChallengePayload({
        projectId,
        worktreeId,
        proposalId,
        decision: 'accept',
        reviewer: 'human:alice',
        reviewerPublicKey: pubBase64,
        note: 'Investigate regression',
        recordedAt: now,
      })
    );
    const sigBase64 = sign(null, Buffer.from(challenge, 'utf8'), privateKey).toString('base64');
    const wrongSig = sign(null, Buffer.from(challenge, 'utf8'), attacker.privateKey).toString(
      'base64'
    );

    // Unsigned schemaVersion 1 must be refused.
    expect(() =>
      validateReview({
        schemaVersion: 1,
        id: stableRecordId('learning-review', proposalId),
        projectId,
        worktreeId,
        recordedAt: now,
        proposalId,
        decision: 'accept',
        note: 'Unsigned legacy',
      })
    ).toThrow(/unexpected or missing|unsigned|schemaVersion 2/i);

    for (const bad of ['agent:codex', 'codex', 'claude', 'antigravity', 'gemini', 'copilot']) {
      expect(() => assertLearningHumanReviewer(bad)).toThrow(/self-approval|agent/i);
    }

    const valid = validateReview({
      schemaVersion: 2,
      id: stableRecordId('learning-review', proposalId),
      projectId,
      worktreeId,
      recordedAt: now,
      proposalId,
      decision: 'accept',
      reviewer: 'human:alice',
      reviewerPublicKey: pubBase64,
      challenge,
      signature: sigBase64,
      note: 'Investigate regression',
    });
    expect(ed25519Verifier.verify(valid.reviewerPublicKey, valid.challenge, valid.signature)).toBe(
      true
    );
    expect(ed25519Verifier.verify(valid.reviewerPublicKey, valid.challenge, wrongSig)).toBe(false);

    // Tampered note changes challenge digest and fails verification.
    const tamperedChallenge = hashRecord(
      learningReviewChallengePayload({ ...valid, note: 'Tampered note' })
    );
    expect(tamperedChallenge).not.toBe(valid.challenge);
    expect(
      ed25519Verifier.verify(valid.reviewerPublicKey, tamperedChallenge, valid.signature)
    ).toBe(false);
  });

  it('reuses the shared project trust authority for reviewer enrollment and preserves legacy v1 unsigned reviews without auto-trust', async () => {
    const temps: string[] = [];
    const root = mkdtempSync(join(tmpdir(), 'kyn-learning-auth-'));
    temps.push(root);
    try {
      execFileSync('git', ['-C', root, 'init', '-b', 'main']);
      const knowledge = await connectKnowledge(root);
      const authority = generateKeyPairSync('ed25519');
      const rogueAuthority = generateKeyPairSync('ed25519');
      const alice = generateKeyPairSync('ed25519');
      const authPub = authority.publicKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64');
      const alicePub = alice.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

      const learning = await connectLearning(root);
      // Cannot enroll reviewer before shared project trust authority is configured.
      await expect(
        learning.reviewerEnrollmentChallenge({ reviewer: 'human:alice', publicKey: alicePub })
      ).rejects.toThrow(/trust authority is not configured/i);

      await knowledge.authorityStore.save(
        validateKnowledgeTrustAuthority({
          schemaVersion: 1,
          projectId: knowledge.projectId,
          authorityPublicKey: authPub,
          authorityFingerprint: hashRecord(['ed25519-spki', authPub]),
          configuredAt: now,
        })
      );

      const ch = await learning.reviewerEnrollmentChallenge({
        reviewer: 'human:alice',
        publicKey: alicePub,
      });
      const rogueSig = sign(
        null,
        Buffer.from(ch.challenge, 'utf8'),
        rogueAuthority.privateKey
      ).toString('base64');
      await expect(
        learning.registerReviewer({
          reviewer: 'human:alice',
          publicKey: alicePub,
          authoritySignature: rogueSig,
        })
      ).rejects.toThrow(/invalid project trust authority/i);

      const authSig = sign(null, Buffer.from(ch.challenge, 'utf8'), authority.privateKey).toString(
        'base64'
      );
      const enrolled = await learning.registerReviewer({
        reviewer: 'human:alice',
        publicKey: alicePub,
        authoritySignature: authSig,
      });
      expect(enrolled.schemaVersion).toBe(2);
      expect(await learning.listReviewers()).toHaveLength(1);

      // Tampering enrollmentSignature fails closed.
      const storageRoot = join(
        knowledge.workspace.storage.base,
        ...knowledge.workspace.storage.prefix,
        'learning'
      );
      const reviewerFile = join(storageRoot, 'v2', 'reviewers', `${enrolled.id}.json`);
      const reviewerOrig = readFileSync(reviewerFile, 'utf8');
      writeFileSync(
        reviewerFile,
        JSON.stringify({ ...JSON.parse(reviewerOrig), enrollmentSignature: rogueSig }) + '\n',
        { mode: 0o600 }
      );
      await expect(learning.listReviewers()).rejects.toThrow(/invalid or tampered/i);
      writeFileSync(reviewerFile, reviewerOrig, { mode: 0o600 });

      // Legacy unsigned v1 learning review under learning/v1/reviews is preserved untouched and NOT trusted.
      const legacyDir = join(storageRoot, 'v1', 'reviews');
      mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
      const proposal = suggestions(analyze(input, now))[0];
      const proposalId = hashRecord({ projectId: knowledge.projectId, proposal });
      const legacyId = stableRecordId('learning-review', proposalId);
      const legacyJson =
        JSON.stringify(
          {
            schemaVersion: 1,
            id: legacyId,
            projectId: knowledge.projectId,
            worktreeId: knowledge.worktreeId,
            recordedAt: now,
            proposalId,
            decision: 'accept',
            note: 'Legacy unsigned v1 review',
          },
          null,
          2
        ) + '\n';
      const legacyFile = join(legacyDir, `${legacyId}.json`);
      writeFileSync(legacyFile, legacyJson, { mode: 0o600 });

      // Dropping a schemaVersion: 1 review into learning/v2/reviews fails closed.
      const v2ReviewsDir = join(storageRoot, 'v2', 'reviews');
      mkdirSync(v2ReviewsDir, { recursive: true, mode: 0o700 });
      const rogueV1InV2 = join(v2ReviewsDir, `${legacyId}.json`);
      writeFileSync(rogueV1InV2, legacyJson, { mode: 0o600 });
      await expect(learning.reviewHistory()).rejects.toThrow(/invalid/i);
      rmSync(rogueV1InV2);

      // Build LearningService over stubbed quality/harness with the real v2 stores + shared authority.
      const svc = new LearningService(
        { projectId: knowledge.projectId, worktreeId: knowledge.worktreeId },
        {
          auditHistory: async () => ({
            specs: [{ ...spec, projectId: knowledge.projectId }],
            runs: [
              { ...run(1), projectId: knowledge.projectId, worktreeId: knowledge.worktreeId },
              { ...run(2), projectId: knowledge.projectId, worktreeId: knowledge.worktreeId },
            ],
            completions: [],
          }),
        },
        { auditHistory: async () => [] },
        new FileRecordRepository(
          knowledge.workspace.storage.base,
          [...knowledge.workspace.storage.prefix, 'learning', 'v1', 'usage'],
          (x) => x as never,
          'usage',
          16000,
          knowledge.workspace.storage.createBase
        ),
        new FileRecordRepository(
          knowledge.workspace.storage.base,
          [...knowledge.workspace.storage.prefix, 'learning', 'v2', 'reviews'],
          validateReview,
          'learning review',
          16000,
          knowledge.workspace.storage.createBase
        ),
        hashRecord,
        stableRecordId,
        () => now,
        new FileRecordRepository(
          knowledge.workspace.storage.base,
          [...knowledge.workspace.storage.prefix, 'learning', 'v2', 'reviewers'],
          validateLearningReviewerBinding,
          'learning reviewer',
          16000,
          knowledge.workspace.storage.createBase
        ),
        ed25519Verifier,
        knowledge.authorityStore
      );

      // Legacy unsigned v1 review does NOT approve the proposal.
      const current = await svc.proposals();
      expect(current).toHaveLength(1);
      expect(current[0].disposition).toBe('pending');
      expect(current[0].review).toBeNull();

      // Re-reviewing with authority-enrolled Ed25519 key succeeds into v2/ and leaves v1/ byte-identical.
      const rch = await svc.reviewChallenge({
        proposalId: current[0].id,
        decision: 'accept',
        reviewer: 'human:alice',
        note: 'Re-approved with shared authority',
      });
      const rsig = sign(null, Buffer.from(rch.challenge, 'utf8'), alice.privateKey).toString(
        'base64'
      );
      const saved = await svc.review({
        proposalId: current[0].id,
        decision: 'accept',
        reviewer: 'human:alice',
        note: rch.note,
        recordedAt: rch.recordedAt,
        signature: rsig,
      });
      expect(saved.schemaVersion).toBe(2);
      expect(readFileSync(legacyFile, 'utf8')).toBe(legacyJson);

      // Tampering repo pin .kyncode/knowledge-trust.json to a rogue authority fails closed.
      await knowledge.authorityStore.writeRepoPin({
        schemaVersion: 1,
        authorityPublicKey: rogueAuthority.publicKey
          .export({ type: 'spki', format: 'der' })
          .toString('base64'),
      });
      await expect(svc.reviewHistory()).rejects.toThrow(/mismatch/i);
    } finally {
      for (const dir of temps) rmSync(dir, { recursive: true, force: true });
    }
  });
});
