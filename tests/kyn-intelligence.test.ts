import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IntelligenceService } from '../src/application/intelligence/service.js';
import { KnowledgeService } from '../src/application/knowledge/service.js';
import {
  auditKnowledgeCorpus,
  buildPreventiveAdvice,
  buildPromotionProposalDraft,
  correlateIntelligence,
  validateKnowledgePromotionRecord,
  type IntelligenceKnowledgeNoteMeta,
} from '../src/domain/intelligence/model.js';
import { validateHarnessEvent } from '../src/domain/harness/model.js';
import { validateContract } from '../src/domain/control/model.js';
import type { QualityRun, Specification } from '../src/domain/quality/model.js';
import { connectKnowledge } from '../src/infrastructure/knowledge/workspace.js';
import { FileRecordRepository } from '../src/infrastructure/storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../src/infrastructure/storage/stable-id.js';

const projectId = 'a'.repeat(64);
const vaultId = 'f'.repeat(64);
const worktreeId = 'b'.repeat(64);
const snapshot = 'c'.repeat(64);
const configDigest = 'd'.repeat(64);
const now = '2026-12-28T15:00:00.000Z';
const specId = '11111111-1111-4111-8111-111111111111';
const harnessId = '22222222-2222-4222-8222-222222222222';
const harnessId2 = '22222222-2222-4222-8222-222222222223';

const spec: Specification = {
  schemaVersion: 1,
  id: specId,
  projectId,
  createdAt: now,
  workflow: 'pix-retry',
  title: 'Pix retry',
  objective: 'Idempotent queue retry',
  criteria: [{ id: 'check', description: 'Gate', gates: ['tests'] }],
};

function makeRun(
  suffix: string,
  passed = false,
  invalidReason: QualityRun['invalidReason'] = null
): QualityRun {
  return {
    schemaVersion: 1,
    id: `33333333-3333-4333-8333-33333333333${suffix}`,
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
        durationMs: 120,
        stdoutDigest: snapshot,
        stderrDigest: snapshot,
        outputBytes: 64,
        diagnostics: ['PRIVATE_RAW_DIAGNOSTIC'],
      },
    ],
    invalidReason,
    finishedAt: now,
  };
}

const started1 = validateHarnessEvent({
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
    workflow: 'pix-retry',
    agent: 'codex',
    session: 's1',
    maxAttempts: 3,
    timeoutMinutes: 60,
    snapshot,
    checkpointId: null,
  },
});
const failed1 = validateHarnessEvent({
  ...started1,
  id: '44444444-4444-4444-8444-444444444441',
  seq: 2,
  at: '2026-12-28T15:01:00.000Z',
  type: 'failed',
  data: { reason: 'PRIVATE_INTERRUPTION', checkpointId: null },
});
const started2 = validateHarnessEvent({
  ...started1,
  id: harnessId2,
  runId: harnessId2,
  seq: 1,
  at: '2026-12-28T15:02:00.000Z',
});
const paused2 = validateHarnessEvent({
  ...started2,
  id: '44444444-4444-4444-8444-444444444442',
  seq: 2,
  at: '2026-12-28T15:03:00.000Z',
  type: 'paused',
  data: { reason: 'PRIVATE_PAUSE', checkpointId: '55555555-5555-4555-8555-555555555555' },
});

const policy = {
  reads: ['src/**'],
  writes: ['src/**'],
  deny: ['src/private/**'],
  commands: [],
  tools: [],
  tokenLimit: null,
  costLimitMicros: null,
  designReview: false,
};
const contract1 = validateContract({
  id: stableRecordId('contract', harnessId),
  harnessId,
  specId,
  projectId,
  worktreeId,
  baseline: '1'.repeat(40),
  branch: 'main',
  createdAt: now,
  policy,
});
const contract2 = validateContract({
  id: stableRecordId('contract', harnessId2),
  harnessId: harnessId2,
  specId,
  projectId,
  worktreeId,
  baseline: '1'.repeat(40),
  branch: 'main',
  createdAt: now,
  policy,
});

const approvedNote: IntelligenceKnowledgeNoteMeta = {
  path: 'licoes/pix-retry-approved.md',
  noteId: 'pix-retry-approved',
  title: 'Pix retry idempotency key',
  type: 'lesson',
  declaredStatus: 'proposed',
  reviewStatus: 'approved',
  reviewReceiptId: '77777777-7777-4777-8777-777777777777',
  visibility: 'project',
  isProposal: false,
  tags: ['pix', 'retry'],
  provenance: [{ kind: 'git', path: 'src/retry.ts', digest: '1'.repeat(64) }],
  sha256: '2'.repeat(64),
  bytes: 120,
  content: '# Pix retry\nUse idempotency key before enqueueing retry jobs.\n',
};

const staleNote: IntelligenceKnowledgeNoteMeta = {
  path: 'licoes/pix-retry-stale.md',
  noteId: 'pix-retry-stale',
  title: 'Old pix retry note',
  type: 'lesson',
  declaredStatus: 'accepted',
  reviewStatus: 'stale',
  reviewReceiptId: '77777777-7777-4777-8777-777777777778',
  visibility: 'project',
  isProposal: false,
  tags: ['pix', 'retry'],
  provenance: [{ kind: 'quality-run', ref: '33333333-3333-4333-8333-333333333334' }],
  sha256: '3'.repeat(64),
  bytes: 90,
  content: '# Old stale secret body must never appear in advice\n',
};

const privateNote: IntelligenceKnowledgeNoteMeta = {
  path: 'licoes/private-pix-secret.md',
  noteId: 'private-pix-secret',
  title: 'CONFIDENTIAL_PRIVATE_TITLE',
  type: 'lesson',
  declaredStatus: 'accepted',
  reviewStatus: 'approved',
  reviewReceiptId: '77777777-7777-4777-8777-777777777779',
  visibility: 'private',
  isProposal: false,
  tags: ['pix', 'retry'],
  provenance: [{ kind: 'git', path: 'src/private.ts' }],
  sha256: '4'.repeat(64),
  bytes: 60,
  content: '# CONFIDENTIAL_PRIVATE_BODY pix retry\n',
};

describe('Intelligence Engine domain (v0.11.0)', () => {
  it('correlates Quality, Harness, Control and Knowledge without leaking raw logs or private notes', () => {
    const result = correlateIntelligence(
      {
        specs: [spec],
        runs: [
          makeRun('1', false),
          makeRun('2', false),
          makeRun('3', false, 'snapshot_unavailable'),
          makeRun('4', false, 'snapshot_unavailable'),
        ],
        completions: [],
        histories: [
          [started1, failed1],
          [started2, paused2],
        ],
        contracts: [contract1, contract2],
        contractEvidence: [],
        controlBlockersByContract: {
          [contract1.id]: ['scope_or_security_findings'],
          [contract2.id]: ['scope_or_security_findings'],
        },
        vaultInitialized: true,
        vaultId,
        knowledgeNotes: [approvedNote, staleNote, privateNote],
        privateNotesOmitted: 1,
        promotions: [],
        repoFileDigests: new Map<string, string | null>([['src/retry.ts', '9'.repeat(64)]]),
      },
      { projectId, now, hash: hashRecord }
    );

    const raw = JSON.stringify(result);
    expect(raw).not.toContain('PRIVATE_');
    expect(raw).not.toContain('CONFIDENTIAL_PRIVATE_');
    expect(result.policyChanged).toBe(false);
    expect(result.authority).toBe('none');

    const kinds = result.patterns.map((p) => p.kind).sort();
    expect(kinds).toEqual([
      'recurring_control_blocker',
      'recurring_gate_failure',
      'recurring_harness_interruption',
      'recurring_quality_invalidation',
    ]);

    const gatePattern = result.patterns.find((p) => p.kind === 'recurring_gate_failure')!;
    expect(gatePattern.occurrences).toBe(2);
    expect(gatePattern.correlated.relatedApprovedNotes).toEqual([approvedNote.path]);
    expect(gatePattern.correlated.relatedStaleNotes).toEqual([staleNote.path]);

    expect(result.metrics.coverage.privateNotesOmitted).toBe(1);
    expect(result.metrics.coverage.workflowCoverageRatio).toBe(1);
    expect(result.metrics.obsolescence.staleNotes).toBe(1);
    expect(result.metrics.obsolescence.notesWithInvalidEvidence).toBe(2);
    expect(result.metrics.obsolescence.stalenessRatio).toBe(0.5);

    const draft = buildPromotionProposalDraft({ pattern: gatePattern });
    expect(draft.authorRole).toBe('agent');
    expect(draft.visibility).toBe('project');
    expect(draft.provenance.length).toBeGreaterThan(0);

    const promo = validateKnowledgePromotionRecord({
      schemaVersion: 1,
      id: stableRecordId('intelligence-promotion', [projectId, vaultId, gatePattern.patternKey]),
      projectId,
      vaultId,
      worktreeId,
      createdAt: now,
      patternId: gatePattern.patternId,
      patternKey: gatePattern.patternKey,
      kind: gatePattern.kind,
      workflow: gatePattern.workflow,
      target: gatePattern.target,
      evidenceDigest: gatePattern.evidenceDigest,
      proposalId: '88888888-8888-4888-8888-888888888888',
      noteId: draft.id,
      path: `propostas/${draft.id}.md`,
    });
    expect(promo.path.startsWith('propostas/')).toBe(true);
  });

  it('audits stale approvals, declared-accepted without receipt, invalidated runs and drifted repo digests', () => {
    const repoDigests = new Map<string, string | null>([['src/retry.ts', '9'.repeat(64)]]);
    const audit = auditKnowledgeCorpus({
      projectId,
      vaultId,
      now,
      notes: [approvedNote, staleNote, privateNote],
      privateNotesOmitted: 1,
      specs: [spec],
      runs: [makeRun('4', false, 'snapshot_unavailable')],
      histories: [[started1, failed1]],
      contracts: [contract1],
      repoFileDigests: repoDigests,
    });

    const raw = JSON.stringify(audit);
    expect(raw).not.toContain('CONFIDENTIAL_PRIVATE_');
    expect(audit.notesMutated).toBe(false);
    expect(audit.policyChanged).toBe(false);
    expect(audit.summary.privateNotesOmitted).toBe(1);
    expect(audit.staleNotes).toEqual([staleNote.path]);
    expect(audit.declaredAcceptedWithoutReceipt).toEqual([staleNote.path]);
    expect(audit.invalidEvidence.map((e) => e.reason).sort()).toEqual([
      'changed_provenance_digest',
      'invalidated_quality_run',
    ]);
    expect(audit.reviewNeeded[0].priority).toBe('high');
  });

  it('builds budgeted preventive advice strictly from approved project notes and warns on stale notes', () => {
    const correlated = correlateIntelligence(
      {
        specs: [spec],
        runs: [makeRun('1', false), makeRun('2', false)],
        completions: [],
        histories: [[started1, failed1]],
        contracts: [contract1],
        contractEvidence: [],
        vaultInitialized: true,
        vaultId,
        knowledgeNotes: [approvedNote, staleNote, privateNote],
        privateNotesOmitted: 1,
        promotions: [],
        repoFileDigests: new Map<string, string | null>([['src/retry.ts', '9'.repeat(64)]]),
      },
      { projectId, now, hash: hashRecord }
    );

    const advice = buildPreventiveAdvice({
      projectId,
      now,
      task: 'implement pix retry idempotency',
      workflow: 'pix-retry',
      patterns: correlated.patterns,
      notes: [approvedNote, staleNote, privateNote],
      privateNotesOmitted: 1,
      maxResults: 5,
      maxChars: 12_000,
    });
    const raw = JSON.stringify(advice, null, 2);
    expect(raw.length).toBeLessThanOrEqual(12_000);
    expect(raw).not.toContain('CONFIDENTIAL_PRIVATE_');
    expect(raw).not.toContain('Old stale secret body');
    expect(advice.approvedGuidance.map((g) => g.path)).toEqual([approvedNote.path]);
    expect(advice.staleWarnings.map((w) => w.path)).toEqual([staleNote.path]);
    expect(advice.recurringWarnings.length).toBeGreaterThanOrEqual(1);
    expect(advice.budget.budgetScope).toBe('full-json-response');
    expect(advice.budget.responseChars).toBe(raw.length);
    expect(advice.policyChanged).toBe(false);
    expect(advice.authority).toBe('none');

    expect(() =>
      buildPreventiveAdvice({
        projectId,
        now,
        task: 'pix retry',
        patterns: correlated.patterns,
        notes: [approvedNote],
        privateNotesOmitted: 0,
        maxChars: 200,
      })
    ).toThrow(/mandatory/i);
  });

  it('reads a single consistent vault snapshot and fails closed on mismatched approved content', async () => {
    const base = mkdtempSync(join(tmpdir(), 'kyn-intel-snapshot-'));
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    try {
      mkdirSync(vault);
      mkdirSync(project);
      mkdirSync(stateHome);
      execFileSync('git', ['-C', project, 'init', '-b', 'main']);

      const ctx = await connectKnowledge(project, stateHome);
      const authority = generateKeyPairSync('ed25519');
      const bob = generateKeyPairSync('ed25519');
      const authPub = authority.publicKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64');
      const bobPub = bob.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

      let readCalls = 0;
      let tamperBody = false;
      const spyGateway = {
        prepareVault: ctx.vaultGateway.prepareVault.bind(ctx.vaultGateway),
        writeProposalNote: ctx.vaultGateway.writeProposalNote.bind(ctx.vaultGateway),
        readProposalNote: ctx.vaultGateway.readProposalNote.bind(ctx.vaultGateway),
        removeUnrecordedProposalNote: ctx.vaultGateway.removeUnrecordedProposalNote.bind(
          ctx.vaultGateway
        ),
        readVaultHeadMirror: ctx.vaultGateway.readVaultHeadMirror?.bind(ctx.vaultGateway),
        writeVaultHeadMirror: ctx.vaultGateway.writeVaultHeadMirror?.bind(ctx.vaultGateway),
        readCorpus: async (cfg: Parameters<typeof ctx.vaultGateway.readCorpus>[0]) => {
          readCalls++;
          const res = await ctx.vaultGateway.readCorpus(cfg);
          if (readCalls > 1 && tamperBody) {
            return {
              ...res,
              notes: res.notes.map((n) => ({
                ...n,
                // Malicious/racy swap: stale sha256 paired with NEW unapproved content!
                content: n.content + '\nINJECTED_TOCTOU_PAYLOAD\n',
              })),
            };
          }
          return res;
        },
      };

      const knowledge = new KnowledgeService(
        ctx.configStore,
        spyGateway,
        ctx.projectId,
        () => now,
        ctx.proposalStore,
        ctx.reviewStore,
        ctx.newId,
        ctx.worktreeId,
        ctx.reviewerStore,
        ctx.signatures,
        ctx.hash,
        ctx.stableId,
        ctx.authorityStore,
        ctx.headStore,
        ctx.anchorGateway,
        ctx.legacyV1Inspector,
        ctx.sha256Text
      );

      const init = await knowledge.init({ vaultPath: vault, namespace: 'snap-test' });
      const noteRel = 'licoes/pix-snap.md';
      const approvedText = '# Pix retry snapshot\nSafe approved guidance.\n';
      writeFileSync(join(init.corpusRoot, noteRel), approvedText);
      const approvedSha = createHash('sha256')
        .update(Buffer.from(approvedText, 'utf8'))
        .digest('hex');

      await knowledge.initAuthority({ publicKey: authPub });
      const enrollCh = await knowledge.reviewerEnrollmentChallenge({
        reviewer: 'human:bob',
        publicKey: bobPub,
      });
      await knowledge.registerReviewer({
        reviewer: 'human:bob',
        publicKey: bobPub,
        authoritySignature: sign(
          null,
          Buffer.from(enrollCh.challenge, 'utf8'),
          authority.privateKey
        ).toString('base64'),
      });
      const revCh = await knowledge.reviewChallenge({
        path: noteRel,
        decision: 'approve',
        digest: approvedSha,
        reviewer: 'human:bob',
        note: 'Verified single snapshot',
      });
      await knowledge.review({
        path: noteRel,
        decision: 'approve',
        digest: approvedSha,
        reviewer: 'human:bob',
        note: revCh.note,
        recordedAt: revCh.recordedAt,
        signature: sign(null, Buffer.from(revCh.challenge, 'utf8'), bob.privateKey).toString(
          'base64'
        ),
      });

      const intel = new IntelligenceService(
        { projectId: ctx.projectId, worktreeId: ctx.worktreeId },
        { auditHistory: async () => ({ specs: [], runs: [], completions: [] }) },
        { auditHistory: async () => [] },
        {
          auditHistory: async () => ({ contracts: [], evidence: [] }),
          audit: async () => {
            throw new Error('unused');
          },
        },
        knowledge,
        () => knowledge.snapshotForIntelligence(),
        { sha256: async () => null },
        new FileRecordRepository(
          ctx.workspace.storage.base,
          [...ctx.workspace.storage.prefix, 'intelligence', 'v1', 'promotions'],
          validateKnowledgePromotionRecord,
          'knowledge promotion',
          16_384,
          ctx.workspace.storage.createBase
        ),
        hashRecord,
        stableRecordId,
        () => now
      );

      // Each Intelligence query reads the vault corpus EXACTLY once.
      readCalls = 0;
      const advice = await intel.advise({ task: 'pix retry snapshot' });
      expect(readCalls).toBe(1);
      expect(advice.approvedGuidance.map((g) => g.path)).toEqual([noteRel]);

      readCalls = 0;
      await intel.correlate();
      expect(readCalls).toBe(1);

      readCalls = 0;
      await intel.metrics();
      expect(readCalls).toBe(1);

      readCalls = 0;
      await intel.auditKnowledge();
      expect(readCalls).toBe(1);

      // If a gateway swaps content without updating sha256, snapshot verification fails closed.
      readCalls = 1;
      tamperBody = true;
      await expect(knowledge.snapshotForIntelligence()).rejects.toThrow(
        /snapshot integrity mismatch/i
      );

      // When edited legitimately on disk, advice sees stale and never attaches the edited body.
      tamperBody = false;
      writeFileSync(join(init.corpusRoot, noteRel), approvedText + '\nEDITED_ON_DISK\n');
      const staleAdvice = await intel.advise({ task: 'pix retry snapshot' });
      expect(staleAdvice.approvedGuidance).toHaveLength(0);
      expect(staleAdvice.staleWarnings.map((w) => w.path)).toEqual([noteRel]);
      expect(JSON.stringify(staleAdvice)).not.toContain('EDITED_ON_DISK');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
