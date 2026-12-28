import { LearningService } from '../../application/learning/service.js';
import {
  validateLearningReviewerBinding,
  validateReview,
  validateUsage,
} from '../../domain/learning/records.js';
import { connectHarness } from '../harness/workspace.js';
import { createProjectTrustAuthorityStore } from '../knowledge/workspace.js';
import { connectQuality } from '../quality/workspace.js';
import { ed25519Verifier } from '../runtime/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../storage/stable-id.js';

export async function connectLearning(project: string) {
  const { workspace, harness } = await connectHarness(project);
  const { base, prefix, createBase } = workspace.storage;
  const scope = { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId };
  return new LearningService(
    scope,
    await connectQuality(project),
    harness,
    new FileRecordRepository(
      base,
      [...prefix, 'learning', 'v1', 'usage'],
      validateUsage,
      'usage record',
      16000,
      createBase
    ),
    new FileRecordRepository(
      base,
      [...prefix, 'learning', 'v2', 'reviews'],
      validateReview,
      'learning review',
      16000,
      createBase
    ),
    hashRecord,
    stableRecordId,
    () => new Date().toISOString(),
    new FileRecordRepository(
      base,
      [...prefix, 'learning', 'v2', 'reviewers'],
      validateLearningReviewerBinding,
      'learning reviewer',
      16000,
      createBase
    ),
    ed25519Verifier,
    createProjectTrustAuthorityStore(workspace)
  );
}
