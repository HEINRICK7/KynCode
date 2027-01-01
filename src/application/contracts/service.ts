import type { ContractsConfig, SafeCommandSpec } from '../../domain/autonomous/config.js';
import {
  evaluateContractSyncState,
  type ContractLock,
  type ContractSyncStatus,
} from '../../domain/contracts/model.js';

export interface ContractCommandOutcome {
  id: string;
  status: 'passed' | 'failed' | 'timed_out' | 'output_limit' | 'error';
  exitCode: number | null;
  diagnostic: string | null;
}

export interface ContractWorkspacePort {
  readLock(): Promise<ContractLock | null>;
  saveLock(lock: ContractLock): Promise<void>;
  digestGlobs(globs: readonly string[]): Promise<Record<string, string>>;
  runGenerator(spec: SafeCommandSpec): Promise<ContractCommandOutcome>;
}

export class ContractSyncService {
  constructor(
    private readonly config: ContractsConfig | null,
    private readonly workspace: ContractWorkspacePort,
    private readonly now: () => string
  ) {}

  async check(): Promise<ContractSyncStatus & { configured: boolean }> {
    if (!this.config) {
      return {
        schemaVersion: 1,
        configured: false,
        ok: true,
        lockPresent: false,
        syncRequired: false,
        changedTriggers: [],
        manualEditViolations: [],
        missingProtected: [],
      };
    }
    const [lock, triggers, protectedFiles] = await Promise.all([
      this.workspace.readLock(),
      this.workspace.digestGlobs(this.config.triggerPaths),
      this.workspace.digestGlobs(this.config.protectedPaths),
    ]);
    return {
      configured: true,
      ...evaluateContractSyncState(lock, triggers, protectedFiles),
    };
  }

  async sync() {
    if (!this.config) {
      throw new Error('No "contracts" section configured in .kyncode/config.json.');
    }
    const steps: ContractCommandOutcome[] = [];
    for (const cmd of [this.config.specGenerator, this.config.clientGenerator]) {
      if (!cmd) continue;
      const result = await this.workspace.runGenerator(cmd);
      steps.push(result);
      if (result.status !== 'passed') {
        return {
          synced: false,
          steps,
          lock: null,
          error: result.diagnostic ?? `Generator "${cmd.id}" failed.`,
        };
      }
    }
    const [triggerDigests, protectedDigests] = await Promise.all([
      this.workspace.digestGlobs(this.config.triggerPaths),
      this.workspace.digestGlobs(this.config.protectedPaths),
    ]);
    const lock: ContractLock = {
      schemaVersion: 1,
      syncedAt: this.now(),
      triggerDigests,
      protectedDigests,
    };
    await this.workspace.saveLock(lock);
    return { synced: true, steps, lock, error: null };
  }
}
