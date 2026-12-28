// Pure application service for the v0.11.0 Intelligence Engine.
// Bridges Quality, Harness, Agent Control and Knowledge Engine without modifying policies or auto-approving notes.
import {
  auditKnowledgeCorpus,
  buildPreventiveAdvice,
  buildPromotionProposalDraft,
  correlateIntelligence,
  validateKnowledgePromotionRecord,
  type IntelligenceEvidenceInput,
  type IntelligenceKnowledgeNoteMeta,
  type KnowledgePromotionRecord,
} from '../../domain/intelligence/model.js';
import type { KnowledgeNoteType } from '../../domain/knowledge/model.js';
import type { ControlService } from '../control/service.js';
import type { HarnessService } from '../harness/service.js';
import type { KnowledgeRecordStore, KnowledgeService } from '../knowledge/service.js';
import type { QualityScope, QualityService } from '../quality/service.js';

export interface IntelligenceRepoFiles {
  sha256(relativePath: string): Promise<string | null>;
}

export class IntelligenceService {
  constructor(
    private readonly scope: QualityScope,
    private readonly quality: Pick<QualityService, 'auditHistory'>,
    private readonly harness: Pick<HarnessService, 'auditHistory'>,
    private readonly control: Pick<ControlService, 'auditHistory' | 'audit'>,
    private readonly knowledge: Pick<
      KnowledgeService,
      'index' | 'search' | 'propose' | 'export' | 'selectForContext'
    >,
    private readonly readKnowledgeSnapshot: () => Promise<{
      vaultInitialized: boolean;
      vaultId: string | null;
      notes: IntelligenceKnowledgeNoteMeta[];
      privateNotesOmitted: number;
    }>,
    private readonly repoFiles: IntelligenceRepoFiles,
    private readonly promotions: KnowledgeRecordStore<KnowledgePromotionRecord>,
    private readonly hash: (value: unknown) => string,
    private readonly stableId: (namespace: string, key: unknown) => string,
    private readonly now: () => string
  ) {}

  private async loadPromotions(vaultId: string | null): Promise<KnowledgePromotionRecord[]> {
    const raw = (await this.promotions.list()).map(validateKnowledgePromotionRecord);
    for (const r of raw) {
      if (r.projectId !== this.scope.projectId) {
        throw new Error('Knowledge promotion record belongs to a different project.');
      }
      const expectedId = this.stableId('intelligence-promotion', [
        r.projectId,
        r.vaultId,
        r.patternKey,
      ]);
      if (r.id !== expectedId) {
        throw new Error('Tampered knowledge promotion record identity detected.');
      }
    }
    return vaultId === null ? raw : raw.filter((r) => r.vaultId === vaultId);
  }

  private async collectRepoFileDigests(
    notes: readonly IntelligenceKnowledgeNoteMeta[]
  ): Promise<Map<string, string | null>> {
    const repoFileDigests = new Map<string, string | null>();
    for (const note of notes) {
      if (note.visibility !== 'project') continue;
      for (const prov of note.provenance) {
        if (!prov.path || prov.kind === 'knowledge-note') continue;
        if (!repoFileDigests.has(prov.path)) {
          repoFileDigests.set(prov.path, await this.repoFiles.sha256(prov.path));
        }
      }
    }
    return repoFileDigests;
  }

  private async collectEvidence(): Promise<IntelligenceEvidenceInput> {
    const histories = await this.harness.auditHistory();
    const [quality, controlHistory, knowledgeSnap] = await Promise.all([
      this.quality.auditHistory(),
      this.control.auditHistory(),
      this.readKnowledgeSnapshot(),
    ]);
    const promotions = await this.loadPromotions(knowledgeSnap.vaultId);
    const repoFileDigests = knowledgeSnap.vaultInitialized
      ? await this.collectRepoFileDigests(knowledgeSnap.notes)
      : new Map<string, string | null>();

    const controlBlockersByContract: Record<string, string[]> = {};
    for (const contract of controlHistory.contracts) {
      if (contract.worktreeId !== this.scope.worktreeId) continue;
      try {
        const audit = await this.control.audit(contract.id);
        if (audit.blockers.length > 0) {
          controlBlockersByContract[contract.id] = audit.blockers;
        }
      } catch {
        controlBlockersByContract[contract.id] = ['audit_unavailable'];
      }
    }

    return {
      specs: quality.specs,
      runs: quality.runs,
      completions: quality.completions,
      histories,
      contracts: controlHistory.contracts,
      contractEvidence: controlHistory.evidence,
      controlBlockersByContract,
      vaultInitialized: knowledgeSnap.vaultInitialized,
      vaultId: knowledgeSnap.vaultId,
      knowledgeNotes: knowledgeSnap.notes,
      privateNotesOmitted: knowledgeSnap.privateNotesOmitted,
      promotions,
      repoFileDigests,
    };
  }

  async correlate(input?: { workflow?: string; minOccurrences?: number }) {
    const evidence = await this.collectEvidence();
    return correlateIntelligence(evidence, {
      projectId: this.scope.projectId,
      now: this.now(),
      workflow: input?.workflow,
      minOccurrences: input?.minOccurrences,
      hash: this.hash,
    });
  }

  async metrics(input?: { workflow?: string; minOccurrences?: number }) {
    const result = await this.correlate(input);
    return {
      schemaVersion: 1 as const,
      asOf: result.asOf,
      projectId: result.projectId,
      workflow: result.workflow,
      authority: 'none' as const,
      policyChanged: false as const,
      metrics: result.metrics,
      limitations: result.limitations,
    };
  }

  async promote(input: {
    patternId: string;
    workflow?: string;
    id?: string;
    type?: KnowledgeNoteType;
    author?: string;
    authorRole?: 'agent' | 'human';
    minOccurrences?: number;
  }) {
    const evidence = await this.collectEvidence();
    if (!evidence.vaultInitialized || !evidence.vaultId) {
      throw new Error(
        'Knowledge Engine is not initialized for this project. Run kyn knowledge init before promoting patterns.'
      );
    }
    const correlated = correlateIntelligence(evidence, {
      projectId: this.scope.projectId,
      now: this.now(),
      workflow: input.workflow,
      minOccurrences: input.minOccurrences,
      hash: this.hash,
    });
    const pattern = correlated.patterns.find((p) => p.patternId === input.patternId);
    if (!pattern) {
      throw new Error('Pattern not current for this project/filter; rerun kyn learning correlate.');
    }
    const existing = evidence.promotions.find((p) => p.patternKey === pattern.patternKey);
    if (existing) {
      const currentStatus =
        evidence.knowledgeNotes.find((n) => n.path === existing.path)?.reviewStatus ?? 'unreviewed';
      return {
        promoted: false,
        deduplicated: true,
        promotion: existing,
        reviewStatus: currentStatus,
        authority: 'none' as const,
        policyChanged: false as const,
      };
    }

    const draft = buildPromotionProposalDraft({
      pattern,
      id: input.id,
      type: input.type,
      author: input.author,
      authorRole: input.authorRole,
    });
    const proposal = await this.knowledge.propose(draft);
    const promotion = validateKnowledgePromotionRecord({
      schemaVersion: 1,
      id: this.stableId('intelligence-promotion', [
        this.scope.projectId,
        evidence.vaultId,
        pattern.patternKey,
      ]),
      projectId: this.scope.projectId,
      vaultId: evidence.vaultId,
      worktreeId: this.scope.worktreeId,
      createdAt: this.now(),
      patternId: pattern.patternId,
      patternKey: pattern.patternKey,
      kind: pattern.kind,
      workflow: pattern.workflow,
      target: pattern.target,
      evidenceDigest: pattern.evidenceDigest,
      proposalId: proposal.id,
      noteId: proposal.noteId,
      path: proposal.path,
    });
    await this.promotions.append(promotion);
    return {
      promoted: true,
      deduplicated: false,
      promotion,
      proposal,
      reviewStatus: 'unreviewed' as const,
      authority: 'none' as const,
      policyChanged: false as const,
    };
  }

  async auditKnowledge() {
    const evidence = await this.collectEvidence();
    if (!evidence.vaultInitialized || !evidence.vaultId) {
      throw new Error(
        'Knowledge Engine is not initialized for this project. Run kyn knowledge init.'
      );
    }
    return auditKnowledgeCorpus({
      projectId: this.scope.projectId,
      vaultId: evidence.vaultId,
      now: this.now(),
      notes: evidence.knowledgeNotes,
      privateNotesOmitted: evidence.privateNotesOmitted,
      specs: evidence.specs,
      runs: evidence.runs,
      histories: evidence.histories,
      contracts: evidence.contracts,
      repoFileDigests: evidence.repoFileDigests ?? new Map<string, string | null>(),
    });
  }

  async advise(input: {
    task: string;
    workflow?: string;
    maxResults?: number;
    maxChars?: number;
    minOccurrences?: number;
  }) {
    const evidence = await this.collectEvidence();
    const correlated = correlateIntelligence(evidence, {
      projectId: this.scope.projectId,
      now: this.now(),
      workflow: input.workflow,
      minOccurrences: input.minOccurrences,
      hash: this.hash,
    });
    return buildPreventiveAdvice({
      projectId: this.scope.projectId,
      now: this.now(),
      task: input.task,
      workflow: input.workflow,
      patterns: correlated.patterns,
      notes: evidence.knowledgeNotes,
      privateNotesOmitted: evidence.privateNotesOmitted,
      maxResults: input.maxResults,
      maxChars: input.maxChars,
    });
  }
}
