// Pure application use cases for the governed Knowledge Engine (v0.10.0).
import type { SignatureVerifier } from '../runtime/service.js';
import {
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_NOTICE,
  assertHumanReviewer,
  buildKnowledgeExport,
  capIssues,
  ed25519PublicKey,
  ed25519Signature,
  indexKnowledgeCorpus,
  knowledgeReviewChallengePayload,
  parseKnowledgeNote,
  renderProposalMarkdown,
  resolveReviewStatus,
  searchKnowledgeCorpus,
  selectApprovedKnowledgeForContext,
  validateKnowledgeConfig,
  validateKnowledgeRelativePath,
  validateKnowledgeReviewReceipt,
  validateKnowledgeReviewerBinding,
  validateProposalDraft,
  validateProposalRecord,
  type KnowledgeConfig,
  type KnowledgeIssue,
  type KnowledgeNoteInput,
  type KnowledgeProposalRecord,
  type KnowledgeReviewDecision,
  type KnowledgeReviewReceipt,
  type KnowledgeReviewerBinding,
  type KnowledgeScanSummary,
} from '../../domain/knowledge/model.js';

export interface KnowledgeConfigStore {
  load(): Promise<KnowledgeConfig | null>;
  save(config: KnowledgeConfig, allowUpdate: boolean): Promise<void>;
}

export interface KnowledgeRecordStore<T extends { id: string }> {
  list(): Promise<T[]>;
  append(record: T): Promise<void>;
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
}

function isAlreadyExists(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return true;
  return error instanceof Error && /already exists|duplicate/i.test(error.message);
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
    private readonly stableId?: (namespace: string, key: unknown) => string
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

  private async loadVerifiedReviewers(): Promise<KnowledgeReviewerBinding[]> {
    if (!this.reviewerStore) return [];
    if (!this.hash || !this.stableId) {
      throw new Error('Hash and stable ID helpers are required to verify knowledge reviewers.');
    }
    const raw = await this.reviewerStore.list();
    return raw.map((entry) => {
      const binding = validateKnowledgeReviewerBinding(entry);
      if (binding.projectId !== this.projectId) {
        throw new Error('Knowledge reviewer binding belongs to a different project.');
      }
      const expectedId = this.stableId!('knowledge-reviewer', [
        binding.projectId,
        binding.reviewer.toLowerCase(),
      ]);
      const expectedFingerprint = this.hash!(['ed25519-spki', binding.publicKey]);
      if (binding.id !== expectedId || binding.keyFingerprint !== expectedFingerprint) {
        throw new Error('Tampered knowledge reviewer binding detected.');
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

  // Fail-closed cryptographic verification across ALL stored receipts before filtering to active vaultId.
  private async loadVerifiedReviews(config: KnowledgeConfig): Promise<KnowledgeReviewReceipt[]> {
    if (!this.reviewStore) return [];
    const raw = await this.reviewStore.list();
    if (raw.length === 0) {
      await this.loadVerifiedReviewers();
      return [];
    }
    const { signatures, hash, stableId } = this.requireCryptoDeps();
    const reviewers = await this.loadVerifiedReviewers();
    const reviewerMap = new Map(reviewers.map((b) => [b.reviewer.toLowerCase(), b]));

    const verified = raw.map((entry) => {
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
      return receipt;
    });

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

    return verified.filter((r) => r.vaultId === config.vaultId);
  }

  async registerReviewer(input: { reviewer: string; publicKey: string }) {
    const { reviewerStore, hash, stableId } = this.requireCryptoDeps();
    const reviewer = assertHumanReviewer(input.reviewer);
    const publicKey = ed25519PublicKey(input.publicKey);
    const binding = validateKnowledgeReviewerBinding({
      schemaVersion: 1,
      id: stableId('knowledge-reviewer', [this.projectId, reviewer.toLowerCase()]),
      projectId: this.projectId,
      reviewer,
      publicKey,
      keyFingerprint: hash(['ed25519-spki', publicKey]),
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

  async init(input: { vaultPath: string; namespace?: string; update?: boolean }) {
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
        existing.vaultId === prepared.vaultId;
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

  async index(input?: { includePrivate?: boolean }) {
    const includePrivate = Boolean(input?.includePrivate);
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config),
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
  }) {
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config),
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
    }
  ) {
    if (input.decision !== 'approve' && input.decision !== 'reject' && input.decision !== 'revoke')
      throw new Error('Invalid knowledge review decision.');
    const { hash, stableId } = this.requireCryptoDeps();
    const safePath = validateKnowledgeRelativePath(input.path);
    const [corpus, proposals, verifiedReviews, reviewers] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedProposals(config),
      this.loadVerifiedReviews(config),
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
    const sequence = (latest?.sequence ?? 0) + 1;
    const previousReceiptId = latest?.id ?? null;
    const challenge = hash(
      knowledgeReviewChallengePayload({
        projectId: config.projectId,
        vaultId: config.vaultId,
        path: parsed.path,
        noteId: parsed.noteId,
        contentDigest: parsed.sha256,
        decision: input.decision,
        reviewer: binding.reviewer,
        reviewerPublicKey: binding.publicKey,
        sequence,
        previousReceiptId,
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
      challenge,
      receiptId,
    };
  }

  async reviewChallenge(input: {
    path: string;
    decision: KnowledgeReviewDecision;
    digest: string;
    reviewer: string;
  }) {
    const config = await this.requireConfig();
    const ctx = await this.prepareReviewContext(config, input);
    return {
      schemaVersion: 1 as const,
      projectId: config.projectId,
      vaultId: config.vaultId,
      path: ctx.parsed.path,
      noteId: ctx.parsed.noteId,
      contentDigest: ctx.parsed.sha256,
      decision: input.decision,
      reviewer: ctx.binding.reviewer,
      keyFingerprint: ctx.binding.keyFingerprint,
      sequence: ctx.sequence,
      previousReceiptId: ctx.previousReceiptId,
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
  }) {
    if (!this.reviewStore || !this.worktreeId) throw new Error('Review storage is not configured.');
    const { signatures } = this.requireCryptoDeps();
    const config = await this.requireConfig();
    const ctx = await this.prepareReviewContext(config, input);
    const signature = ed25519Signature(input.signature);
    if (!signatures.verify(ctx.binding.publicKey, ctx.challenge, signature)) {
      throw new Error(
        'Invalid Ed25519 signature for knowledge review challenge (possible wrong key, forged identity, stale vault/note, or replay).'
      );
    }
    const receipt = validateKnowledgeReviewReceipt({
      schemaVersion: 1,
      id: ctx.receiptId,
      projectId: config.projectId,
      vaultId: config.vaultId,
      worktreeId: this.worktreeId,
      sequence: ctx.sequence,
      previousReceiptId: ctx.previousReceiptId,
      recordedAt: this.now(),
      path: ctx.parsed.path,
      noteId: ctx.parsed.noteId,
      contentDigest: ctx.parsed.sha256,
      decision: input.decision,
      reviewer: ctx.binding.reviewer,
      reviewerPublicKey: ctx.binding.publicKey,
      challenge: ctx.challenge,
      signature,
      note: input.note,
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
    const resolved = resolveReviewStatus(ctx.parsed, config.projectId, config.vaultId, [
      ...ctx.verifiedReviews,
      receipt,
    ]);
    return {
      receipt,
      ...resolved,
      authority: 'none' as const,
      untrustedData: true as const,
      notice: KNOWLEDGE_NOTICE,
    };
  }

  async export(input?: { paths?: string[]; type?: string; maxChars?: number }) {
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config),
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

  async selectForContext(input: { task: string; maxResults?: number }) {
    const config = await this.requireConfig();
    const [corpus, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadVerifiedReviews(config),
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
}
