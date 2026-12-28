import { createHash } from 'node:crypto';
import { RegistryService, type RegistrySource } from '../../application/registry/service.js';
import { validateRegistryManifest, validateRegistryReview } from '../../domain/registry/model.js';
import { assertContextText } from '../../domain/context/retrieval.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { gitPaths, readSafeFile, safeFile } from '../workspace/git-files.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../storage/stable-id.js';

class LocalRegistry implements RegistrySource {
  constructor(
    private readonly root: string,
    private readonly git: boolean
  ) {}
  async entries() {
    const manifestPath = '.kyncode/registry.json';
    if (!(await safeFile(this.root, manifestPath))) return [];
    const raw = await readSafeFile(this.root, manifestPath, 64000);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      throw new Error('Registry manifest must be valid UTF-8 JSON.');
    }
    const entries = validateRegistryManifest(parsed);
    const paths = entries.flatMap((e) =>
      e.enabled && e.source.kind === 'local' ? [e.source.path] : []
    );
    const visible = this.git ? new Set(await gitPaths(this.root, paths)) : undefined;
    return Promise.all(
      entries.map(async (entry) => {
        if (!entry.enabled || entry.source.kind === 'remote') return { entry, sourceSha256: null };
        if (visible && !visible.has(entry.source.path))
          throw new Error('Registry metadata missing or ignored: ' + entry.source.path);
        const bytes = await readSafeFile(this.root, entry.source.path, 64000);
        assertContextText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        return { entry, sourceSha256: createHash('sha256').update(bytes).digest('hex') };
      })
    );
  }
}
export async function connectRegistry(project: string) {
  const workspace = await openMemoryWorkspace(project);
  const { base, prefix, createBase } = workspace.storage;
  return new RegistryService(
    { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId },
    new LocalRegistry(workspace.root, workspace.scope.kind === 'git'),
    new FileRecordRepository(
      base,
      [...prefix, 'registry', 'v1', 'reviews'],
      validateRegistryReview,
      'registry review',
      16000,
      createBase
    ),
    hashRecord,
    stableRecordId,
    () => new Date().toISOString()
  );
}
