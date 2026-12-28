// Pure application use cases for the governed Knowledge Engine (v0.10.0).
import {
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_NOTICE,
  assertHumanReviewer,
  buildKnowledgeExport,
  capIssues,
  indexKnowledgeCorpus,
  parseKnowledgeNote,
  renderProposalMarkdown,
  resolveReviewStatus,
  searchKnowledgeCorpus,
  selectApprovedKnowledgeForContext,
  validateKnowledgeConfig,
  validateKnowledgeRelativePath,
  validateKnowledgeReviewReceipt,
  validateProposalDraft,
  validateProposalRecord,
  type KnowledgeConfig,
  type KnowledgeIssue,
  type KnowledgeNoteInput,
  type KnowledgeProposalRecord,
  type KnowledgeReviewDecision,
  type KnowledgeReviewReceipt,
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
  ): Promise<{ vaultRoot: string; corpusRoot: string; createdDirectories: string[] }>;
  readCorpus(config: KnowledgeConfig): Promise<KnowledgeReadResult>;
  writeProposalNote(
    config: KnowledgeConfig,
    relativePath: string,
    markdown: string
  ): Promise<{ sha256: string; bytes: number }>;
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
    private readonly worktreeId?: string
  ) {}

  private async loadProposals(): Promise<KnowledgeProposalRecord[]> {
    if (!this.proposalStore) return [];
    const records = await this.proposalStore.list();
    return records.filter((r) => r.projectId === this.projectId);
  }

  private async loadReviews(): Promise<KnowledgeReviewReceipt[]> {
    if (!this.reviewStore) return [];
    const records = await this.reviewStore.list();
    return records.filter((r) => r.projectId === this.projectId);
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
        existing.namespace === namespace;
      if (!sameTarget && !input.update) {
        throw new Error(
          'Knowledge Engine is already configured for a different vault; pass --update explicitly to change it.'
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
      this.loadReviews(),
    ]);
    const indexed = indexKnowledgeCorpus(
      corpus.notes,
      { projectId: config.projectId, namespace: config.namespace },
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
      this.loadReviews(),
    ]);
    return searchKnowledgeCorpus({
      ...input,
      notes: corpus.notes,
      projectScope: { projectId: config.projectId, namespace: config.namespace },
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
    const existingProposals = await this.loadProposals();
    if (existingProposals.some((p) => p.noteId === draft.id || p.path === relativePath)) {
      throw new Error('Duplicate knowledge proposal already exists.');
    }
    const markdown = renderProposalMarkdown(draft, config.namespace);
    const written = await this.vaultGateway.writeProposalNote(config, relativePath, markdown);
    const record = validateProposalRecord({
      schemaVersion: 1,
      id: this.newId(),
      projectId: config.projectId,
      worktreeId: this.worktreeId,
      createdAt: this.now(),
      noteId: draft.id,
      path: relativePath,
      type: draft.type,
      title: draft.title,
      visibility: draft.visibility,
      author: draft.author,
      authorRole: draft.authorRole,
      contentDigest: written.sha256,
      provenance: draft.provenance,
    });
    await this.proposalStore.append(record);
    return {
      ...record,
      reviewStatus: 'unreviewed' as const,
      authority: 'none' as const,
      untrustedData: true as const,
    };
  }

  async review(input: {
    path: string;
    decision: KnowledgeReviewDecision;
    digest: string;
    reviewer: string;
    note: string;
  }) {
    if (!this.reviewStore || !this.worktreeId) throw new Error('Review storage is not configured.');
    const config = await this.requireConfig();
    const safePath = validateKnowledgeRelativePath(input.path);
    const [corpus, proposals, reviews] = await Promise.all([
      this.vaultGateway.readCorpus(config),
      this.loadProposals(),
      this.loadReviews(),
    ]);
    const rawNote = corpus.notes.find((n) => n.path === safePath);
    if (!rawNote) throw new Error('Knowledge note not found or rejected: ' + safePath);
    const parsed = parseKnowledgeNote(rawNote, {
      projectId: config.projectId,
      namespace: config.namespace,
    });
    if (input.digest !== parsed.sha256) {
      throw new Error('Review digest does not match current note content (stale digest).');
    }
    const proposal = proposals.find((p) => p.path === safePath || p.noteId === parsed.noteId);
    const reviewer = assertHumanReviewer(input.reviewer, proposal?.author);
    const nextSequence =
      reviews
        .filter((r) => r.path === parsed.path)
        .reduce((max, r) => Math.max(max, r.sequence), 0) + 1;
    const receipt = validateKnowledgeReviewReceipt({
      schemaVersion: 1,
      id: this.newId(),
      projectId: config.projectId,
      worktreeId: this.worktreeId,
      sequence: nextSequence,
      recordedAt: this.now(),
      path: parsed.path,
      noteId: parsed.noteId,
      contentDigest: parsed.sha256,
      decision: input.decision,
      reviewer,
      note: input.note,
    });
    await this.reviewStore.append(receipt);
    const resolved = resolveReviewStatus(parsed, config.projectId, [...reviews, receipt]);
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
      this.loadReviews(),
    ]);
    return buildKnowledgeExport({
      notes: corpus.notes,
      projectScope: { projectId: config.projectId, namespace: config.namespace },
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
      this.loadReviews(),
    ]);
    return selectApprovedKnowledgeForContext({
      notes: corpus.notes,
      projectScope: { projectId: config.projectId, namespace: config.namespace },
      reviews,
      task: input.task,
      maxResults: input.maxResults,
    });
  }
}
