// Pure application use cases for the governed Knowledge Engine (v0.10.1).
import type { SignatureVerifier } from '../runtime/service.js';
import { instant, shortText } from '../../domain/shared/record-validation.js';
import {
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_NOTICE,
  assertHumanReviewer,
  buildKnowledgeExport,
  capIssues,
  ed25519PublicKey,
  ed25519Signature,
  indexKnowledgeCorpus,
  knowledgeHeadAnchorPayload,
  knowledgeHeadDigestPayload,
  knowledgeReviewChallengePayload,
  knowledgeReviewerEnrollmentPayload,
  parseKnowledgeNote,
  renderProposalMarkdown,
  resolveReviewStatus,
  searchKnowledgeCorpus,
  selectApprovedKnowledgeForContext,
  validateKnowledgeConfig,
  validateKnowledgeHeadAnchor,
  validateKnowledgeLocalHighWater,
  validateKnowledgeRelativePath,
  validateKnowledgeReviewReceipt,
  validateKnowledgeReviewerBinding,
  validateKnowledgeTrustAuthority,
  validateKnowledgeTrustPolicy,
  validateKnowledgeVaultHeadMirror,
  validateProposalDraft,
  validateProposalRecord,
  type KnowledgeChainHeadEntry,
  type KnowledgeConfig,
  type KnowledgeHeadAnchor,
  type KnowledgeIssue,
  type KnowledgeLocalHighWater,
  type KnowledgeNoteInput,
  type KnowledgeProposalRecord,
  type KnowledgeReviewDecision,
  type KnowledgeReviewReceipt,
  type KnowledgeReviewerBinding,
  type KnowledgeScanSummary,
  type KnowledgeTrustAuthority,
  type KnowledgeTrustPolicy,
  type KnowledgeVaultHeadMirror,
} from '../../domain/knowledge/model.js';

export interface KnowledgeConfigStore {
  load(): Promise<KnowledgeConfig | null>;
  save(config: KnowledgeConfig, allowUpdate: boolean): Promise<void>;
}

export interface KnowledgeRecordStore<T extends { id: string }> {
  list(): Promise<T[]>;
  append(record: T): Promise<void>;
}

export interface KnowledgeAuthorityStore {
  load(): Promise<KnowledgeTrustAuthority | null>;
  save(authority: KnowledgeTrustAuthority): Promise<void>;
  loadRepoPin(): Promise<KnowledgeTrustPolicy | null>;
  writeRepoPin(policy: KnowledgeTrustPolicy): Promise<void>;
}

export interface KnowledgeHeadAnchorGateway {
  readAnchor(path: string): Promise<KnowledgeHeadAnchor | null>;
  writeAnchor(path: string, anchor: KnowledgeHeadAnchor): Promise<string>;
}

export interface KnowledgeLegacyV1Inspector {
  countLegacyReviewers(): Promise<number>;
  countLegacyReviews(): Promise<number>;
}

export interface KnowledgeReadResult {
  notes: KnowledgeNoteInput[];
  rejected: KnowledgeIssue[];
  skipped: KnowledgeIssue[];
  corpusBytes: number;
  scan: Omit<
    KnowledgeScanSummary,
    'rejectedTotal' | 'rejectedOmitted' | 'skippedTotal' | 'skippedOmitted'
  >;
  maxReportedIssues?: number;
}

export interface KnowledgeVaultGateway {
  prepareVault(
    vaultPath: string,
    namespace: string,
    projectId: string,
    now: string
  ): Promise<{
    vaultRoot: string;
    corpusRoot: string;
    vaultId: string;
    createdDirectories: string[];
  }>;
  readCorpus(config: KnowledgeConfig): Promise<KnowledgeReadResult>;
  writeProposalNote(
    config: KnowledgeConfig,
    relativePath: string,
    markdown: string
  ): Promise<{ sha256: string; bytes: number }>;
  readProposalNote(
    config: KnowledgeConfig,
    relativePath: string
  ): Promise<{ content: string; sha256: string; bytes: number } | null>;
  removeUnrecordedProposalNote(
    config: KnowledgeConfig,
    relativePath: string,
    expectedSha256: string
  ): Promise<boolean>;
  readVaultHeadMirror?(config: KnowledgeConfig): Promise<KnowledgeVaultHeadMirror | null>;
  writeVaultHeadMirror?(config: KnowledgeConfig, mirror: KnowledgeVaultHeadMirror): Promise<void>;
}

function isAlreadyExists(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return true;
  return error instanceof Error && /already exists|duplicate/i.test(error.message);
}

function buildHeadMap(
  receipts: readonly KnowledgeReviewReceipt[]
): Record<string, KnowledgeChainHeadEntry> {
  const byPath = new Map<string, KnowledgeReviewReceipt>();
  for (const r of receipts) {
    const prev = byPath.get(r.path);
    if (!prev || r.sequence > prev.sequence) byPath.set(r.path, r);
  }
  const paths: Record<string, KnowledgeChainHeadEntry> = {};
  for (const path of [...byPath.keys()].sort()) {
    const latest = byPath.get(path)!;
    paths[path] = {
      sequence: latest.sequence,
      receiptId: latest.id,
      contentDigest: latest.contentDigest,
      decision: latest.decision,
      recordedAt: latest.recordedAt,
    };
  }
  return paths;
}

export class KnowledgeService {
  constructor(
    private readonly configStore: KnowledgeConfigStore,
    private readonly vaultGateway: KnowledgeVaultGateway,
    private readonly projectId: string,
    private readonly now: () => string,
    private readonly proposalStore?: KnowledgeRecordStore<KnowledgeProposalRecord>,
    private readonly reviewStore?: KnowledgeRecordStore<KnowledgeReviewReceipt>,
    private readonly newId: () => string = () => {
      throw new Error('ID generator required for knowledge mutations.');
    },
    private readonly worktreeId?: string,
    private readonly reviewerStore?: KnowledgeRecordStore<KnowledgeReviewerBinding>,
    private readonly signatures?: SignatureVerifier,
    private readonly hash?: (value: unknown) => string,
    private readonly stableId?: (namespace: string, key: unknown) => string,
    private readonly authorityStore?: KnowledgeAuthorityStore,
    private readonly headStore?: KnowledgeRecordStore<KnowledgeLocalHighWater>,
    private readonly anchorGateway?: KnowledgeHeadAnchorGateway,
    private readonly legacyV1Inspector?: KnowledgeLegacyV1Inspector,
    private readonly sha256Text?: (content: string) => string
  ) {}

  private requireCryptoDeps(): {
    reviewerStore: KnowledgeRecordStore<KnowledgeReviewerBinding>;
    signatures: SignatureVerifier;
    hash: (value: unknown) => string;
    stableId: (namespace: string, key: unknown) => string;
  } {
    if (!this.reviewerStore || !this.signatures || !this.hash || !this.stableId) {
      throw new Error(
        'Cryptographic signature verifier is required to validate knowledge review receipts.'
      );
    }
    return {
      reviewerStore: this.reviewerStore,
      signatures: this.signatures,
      hash: this.hash,
      stableId: this.stableId,
    };
  }

  private async resolveAuthority(required: boolean): Promise<KnowledgeTrustAuthority | null> {
    if (!this.authorityStore) {
      if (required)
        throw new Error(
          'Knowledge trust authority is not configured; run kyn knowledge authority init.'
        );
      return null;
    }
    const [localRaw, repoPinRaw] = await Promise.all([
      this.authorityStore.load(),
      this.authorityStore.loadRepoPin(),
    ]);
    const local = localRaw ? validateKnowledgeTrustAuthority(localRaw) : null;
    const repoPin = repoPinRaw ? validateKnowledgeTrustPolicy(repoPinRaw) : null;

    if (local) {
      if (local.projectId !== this.projectId) {
        throw new Error('Knowledge trust authority belongs to a different project.');
      }
      if (this.hash) {
        const expectedFingerprint = this.hash(['ed25519-spki', local.authorityPublicKey]);
        if (local.authorityFingerprint !== expectedFingerprint) {
          throw new Error('Tampered knowledge trust authority fingerprint detected.');
        }
      }
    }
    if (local && repoPin && local.authorityPublicKey !== repoPin.authorityPublicKey) {
      throw new Error(
        'Knowledge trust authority mismatch between local authority.json and .kyncode/knowledge-trust.json.'
      );
    }
    if (!local && repoPin) {
      if (!this.hash) throw new Error('Hash helper required to resolve pinned trust authority.');
      return validateKnowledgeTrustAuthority({
        schemaVersion: 1,
        projectId: this.projectId,
        authorityPublicKey: repoPin.authorityPublicKey,
        authorityFingerprint: this.hash(['ed25519-spki', repoPin.authorityPublicKey]),
        configuredAt: '1970-01-01T00:00:00.000Z',
      });
    }
    if (!local && required) {
      throw new Error(
        'Knowledge trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    return local;
  }

  async initAuthority(input: { publicKey: string; writeRepoPin?: boolean }) {
    if (!this.authorityStore || !this.hash) {
      throw new Error('Knowledge trust authority storage is not configured.');
    }
    const authorityPublicKey = ed25519PublicKey(input.publicKey);
    const repoPin = await this.authorityStore.loadRepoPin();
    if (repoPin && repoPin.authorityPublicKey !== authorityPublicKey) {
      throw new Error('Authority public key does not match pinned .kyncode/knowledge-trust.json.');
    }
    const authority = validateKnowledgeTrustAuthority({
      schemaVersion: 1,
      projectId: this.projectId,
      authorityPublicKey,
      authorityFingerprint: this.hash(['ed25519-spki', authorityPublicKey]),
      configuredAt: this.now(),
    });
    try {
      await this.authorityStore.save(authority);
    } catch (error) {
      if (isAlreadyExists(error)) {
        throw new Error(
          'Knowledge trust authority is already configured; authority keys are immutable.'
        );
      }
      throw error;
    }
    if (input.writeRepoPin) {
      await this.authorityStore.writeRepoPin(
        validateKnowledgeTrustPolicy({ schemaVersion: 1, authorityPublicKey })
      );
    }
    return { ...authority, pinnedInRepo: Boolean(input.writeRepoPin || repoPin) };
  }

  async showAuthority() {
    const authority = await this.resolveAuthority(false);
    const repoPin = this.authorityStore ? await this.authorityStore.loadRepoPin() : null;
    const [reviewers, reviews] = this.legacyV1Inspector
      ? await Promise.all([
          this.legacyV1Inspector.countLegacyReviewers(),
          this.legacyV1Inspector.countLegacyReviews(),
        ])
      : [0, 0];
    return {
      configured: authority !== null,
      pinnedInRepo: repoPin !== null,
      authority,
      legacyV1: {
        reviewers,
        reviews,
        autoTrusted: false as const,
      },
    };
  }

  async reviewerEnrollmentChallenge(input: { reviewer: string; publicKey: string }) {
    const { hash } = this.requireCryptoDeps();
    const authority = await this.resolveAuthority(true);
    if (!authority) {
      throw new Error(
        'Knowledge trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    const reviewer = assertHumanReviewer(input.reviewer);
    const publicKey = ed25519PublicKey(input.publicKey);
    const enrollmentChallenge = hash(
      knowledgeReviewerEnrollmentPayload({
        projectId: this.projectId,
        authorityPublicKey: authority.authorityPublicKey,
        reviewer,
        publicKey,
      })
    );
    return {
      schemaVersion: 1 as const,
      projectId: this.projectId,
      authorityPublicKey: authority.authorityPublicKey,
      authorityFingerprint: authority.authorityFingerprint,
      reviewer,
      publicKey,
      keyFingerprint: hash(['ed25519-spki', publicKey]),
      challenge: enrollmentChallenge,
    };
  }

  private async loadVerifiedReviewers(): Promise<KnowledgeReviewerBinding[]> {
    if (!this.reviewerStore) return [];
    const authority = await this.resolveAuthority(false);
    const raw = await this.reviewerStore.list();
    if (raw.length === 0) return [];
    const { signatures, hash, stableId } = this.requireCryptoDeps();
    if (!authority) {
      throw new Error(
        'Knowledge trust authority is required to verify registered reviewers; run kyn knowledge authority init.'
      );
    }
    return raw.map((entry) => {
      const binding = validateKnowledgeReviewerBinding(entry);
      if (binding.projectId !== this.projectId) {
        throw new Error('Knowledge reviewer binding belongs to a different project.');
      }
      const expectedId = stableId('knowledge-reviewer', [
        binding.projectId,
        binding.reviewer.toLowerCase(),
      ]);
      const expectedFingerprint = hash(['ed25519-spki', binding.publicKey]);
      if (binding.id !== expectedId || binding.keyFingerprint !== expectedFingerprint) {
        throw new Error('Tampered knowledge reviewer binding detected.');
      }
      if (binding.authorityPublicKey !== authority.authorityPublicKey) {
        throw new Error('Knowledge reviewer was not enrolled by the configured trust authority.');
      }
      const expectedChallenge = hash(
        knowledgeReviewerEnrollmentPayload({
          projectId: binding.projectId,
          authorityPublicKey: binding.authorityPublicKey,
          reviewer: binding.reviewer,
          publicKey: binding.publicKey,
        })
      );
      if (
        binding.enrollmentChallenge !== expectedChallenge ||
        !signatures.verify(
          authority.authorityPublicKey,
          expectedChallenge,
          binding.enrollmentSignature
        )
      ) {
        throw new Error('Invalid or tampered trust authority signature on reviewer enrollment.');
      }
      return binding;
    });
  }

  private async loadVerifiedProposals(config: KnowledgeConfig): Promise<KnowledgeProposalRecord[]> {
    if (!this.proposalStore) return [];
    const raw = await this.proposalStore.list();
    const verified = raw.map((entry) => {
      const record = validateProposalRecord(entry);
      if (record.projectId !== config.projectId) {
        throw new Error('Knowledge proposal record belongs to a different project.');
      }
      if (this.stableId) {
        const expectedId = this.stableId('knowledge-proposal', [
          record.projectId,
          record.vaultId,
          record.path,
        ]);
        if (record.id !== expectedId) {
          throw new Error('Tampered knowledge proposal record identity detected.');
        }
      }
      return record;
    });
    return verified.filter((r) => r.vaultId === config.vaultId);
  }

  private assertChainSatisfiesEntry(
    sourceLabel: string,
    path: string,
    expected: KnowledgeChainHeadEntry,
    byVaultPath: Map<string, KnowledgeReviewReceipt[]>
  ): void {
    const chain = byVaultPath.get(path) ?? [];
    const match = chain.find((r) => r.sequence === expected.sequence);
    if (
      !match ||
      match.id !== expected.receiptId ||
      match.contentDigest !== expected.contentDigest ||
      match.decision !== expected.decision ||
      match.recordedAt !== expected.recordedAt
    ) {
      throw new Error(
        `Review chain rollback or tampering detected against ${sourceLabel} for ${path} (sequence ${expected.sequence}).`
      );
    }
  }

  private async verifyExternalAnchor(
    config: KnowledgeConfig,
    anchorPath: string,
    authority: KnowledgeTrustAuthority | null,
    activeVaultReceipts: readonly KnowledgeReviewReceipt[],
    activeByPath: Map<string, KnowledgeReviewReceipt[]>
  ): Promise<KnowledgeHeadAnchor> {
    if (!this.anchorGateway) {
      throw new Error('Head anchor gateway is not configured.');
    }
    const { signatures, hash } = this.requireCryptoDeps();
    if (!authority) {
      throw new Error('Knowledge trust authority is required to verify the external head anchor.');
    }
    const rawAnchor = await this.anchorGateway.readAnchor(anchorPath);
    if (!rawAnchor) {
      throw new Error('Configured external head anchor file is missing or unreadable.');
    }
    const anchor = validateKnowledgeHeadAnchor(rawAnchor);
    if (anchor.projectId !== config.projectId) {
      throw new Error('External head anchor belongs to a different project.');
    }
    if (anchor.vaultId !== config.vaultId) {
      throw new Error('External head anchor belongs to a different vault.');
    }
    if (anchor.authorityPublicKey !== authority.authorityPublicKey) {
      throw new Error('External head anchor authority key mismatch.');
    }
    const expectedHeadDigest = hash(knowledgeHeadDigestPayload(anchor.paths));
    if (anchor.headDigest !== expectedHeadDigest) {
      throw new Error('Tampered external head anchor digest detected.');
    }
    const expectedChallenge = hash(
      knowledgeHeadAnchorPayload({
        projectId: anchor.projectId,
        vaultId: anchor.vaultId,
        totalReceipts: anchor.totalReceipts,
        headDigest: expectedHeadDigest,
        authorityPublicKey: anchor.authorityPublicKey,
        anchoredAt: anchor.anchoredAt,
      })
    );
    if (
      anchor.challenge !== expectedChallenge ||
      !signatures.verify(authority.authorityPublicKey, expectedChallenge, anchor.signature)
    ) {
      throw new Error('Invalid Ed25519 signature on external head anchor.');
    }
    if (activeVaultReceipts.length < anchor.totalReceipts) {
      throw new Error(
        `Review chain rollback detected against external head anchor (expected at least ${anchor.totalReceipts} receipts, found ${activeVaultReceipts.length}).`
      );
    }
    for (const [path, entry] of Object.entries(anchor.paths)) {
      this.assertChainSatisfiesEntry('external head anchor', path, entry, activeByPath);
    }
    return anchor;
  }

  // Fail-closed cryptographic + anti-rollback verification across ALL stored receipts,
  // reviewer enrollments, local high-water marks, vault mirror and optional external head anchor.
  private async loadVerifiedReviews(
    config: KnowledgeConfig,
    headAnchorPath?: string
  ): Promise<KnowledgeReviewReceipt[]> {
    if (!this.reviewStore) return [];
    const authority = await this.resolveAuthority(false);
    const raw = await this.reviewStore.list();
    const reviewers = await this.loadVerifiedReviewers();
    const verified: KnowledgeReviewReceipt[] = [];

    if (raw.length > 0) {
      const { signatures, hash, stableId } = this.requireCryptoDeps();
      const reviewerMap = new Map(reviewers.map((b) => [b.reviewer.toLowerCase(), b]));

      for (const entry of raw) {
        const receipt = validateKnowledgeReviewReceipt(entry);
        if (receipt.projectId !== config.projectId) {
          throw new Error('Knowledge review receipt belongs to a different project.');
        }
        const expectedId = stableId('knowledge-review', [
          receipt.projectId,
          receipt.vaultId,
          receipt.path,
          receipt.sequence,
        ]);
        if (receipt.id !== expectedId) {
          throw new Error('Tampered knowledge review receipt identity detected.');
        }
        const binding = reviewerMap.get(receipt.reviewer.toLowerCase());
        if (!binding || binding.publicKey !== receipt.reviewerPublicKey) {
          throw new Error(
            'Unauthenticated or tampered knowledge review receipt (unknown reviewer or key mismatch).'
          );
        }
        const expectedChallenge = hash(knowledgeReviewChallengePayload(receipt));
        if (receipt.challenge !== expectedChallenge) {
          throw new Error('Tampered knowledge review challenge digest detected.');
        }
        if (!signatures.verify(binding.publicKey, expectedChallenge, receipt.signature)) {
          throw new Error('Invalid or tampered Ed25519 signature on knowledge review receipt.');
        }
        verified.push(receipt);
      }

      // Verify uninterrupted hash-linked sequence per (vaultId, path).
      const groups = new Map<string, KnowledgeReviewReceipt[]>();
      for (const receipt of verified) {
        const key = `${receipt.vaultId}\0${receipt.path}`;
        const list = groups.get(key) ?? [];
        list.push(receipt);
        groups.set(key, list);
      }
      for (const group of groups.values()) {
        group.sort((a, b) => a.sequence - b.sequence);
        if (group[0].sequence !== 1 || group[0].previousReceiptId !== null) {
          throw new Error('Tampered knowledge review sequence chain detected.');
        }
        for (let i = 1; i < group.length; i++) {
          if (
            group[i].sequence !== group[i - 1].sequence + 1 ||
            group[i].previousReceiptId !== group[i - 1].id
          ) {
            throw new Error('Tampered knowledge review sequence chain detected.');
          }
        }
      }
    }

    const activeVaultReceipts = verified.filter((r) => r.vaultId === config.vaultId);
    const activeByPath = new Map<string, KnowledgeReviewReceipt[]>();
    for (const receipt of activeVaultReceipts) {
      const list = activeByPath.get(receipt.path) ?? [];
      list.push(receipt);
      activeByPath.set(receipt.path, list);
    }

    // 1. Check local high-water store for tail truncation.
    if (this.headStore) {
      const heads = (await this.headStore.list()).map(validateKnowledgeLocalHighWater);
      for (const head of heads) {
        if (head.projectId !== config.projectId) {
          throw new Error('Knowledge local high-water record belongs to a different project.');
        }
        if (this.stableId) {
          const expectedHeadId = this.stableId('knowledge-head', [
            head.projectId,
            head.vaultId,
            head.path,
            head.sequence,
          ]);
          if (head.id !== expectedHeadId) {
            throw new Error('Tampered knowledge local high-water identity detected.');
          }
        }
        if (head.vaultId !== config.vaultId) continue;
        this.assertChainSatisfiesEntry('local high-water store', head.path, head, activeByPath);
      }
    }

    // 2. Check vault head mirror (.kyncode-chain-head.json) for tail truncation.
    if (this.vaultGateway.readVaultHeadMirror) {
      const mirrorRaw = await this.vaultGateway.readVaultHeadMirror(config);
      if (mirrorRaw) {
        const mirror = validateKnowledgeVaultHeadMirror(mirrorRaw);
        if (mirror.projectId !== config.projectId || mirror.vaultId !== config.vaultId) {
          throw new Error('Knowledge vault head mirror identity mismatch.');
        }
        for (const [path, entry] of Object.entries(mirror.paths)) {
          this.assertChainSatisfiesEntry('vault chain-head mirror', path, entry, activeByPath);
        }
      }
    }

    // 3. Check external authority-signed head anchor when pinned or explicitly provided.
    const anchorPath = headAnchorPath ?? config.headAnchorPath;
    if (anchorPath) {
      await this.verifyExternalAnchor(
        config,
        anchorPath,
        authority,
        activeVaultReceipts,
        activeByPath
      );
    }

    return activeVaultReceipts;
  }

  async registerReviewer(input: {
    reviewer: string;
    publicKey: string;
    authoritySignature: string;
  }) {
    const { reviewerStore, signatures, hash, stableId } = this.requireCryptoDeps();
    const authority = await this.resolveAuthority(true);
    if (!authority) {
      throw new Error(
        'Knowledge trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    const reviewer = assertHumanReviewer(input.reviewer);
    const publicKey = ed25519PublicKey(input.publicKey);
    const enrollmentSignature = ed25519Signature(input.authoritySignature);
    const enrollmentChallenge = hash(
      knowledgeReviewerEnrollmentPayload({
        projectId: this.projectId,
        authorityPublicKey: authority.authorityPublicKey,
        reviewer,
        publicKey,
      })
    );
    if (
      !signatures.verify(authority.authorityPublicKey, enrollmentChallenge, enrollmentSignature)
    ) {
      throw new Error(
        'Invalid trust authority Ed25519 signature for reviewer enrollment (unauthorized key registration).'
      );
    }
    const binding = validateKnowledgeReviewerBinding({
      schemaVersion: 2,
      id: stableId('knowledge-reviewer', [this.projectId, reviewer.toLowerCase()]),
      projectId: this.projectId,
      reviewer,
      publicKey,
      keyFingerprint: hash(['ed25519-spki', publicKey]),
      authorityPublicKey: authority.authorityPublicKey,
      enrollmentChallenge,
      enrollmentSignature,
      registeredAt: this.now(),
    });
    try {
      await reviewerStore.append(binding);
    } catch (error) {
      if (isAlreadyExists(error)) {
        throw new Error('Knowledge reviewer is already registered; reviewer keys are immutable.');
      }
      throw error;
    }
    return binding;
  }

  async listReviewers() {
    return this.loadVerifiedReviewers();
  }

  async init(input: {
    vaultPath: string;
    namespace?: string;
    update?: boolean;
    headAnchorPath?: string;
  }) {
    const existing = await this.configStore.load();
    const namespace =
      input.namespace ?? existing?.namespace ?? 'proj-' + this.projectId.slice(0, 12);
    const prepared = await this.vaultGateway.prepareVault(
      input.vaultPath,
      namespace,
      this.projectId,
      this.now()
    );
    if (existing) {
      const sameTarget =
        existing.vaultRoot === prepared.vaultRoot &&
        existing.corpusRoot === prepared.corpusRoot &&
        existing.namespace === namespace &&
        existing.vaultId === prepared.vaultId &&
        (input.headAnchorPath === undefined || input.headAnchorPath === existing.headAnchorPath);
      if (!sameTarget && !input.update) {
        throw new Error(
          'Knowledge Engine is already configured for a different vault or vault identity; pass --update explicitly to change it.'
        );
      }
      if (sameTarget) {
        return {
          ...existing,
          createdDirectories: prepared.createdDirectories,
          preservedExisting: true,
          updated: false,
        };
      }
    }
    const config = validateKnowledgeConfig({
      schemaVersion: 1,
      projectId: this.projectId,
      namespace,
      vaultId: prepared.vaultId,
      vaultRoot: prepared.vaultRoot,
      corpusRoot: prepared.corpusRoot,
      readOnly: true,
      createdAt: this.now(),
      ...(input.headAnchorPath !== undefined ? { headAnchorPath: input.headAnchorPath } : {}),
    });
    await this.configStore.save(config, Boolean(existing && input.update));
    return {
      ...config,
      createdDirectories: prepared.createdDirectories,
      preservedExisting: true,
      updated: Boolean(existing),
    };
  }

  private async requireConfig(): Promise<KnowledgeConfig> {
    const config = await this.configStore.load();
    if (!config)
      throw new Error(
        'Knowledge Engine is not initialized for this project. Run kyn knowledge init.'
      );
    if (config.projectId !== this.projectId)
      throw new Error('Knowledge configuration belongs to a different project.');
    return validateKnowledgeConfig(config);
  }

  async showHead(headAnchorPath?: string) {
    const config = await this.requireConfig();
    const { hash } = this.requireCryptoDeps();
    const reviews = await this.loadVerifiedReviews(config, headAnchorPath);
    const paths = buildHeadMap(reviews);
    return {
      schemaVersion: 1 as const,
      projectId: config.projectId,
      vaultId: config.vaultId,
      totalReceipts: reviews.length,
      paths,
      headDigest: hash(knowledgeHeadDigestPayload(paths)),
      pinnedAnchorPath: config.headAnchorPath ?? null,
    };
  }

  async headAnchorChallenge(input?: { anchoredAt?: string; headAnchorPath?: string }) {
    const { hash } = this.requireCryptoDeps();
    const authority = await this.resolveAuthority(true);
    if (!authority) {
      throw new Error(
        'Knowledge trust authority is not configured; run kyn knowledge authority init.'
      );
    }
    const config = await this.requireConfig();
    const reviews = await this.loadVerifiedReviews(config, input?.headAnchorPath);
    const paths = buildHeadMap(reviews);
    const headDigest = hash(knowledgeHeadDigestPayload(paths));
    const anchoredAt = input?.anchoredAt ? instant(input.anchoredAt) : this.now();
    const challenge = hash(
      knowledgeHeadAnchorPayload({
        projectId: config.projectId,
        vaultId: config.vaultId,
        totalReceipts: reviews.length,
        headDigest,
        authorityPublicKey: authority.authorityPublicKey,
        anchoredAt,
      })
    );
    return {
      schemaVersion: 1 as const,
      projectId: config.projectId,
      vaultId: config.vaultId,
      totalReceipts: reviews.length,
      paths,
      headDigest,
      authorityPublicKey: authority.authorityPublicKey,
      authorityFingerprint: authority.authorityFingerprint,
      anchoredAt,
      challenge,
    };
  }

  async anchorHead(input: {
    anchoredAt: string;
    signature: string;
    outPath: string;
    pin?: boolean;
  }) {
    if (!this.anchorGateway) throw new Error('Head anchor gateway is not configured.');
    const { signatures } = this.requireCryptoDeps();
    const config = await this.requireConfig();
    const ch = await this.headAnchorChallenge({ anchoredAt: input.anchoredAt });
    const signature = ed25519Signature(input.signature);
    if (!signatures.verify(ch.authorityPublicKey, ch.challenge, signature)) {
      throw new Error('Invalid trust authority Ed25519 signature for head anchor.');
    }
    const anchor = validateKnowledgeHeadAnchor({
      schemaVersion: 1,
      projectId: ch.projectId,
      vaultId: ch.vaultId,
      totalReceipts: ch.totalReceipts,
      paths: ch.paths,
      headDigest: ch.headDigest,
      authorityPublicKey: ch.authorityPublicKey,
      challenge: ch.challenge,
      signature,
      anchoredAt: ch.anchoredAt,
    });
    const canonicalPath = await this.anchorGateway.writeAnchor(input.outPath, anchor);
    if (input.pin) {
      const updated = validateKnowledgeConfig({ ...config, headAnchorPath: canonicalPath });
      await this.configStore.save(updated, true);
    }
    return { anchorPath: canonicalPath, pinned: Boolean(input.pin), anchor };
  }

  async verifyHeadAnchor(anchorPath: string) {
    const config = await this.requireConfig();
    const reviews = await this.loadVerifiedReviews(config, anchorPath);
    return {
      verified: true,
      projectId: config.projectId,
      vaultId: config.vaultId,
      anchorPath,
      totalReceipts: reviews.length,
    };
  }

  async index(input?: { includePrivate?: boolean; headAnchorPath?: string }) {
    const includePrivate = Boolean(input?.includePrivate);
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config, input?.headAnchorPath),
    ]);
    const indexed = indexKnowledgeCorpus(
      corpus.notes,
      { projectId: config.projectId, namespace: config.namespace, vaultId: config.vaultId },
      { includePrivate, reviews }
    );
    const maxIssues = corpus.maxReportedIssues ?? KNOWLEDGE_LIMITS.maxReportedIssues;
    const cappedRejected = capIssues([...corpus.rejected, ...indexed.rejected], maxIssues);
    const cappedSkipped = capIssues(corpus.skipped, maxIssues);
    return {
      schemaVersion: 1 as const,
      mode: 'read-only' as const,
      authority: 'none' as const,
      untrustedData: true as const,
      notice: KNOWLEDGE_NOTICE,
      projectId: config.projectId,
      namespace: config.namespace,
      vaultId: config.vaultId,
      vaultRoot: config.vaultRoot,
      corpusRoot: config.corpusRoot,
      includePrivate,
      corpusBytes: corpus.corpusBytes,
      // Metadata only — note bodies are never emitted by index.
      notes: indexed.notes.map((note) => ({
        path: note.path,
        noteId: note.noteId,
        title: note.title,
        type: note.type,
        declaredStatus: note.declaredStatus,
        reviewStatus: note.reviewStatus,
        reviewReceiptId: note.reviewReceiptId,
        visibility: note.visibility,
        isProposal: note.isProposal,
        frontmatter: note.frontmatter,
        tags: note.tags,
        provenance: note.provenance,
        sha256: note.sha256,
        bytes: note.bytes,
      })),
      passages: indexed.passages,
      omitted: indexed.omitted,
      scan: {
        ...corpus.scan,
        rejectedTotal: cappedRejected.total,
        rejectedOmitted: cappedRejected.omitted,
        skippedTotal: cappedSkipped.total,
        skippedOmitted: cappedSkipped.omitted,
      },
      rejected: cappedRejected.items,
      skipped: cappedSkipped.items,
    };
  }

  async search(input: {
    query: string;
    type?: string;
    includeProposals?: boolean;
    includePrivate?: boolean;
    limit?: number;
    maxChars?: number;
    headAnchorPath?: string;
  }) {
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config, input.headAnchorPath),
    ]);
    return searchKnowledgeCorpus({
      ...input,
      notes: corpus.notes,
      projectScope: {
        projectId: config.projectId,
        namespace: config.namespace,
        vaultId: config.vaultId,
      },
      projectId: config.projectId,
      namespace: config.namespace,
      readerRejected: corpus.rejected,
      skipped: corpus.skipped,
      scan: corpus.scan,
      maxReportedIssues: corpus.maxReportedIssues ?? KNOWLEDGE_LIMITS.maxReportedIssues,
      reviews,
    });
  }

  async propose(rawDraft: unknown) {
    if (!this.proposalStore || !this.worktreeId)
      throw new Error('Proposal storage is not configured.');
    const config = await this.requireConfig();
    const draft = validateProposalDraft(rawDraft);
    const relativePath = `propostas/${draft.id}.md`;
    validateKnowledgeRelativePath(relativePath);
    const existingProposals = await this.loadVerifiedProposals(config);
    if (existingProposals.some((p) => p.noteId === draft.id || p.path === relativePath)) {
      throw new Error('Duplicate knowledge proposal already exists.');
    }
    const markdown = renderProposalMarkdown(draft, config.namespace);
    const proposalId = this.stableId
      ? this.stableId('knowledge-proposal', [config.projectId, config.vaultId, relativePath])
      : this.newId();

    const makeRecord = (sha256: string) =>
      validateProposalRecord({
        schemaVersion: 1,
        id: proposalId,
        projectId: config.projectId,
        vaultId: config.vaultId,
        worktreeId: this.worktreeId,
        createdAt: this.now(),
        noteId: draft.id,
        path: relativePath,
        type: draft.type,
        title: draft.title,
        visibility: draft.visibility,
        author: draft.author,
        authorRole: draft.authorRole,
        contentDigest: sha256,
        provenance: draft.provenance,
      });

    let written: { sha256: string; bytes: number };
    let recoveredOrphan = false;
    try {
      written = await this.vaultGateway.writeProposalNote(config, relativePath, markdown);
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      const existing = await this.vaultGateway.readProposalNote(config, relativePath);
      if (!existing || existing.content !== markdown) {
        throw new Error(
          'Duplicate knowledge proposal file already exists with different content; inspect propostas/ manually.'
        );
      }
      written = { sha256: existing.sha256, bytes: existing.bytes };
      recoveredOrphan = true;
    }

    const record = makeRecord(written.sha256);
    try {
      await this.proposalStore.append(record);
    } catch (error) {
      if (isAlreadyExists(error)) {
        const refreshed = await this.loadVerifiedProposals(config);
        const match = refreshed.find(
          (p) => p.id === record.id && p.contentDigest === written.sha256
        );
        if (match) {
          return {
            ...match,
            recoveredOrphan: true,
            reviewStatus: 'unreviewed' as const,
            authority: 'none' as const,
            untrustedData: true as const,
          };
        }
        throw new Error('Duplicate knowledge proposal already exists.');
      }
      if (!recoveredOrphan) {
        await this.vaultGateway
          .removeUnrecordedProposalNote(config, relativePath, written.sha256)
          .catch(() => false);
      }
      throw error;
    }
    return {
      ...record,
      ...(recoveredOrphan ? { recoveredOrphan: true } : {}),
      reviewStatus: 'unreviewed' as const,
      authority: 'none' as const,
      untrustedData: true as const,
    };
  }

  async recoverOrphanProposals(input?: { dryRun?: boolean }) {
    if (!this.proposalStore || !this.worktreeId || !this.stableId) {
      throw new Error('Proposal recovery storage is not configured.');
    }
    const dryRun = Boolean(input?.dryRun);
    const config = await this.requireConfig();
    const [corpus, existingProposals] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedProposals(config),
    ]);
    const existingByPath = new Map(existingProposals.map((p) => [p.path, p]));
    const existingByNoteId = new Map(existingProposals.map((p) => [p.noteId, p]));

    const orphans: Array<{
      path: string;
      noteId: string;
      title: string;
      type: KnowledgeProposalRecord['type'];
      visibility: KnowledgeProposalRecord['visibility'];
      author: string;
      authorRole: 'agent' | 'human';
      contentDigest: string;
      provenance: KnowledgeProposalRecord['provenance'];
    }> = [];

    for (const rawNote of corpus.notes) {
      if (!rawNote.path.startsWith('propostas/') || rawNote.path.split('/').length !== 2) continue;
      if (existingByPath.has(rawNote.path)) continue;
      let parsed;
      try {
        parsed = parseKnowledgeNote(rawNote, {
          projectId: config.projectId,
          namespace: config.namespace,
          vaultId: config.vaultId,
        });
      } catch {
        continue;
      }
      if (
        !parsed.frontmatter ||
        parsed.declaredStatus !== 'proposed' ||
        parsed.author === null ||
        parsed.authorRole === null ||
        parsed.provenance.length === 0
      ) {
        continue;
      }
      const collision = existingByNoteId.get(parsed.noteId);
      if (collision && collision.path !== parsed.path) {
        throw new Error(
          'Cannot recover orphan proposal because noteId collides with an existing proposal record: ' +
            parsed.path
        );
      }
      orphans.push({
        path: parsed.path,
        noteId: parsed.noteId,
        title: parsed.title,
        type: parsed.type,
        visibility: parsed.visibility,
        author: parsed.author,
        authorRole: parsed.authorRole,
        contentDigest: parsed.sha256,
        provenance: parsed.provenance,
      });
    }

    if (dryRun) {
      return {
        schemaVersion: 1 as const,
        projectId: config.projectId,
        vaultId: config.vaultId,
        dryRun: true,
        orphans,
        recovered: [] as KnowledgeProposalRecord[],
        authority: 'none' as const,
        untrustedData: true as const,
      };
    }

    const recovered: KnowledgeProposalRecord[] = [];
    for (const orphan of orphans) {
      const record = validateProposalRecord({
        schemaVersion: 1,
        id: this.stableId('knowledge-proposal', [config.projectId, config.vaultId, orphan.path]),
        projectId: config.projectId,
        vaultId: config.vaultId,
        worktreeId: this.worktreeId,
        createdAt: this.now(),
        noteId: orphan.noteId,
        path: orphan.path,
        type: orphan.type,
        title: orphan.title,
        visibility: orphan.visibility,
        author: orphan.author,
        authorRole: orphan.authorRole,
        contentDigest: orphan.contentDigest,
        provenance: orphan.provenance,
      });
      try {
        await this.proposalStore.append(record);
        recovered.push(record);
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
      }
    }

    return {
      schemaVersion: 1 as const,
      projectId: config.projectId,
      vaultId: config.vaultId,
      dryRun: false,
      orphans,
      recovered,
      authority: 'none' as const,
      untrustedData: true as const,
    };
  }

  private async prepareReviewContext(
    config: KnowledgeConfig,
    input: {
      path: string;
      decision: KnowledgeReviewDecision;
      digest: string;
      reviewer: string;
      note: string;
      recordedAt?: string;
      headAnchorPath?: string;
    }
  ) {
    if (input.decision !== 'approve' && input.decision !== 'reject' && input.decision !== 'revoke')
      throw new Error('Invalid knowledge review decision.');
    if (!this.worktreeId) throw new Error('Worktree ID is required for knowledge reviews.');
    const { hash, stableId } = this.requireCryptoDeps();
    const safePath = validateKnowledgeRelativePath(input.path);
    const note = shortText(input.note, 300);
    const recordedAt = input.recordedAt ? instant(input.recordedAt) : this.now();
    const [corpus, proposals, verifiedReviews, reviewers] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedProposals(config),
      this.loadVerifiedReviews(config, input.headAnchorPath),
      this.loadVerifiedReviewers(),
    ]);
    const rawNote = corpus.notes.find((n) => n.path === safePath);
    if (!rawNote) throw new Error('Knowledge note not found or rejected: ' + safePath);
    const parsed = parseKnowledgeNote(rawNote, {
      projectId: config.projectId,
      namespace: config.namespace,
      vaultId: config.vaultId,
    });
    if (input.digest !== parsed.sha256) {
      throw new Error('Review digest does not match current note content (stale digest).');
    }
    const proposal = proposals.find((p) => p.path === safePath || p.noteId === parsed.noteId);
    if (
      safePath.startsWith('propostas/') &&
      parsed.frontmatter &&
      parsed.declaredStatus === 'proposed' &&
      parsed.author !== null &&
      !proposal
    ) {
      throw new Error(
        'Orphan proposal detected without proposal receipt; run kyn knowledge recover-proposals before reviewing.'
      );
    }
    const author = proposal?.author ?? parsed.author ?? undefined;
    const reviewerLabel = assertHumanReviewer(input.reviewer, author);
    const binding = reviewers.find((b) => b.reviewer.toLowerCase() === reviewerLabel.toLowerCase());
    if (!binding) {
      throw new Error(
        'Reviewer is not registered with a trusted Ed25519 public key; run kyn knowledge reviewer add first.'
      );
    }
    const pathReviews = verifiedReviews
      .filter((r) => r.path === parsed.path)
      .sort((a, b) => a.sequence - b.sequence);
    const latest = pathReviews.at(-1) ?? null;
    if (latest && recordedAt < latest.recordedAt) {
      throw new Error('Review recordedAt timestamp cannot precede the previous receipt.');
    }
    const sequence = (latest?.sequence ?? 0) + 1;
    const previousReceiptId = latest?.id ?? null;
    const challenge = hash(
      knowledgeReviewChallengePayload({
        projectId: config.projectId,
        vaultId: config.vaultId,
        worktreeId: this.worktreeId,
        path: parsed.path,
        noteId: parsed.noteId,
        contentDigest: parsed.sha256,
        decision: input.decision,
        reviewer: binding.reviewer,
        reviewerPublicKey: binding.publicKey,
        sequence,
        previousReceiptId,
        note,
        recordedAt,
      })
    );
    const receiptId = stableId('knowledge-review', [
      config.projectId,
      config.vaultId,
      parsed.path,
      sequence,
    ]);
    return {
      parsed,
      verifiedReviews,
      binding,
      sequence,
      previousReceiptId,
      note,
      recordedAt,
      challenge,
      receiptId,
    };
  }

  async reviewChallenge(input: {
    path: string;
    decision: KnowledgeReviewDecision;
    digest: string;
    reviewer: string;
    note: string;
    recordedAt?: string;
    headAnchorPath?: string;
  }) {
    const config = await this.requireConfig();
    const ctx = await this.prepareReviewContext(config, input);
    return {
      schemaVersion: 1 as const,
      projectId: config.projectId,
      vaultId: config.vaultId,
      worktreeId: this.worktreeId!,
      path: ctx.parsed.path,
      noteId: ctx.parsed.noteId,
      contentDigest: ctx.parsed.sha256,
      decision: input.decision,
      reviewer: ctx.binding.reviewer,
      keyFingerprint: ctx.binding.keyFingerprint,
      sequence: ctx.sequence,
      previousReceiptId: ctx.previousReceiptId,
      note: ctx.note,
      recordedAt: ctx.recordedAt,
      challenge: ctx.challenge,
    };
  }

  async review(input: {
    path: string;
    decision: KnowledgeReviewDecision;
    digest: string;
    reviewer: string;
    signature: string;
    note: string;
    recordedAt: string;
    headAnchorPath?: string;
  }) {
    if (!this.reviewStore || !this.worktreeId) throw new Error('Review storage is not configured.');
    const { signatures, stableId } = this.requireCryptoDeps();
    const config = await this.requireConfig();
    const ctx = await this.prepareReviewContext(config, input);
    const signature = ed25519Signature(input.signature);
    if (!signatures.verify(ctx.binding.publicKey, ctx.challenge, signature)) {
      throw new Error(
        'Invalid Ed25519 signature for knowledge review challenge (possible wrong key, forged identity, tampered metadata, stale vault/note, or replay).'
      );
    }
    const receipt = validateKnowledgeReviewReceipt({
      schemaVersion: 2,
      id: ctx.receiptId,
      projectId: config.projectId,
      vaultId: config.vaultId,
      worktreeId: this.worktreeId,
      sequence: ctx.sequence,
      previousReceiptId: ctx.previousReceiptId,
      recordedAt: ctx.recordedAt,
      path: ctx.parsed.path,
      noteId: ctx.parsed.noteId,
      contentDigest: ctx.parsed.sha256,
      decision: input.decision,
      reviewer: ctx.binding.reviewer,
      reviewerPublicKey: ctx.binding.publicKey,
      challenge: ctx.challenge,
      signature,
      note: ctx.note,
    });
    try {
      await this.reviewStore.append(receipt);
    } catch (error) {
      if (isAlreadyExists(error)) {
        throw new Error(
          'Concurrent review conflict for this note and sequence; refresh challenge and retry.'
        );
      }
      throw error;
    }

    const updatedReceipts = [...ctx.verifiedReviews, receipt];
    if (this.headStore) {
      const highWater = validateKnowledgeLocalHighWater({
        schemaVersion: 1,
        id: stableId('knowledge-head', [
          receipt.projectId,
          receipt.vaultId,
          receipt.path,
          receipt.sequence,
        ]),
        projectId: receipt.projectId,
        vaultId: receipt.vaultId,
        path: receipt.path,
        sequence: receipt.sequence,
        receiptId: receipt.id,
        contentDigest: receipt.contentDigest,
        decision: receipt.decision,
        recordedAt: receipt.recordedAt,
      });
      await this.headStore.append(highWater);
    }
    if (this.vaultGateway.writeVaultHeadMirror) {
      const mirror = validateKnowledgeVaultHeadMirror({
        schemaVersion: 1,
        projectId: config.projectId,
        vaultId: config.vaultId,
        updatedAt: receipt.recordedAt,
        paths: buildHeadMap(updatedReceipts),
      });
      await this.vaultGateway.writeVaultHeadMirror(config, mirror);
    }

    const resolved = resolveReviewStatus(
      ctx.parsed,
      config.projectId,
      config.vaultId,
      updatedReceipts
    );
    return {
      receipt,
      ...resolved,
      authority: 'none' as const,
      untrustedData: true as const,
      notice: KNOWLEDGE_NOTICE,
    };
  }

  async export(input?: {
    paths?: string[];
    type?: string;
    maxChars?: number;
    headAnchorPath?: string;
  }) {
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config, input?.headAnchorPath),
    ]);
    return buildKnowledgeExport({
      notes: corpus.notes,
      projectScope: {
        projectId: config.projectId,
        namespace: config.namespace,
        vaultId: config.vaultId,
      },
      reviews,
      paths: input?.paths,
      type: input?.type,
      maxChars: input?.maxChars,
    });
  }

  async selectForContext(input: { task: string; maxResults?: number; headAnchorPath?: string }) {
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config, input.headAnchorPath),
    ]);
    return selectApprovedKnowledgeForContext({
      notes: corpus.notes,
      projectScope: {
        projectId: config.projectId,
        namespace: config.namespace,
        vaultId: config.vaultId,
      },
      reviews,
      task: input.task,
      maxResults: input.maxResults,
    });
  }

  /**
   * Reads the vault corpus and verified review receipts in ONE single snapshot so
   * Intelligence Engine never associates an old approval with newly edited note content.
   */
  async snapshotForIntelligence(headAnchorPath?: string) {
    const configRaw = await this.configStore.load();
    if (!configRaw) {
      return {
        vaultInitialized: false as const,
        vaultId: null,
        notes: [] as Array<{
          path: string;
          noteId: string;
          title: string;
          type: ReturnType<typeof parseKnowledgeNote>['type'];
          declaredStatus: ReturnType<typeof parseKnowledgeNote>['declaredStatus'];
          reviewStatus: ReturnType<typeof parseKnowledgeNote>['reviewStatus'];
          reviewReceiptId: string | null;
          visibility: ReturnType<typeof parseKnowledgeNote>['visibility'];
          isProposal: boolean;
          tags: string[];
          provenance: ReturnType<typeof parseKnowledgeNote>['provenance'];
          sha256: string;
          bytes: number;
          content?: string;
        }>,
        privateNotesOmitted: 0,
      };
    }
    if (configRaw.projectId !== this.projectId) {
      throw new Error('Knowledge configuration belongs to a different project.');
    }
    const config = validateKnowledgeConfig(configRaw);
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config, headAnchorPath),
    ]);
    const indexed = indexKnowledgeCorpus(
      corpus.notes,
      { projectId: config.projectId, namespace: config.namespace, vaultId: config.vaultId },
      { includePrivate: false, reviews }
    );
    const reviewsById = new Map(reviews.map((r) => [r.id, r]));
    const notes = indexed.notes.map((n) => {
      let approvedContent: string | undefined;
      if (n.visibility === 'project' && n.reviewStatus === 'approved') {
        const receipt = n.reviewReceiptId ? reviewsById.get(n.reviewReceiptId) : undefined;
        if (
          !receipt ||
          receipt.decision !== 'approve' ||
          receipt.contentDigest !== n.sha256 ||
          (this.sha256Text !== undefined && this.sha256Text(n.content) !== n.sha256)
        ) {
          throw new Error('Approved knowledge snapshot integrity mismatch.');
        }
        approvedContent = n.content;
      }
      return {
        path: n.path,
        noteId: n.noteId,
        title: n.title,
        type: n.type,
        declaredStatus: n.declaredStatus,
        reviewStatus: n.reviewStatus,
        reviewReceiptId: n.reviewReceiptId,
        visibility: n.visibility,
        isProposal: n.isProposal,
        tags: n.tags,
        provenance: n.provenance,
        sha256: n.sha256,
        bytes: n.bytes,
        ...(approvedContent !== undefined ? { content: approvedContent } : {}),
      };
    });
    return {
      vaultInitialized: true as const,
      vaultId: config.vaultId,
      notes,
      privateNotesOmitted: indexed.omitted.private,
    };
  }
}
