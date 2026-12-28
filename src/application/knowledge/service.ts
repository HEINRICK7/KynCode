// Pure application use cases for the read-only Knowledge Engine MVP.
import {
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_NOTICE,
  capIssues,
  indexKnowledgeCorpus,
  searchKnowledgeCorpus,
  validateKnowledgeConfig,
  type KnowledgeConfig,
  type KnowledgeIssue,
  type KnowledgeNoteInput,
  type KnowledgeScanSummary,
} from '../../domain/knowledge/model.js';

export interface KnowledgeConfigStore {
  load(): Promise<KnowledgeConfig | null>;
  save(config: KnowledgeConfig, allowUpdate: boolean): Promise<void>;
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
}

export class KnowledgeService {
  constructor(
    private readonly configStore: KnowledgeConfigStore,
    private readonly vaultGateway: KnowledgeVaultGateway,
    private readonly projectId: string,
    private readonly now: () => string
  ) {}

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
    const corpus = await this.vaultGateway.readCorpus(config);
    const indexed = indexKnowledgeCorpus(
      corpus.notes,
      { projectId: config.projectId, namespace: config.namespace },
      { includePrivate }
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
    const corpus = await this.vaultGateway.readCorpus(config);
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
    });
  }
}
