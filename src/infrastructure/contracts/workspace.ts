import { createHash } from 'node:crypto';
import {
  ContractSyncService,
  type ContractWorkspacePort,
} from '../../application/contracts/service.js';
import { globMatches } from '../../domain/arch-guard/model.js';
import type { ContractLock } from '../../domain/contracts/model.js';
import { loadUnifiedConfig, writeSafeProjectFile } from '../autonomous/config-loader.js';
import { runSafeCommand } from '../autonomous/exec-safe.js';
import { gitPaths, readSafeFile, safeFile } from '../workspace/git-files.js';

export const CONTRACT_LOCK_PATH = '.kyncode/contracts.lock.json';

export class LocalContractWorkspace implements ContractWorkspacePort {
  constructor(private readonly projectRoot: string) {}

  async readLock(): Promise<ContractLock | null> {
    const found = await safeFile(this.projectRoot, CONTRACT_LOCK_PATH);
    if (!found) return null;
    const raw = await readSafeFile(this.projectRoot, CONTRACT_LOCK_PATH, 256 * 1024);
    const parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(raw)
    ) as ContractLock;
    if (parsed.schemaVersion !== 1 || !parsed.triggerDigests || !parsed.protectedDigests) {
      throw new Error('Invalid contracts lockfile schema.');
    }
    return parsed;
  }

  async saveLock(lock: ContractLock): Promise<void> {
    await writeSafeProjectFile(
      this.projectRoot,
      CONTRACT_LOCK_PATH,
      JSON.stringify(lock, null, 2) + '\n',
      true
    );
  }

  async digestGlobs(globs: readonly string[]): Promise<Record<string, string>> {
    const all = await gitPaths(this.projectRoot);
    const matched = all.filter((path) => globs.some((g) => globMatches(g, path))).sort();
    const digests: Record<string, string> = {};
    for (const path of matched) {
      const buf = await readSafeFile(this.projectRoot, path, 4 * 1024 * 1024);
      digests[path] = createHash('sha256').update(buf).digest('hex');
    }
    return digests;
  }

  async runGenerator(spec: Parameters<typeof runSafeCommand>[1]) {
    const res = await runSafeCommand(this.projectRoot, spec);
    return {
      id: res.id,
      status: res.status,
      exitCode: res.exitCode,
      diagnostic: res.diagnostic,
    };
  }
}

export async function connectContracts(projectRoot: string) {
  const { config } = await loadUnifiedConfig(projectRoot);
  return {
    config,
    service: new ContractSyncService(
      config.contracts,
      new LocalContractWorkspace(projectRoot),
      () => new Date().toISOString()
    ),
  };
}
