import { createHash, randomUUID } from 'node:crypto';
import { HarnessService } from '../../application/harness/service.js';
import { MemoryService } from '../../application/memory/service.js';
import { validateHarnessEvent } from '../../domain/harness/model.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { connectQuality } from '../quality/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';

// One deterministic UUID per run revision. Atomic exclusive publication of this
// slot prevents two processes from committing different next events.
export function eventId(runId: string, seq: number): string {
  const hash = createHash('sha256')
    .update('kyncode:harness:v1:' + runId + ':' + seq)
    .digest('hex');
  return (
    hash.slice(0, 8) +
    '-' +
    hash.slice(8, 12) +
    '-4' +
    hash.slice(13, 16) +
    '-8' +
    hash.slice(17, 20) +
    '-' +
    hash.slice(20, 32)
  );
}

export async function connectHarnessCore(
  project: string,
  beforeFinish?: (id: string, runId: string) => Promise<void>
) {
  const workspace = await openMemoryWorkspace(project);
  if (workspace.scope.kind !== 'git')
    throw new Error('Harness requires a Git worktree for quality evidence.');
  const { base, prefix, createBase } = workspace.storage;
  const now = () => new Date().toISOString();
  const memory = new MemoryService(workspace.repository, workspace.scope, randomUUID, now);
  const harness = new HarnessService(
    new FileRecordRepository(
      base,
      [...prefix, 'harness', 'v1', 'events'],
      validateHarnessEvent,
      'harness event',
      16000,
      createBase
    ),
    { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId },
    await connectQuality(project),
    memory,
    randomUUID,
    eventId,
    now,
    beforeFinish
  );
  return { workspace, harness };
}
