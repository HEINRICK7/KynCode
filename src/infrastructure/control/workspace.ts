import { exactObject } from '../../domain/shared/record-validation.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { safeFile, readSafeFile } from '../workspace/git-files.js';
import { ControlService } from '../../application/control/service.js';
import { validateContract, validateEvidence } from '../../domain/control/model.js';
import { connectHarnessCore } from '../harness/core.js';
import { connectQuality } from '../quality/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../storage/stable-id.js';
import { GitControl } from './git-control.js';

export async function connectControl(project: string): Promise<ControlService> {
  const { workspace, harness } = await connectHarnessCore(project);
  const { base, prefix, createBase } = workspace.storage;
  const folder = [...prefix, 'control', 'v1'];
  return new ControlService(
    new FileRecordRepository(
      base,
      [...folder, 'contracts'],
      validateContract,
      'agent contract',
      128000,
      createBase
    ),
    new FileRecordRepository(
      base,
      [...folder, 'evidence'],
      validateEvidence,
      'control evidence',
      16000,
      createBase
    ),
    { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId },
    new GitControl(workspace.root),
    harness,
    await connectQuality(project),
    hashRecord,
    stableRecordId,
    () => new Date().toISOString()
  );
}

/** Strict local project policy; absent is legacy-compatible. */
export async function contractRequired(project: string): Promise<boolean> {
  const { root } = await openMemoryWorkspace(project);
  const name = '.kyncode/control.json';
  if (!(await safeFile(root, name))) return false;
  const value = exactObject(
    JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(await readSafeFile(root, name, 4096))
    ),
    ['schemaVersion', 'requireContract']
  );
  if (value.schemaVersion !== 1 || typeof value.requireContract !== 'boolean')
    throw new Error('Invalid strict contract configuration.');
  return value.requireContract;
}
