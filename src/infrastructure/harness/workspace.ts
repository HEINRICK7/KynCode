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
export async function connectHarness(project: string) {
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
    async (id, runId) => {
      const { connectControl, contractRequired } = await import('../control/workspace.js');
      const control = await connectControl(project);
      if ((await contractRequired(project)) && !(await control.forHarness(id)))
        throw new Error('Project requires a bound agent contract.');
      await control.requireFinish(id, runId);
      const { connectRuntime, runtimeRequired } = await import('../runtime/workspace.js');
      await (await connectRuntime(project)).requireFinish(id, await runtimeRequired(project));
    }
  );
  return { workspace, harness };
}
