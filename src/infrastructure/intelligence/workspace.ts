import { createHash } from 'node:crypto';
import { IntelligenceService } from '../../application/intelligence/service.js';
import { KnowledgeService } from '../../application/knowledge/service.js';
import {
  validateKnowledgePromotionRecord,
  type IntelligenceKnowledgeNoteMeta,
  type KnowledgePromotionRecord,
} from '../../domain/intelligence/model.js';
import { connectControl } from '../control/workspace.js';
import { connectHarness } from '../harness/workspace.js';
import { connectKnowledge } from '../knowledge/workspace.js';
import { connectQuality } from '../quality/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../storage/stable-id.js';
import { readSafeFile, safeFile } from '../workspace/git-files.js';

export async function connectIntelligence(project: string, stateHome?: string) {
  const { workspace, harness } = await connectHarness(project);
  const quality = await connectQuality(project);
  const control = await connectControl(project);
  const knowledgeCtx = await connectKnowledge(project, stateHome);
  const knowledge = new KnowledgeService(
    knowledgeCtx.configStore,
    knowledgeCtx.vaultGateway,
    knowledgeCtx.projectId,
    knowledgeCtx.now,
    knowledgeCtx.proposalStore,
    knowledgeCtx.reviewStore,
    knowledgeCtx.newId,
    knowledgeCtx.worktreeId,
    knowledgeCtx.reviewerStore,
    knowledgeCtx.signatures,
    knowledgeCtx.hash,
    knowledgeCtx.stableId
  );

  const { base, prefix, createBase } = workspace.storage;
  const scope = { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId };

  return new IntelligenceService(
    scope,
    quality,
    harness,
    control,
    knowledge,
    async () => {
      const config = await knowledgeCtx.configStore.load();
      if (!config) {
        return {
          vaultInitialized: false,
          vaultId: null,
          notes: [] as IntelligenceKnowledgeNoteMeta[],
          privateNotesOmitted: 0,
        };
      }
      const idx = await knowledge.index();
      const corpus = await knowledgeCtx.vaultGateway.readCorpus(config);
      const bodyByPath = new Map(corpus.notes.map((n) => [n.path, n.content]));
      const notes: IntelligenceKnowledgeNoteMeta[] = idx.notes.map((n) => ({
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
        ...(n.visibility === 'project' && n.reviewStatus === 'approved'
          ? { content: bodyByPath.get(n.path) }
          : {}),
      }));
      return {
        vaultInitialized: true,
        vaultId: config.vaultId,
        notes,
        privateNotesOmitted: idx.omitted.private,
      };
    },
    {
      sha256: async (relativePath: string) => {
        try {
          if (!(await safeFile(workspace.root, relativePath))) return null;
          const bytes = await readSafeFile(workspace.root, relativePath, 2 * 1024 * 1024);
          return createHash('sha256').update(bytes).digest('hex');
        } catch {
          return null;
        }
      },
    },
    new FileRecordRepository<KnowledgePromotionRecord>(
      base,
      [...prefix, 'intelligence', 'v1', 'promotions'],
      validateKnowledgePromotionRecord,
      'knowledge promotion',
      16_384,
      createBase
    ),
    hashRecord,
    stableRecordId,
    () => new Date().toISOString()
  );
}
