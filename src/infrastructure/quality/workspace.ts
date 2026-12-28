import { createHash, randomUUID } from 'node:crypto';
import { QualityService } from '../../application/quality/service.js';
import {
  validateSpecification,
  validateRun,
  validateCompletion,
} from '../../domain/quality/model.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { gitSnapshot } from './git-snapshot.js';
import { readSafeFile } from '../workspace/git-files.js';
import { runGate } from './gate-runner.js';

export async function connectQuality(project: string) {
  const workspace = await openMemoryWorkspace(project);
  if (workspace.scope.kind !== 'git')
    throw new Error('Quality Engine v0.3 requires a Git worktree for snapshot-bound evidence.');
  const { base, prefix, createBase } = workspace.storage;
  const folder = [...prefix, 'quality', 'v1'];
  return new QualityService(
    {
      specs: new FileRecordRepository(
        base,
        [...folder, 'specs'],
        validateSpecification,
        'specification',
        128000,
        createBase
      ),
      runs: new FileRecordRepository(
        base,
        [...folder, 'runs'],
        validateRun,
        'quality run',
        128000,
        createBase
      ),
      completions: new FileRecordRepository(
        base,
        [...folder, 'completions'],
        validateCompletion,
        'completion',
        128000,
        createBase
      ),
    },
    { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId },
    {
      readConfig: async () => {
        const policy = await readSafeFile(workspace.root, '.kyncode/governance.md', 128000);
        if (!policy.toString('utf8').trim())
          throw new Error('Governance policy is empty; run kyn setup.');
        const raw = await readSafeFile(workspace.root, '.kyncode/quality.json', 128000);
        try {
          return JSON.parse(raw.toString('utf8'));
        } catch {
          throw new Error('Quality configuration must contain valid JSON.');
        }
      },
      snapshot: () => gitSnapshot(workspace.root),
      runGate: (gate) => runGate(workspace.root, gate),
    },
    (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    randomUUID,
    () => new Date().toISOString()
  );
}
