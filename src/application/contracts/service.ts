import {
  diffOpenApiSpecs,
  parseOpenApiDocument,
  type OpenApiDiffReport,
} from '../../domain/contracts/openapi-diff.js';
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
  readOptionalFile?(relativePath: string): Promise<string | null>;
  readGitRefFile?(ref: string, relativePath: string): Promise<string | null>;
  saveBaselineSpec?(content: string): Promise<void>;
  readBaselineSpec?(): Promise<string | null>;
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
    if (
      this.config.openApiSpecPath &&
      this.workspace.readOptionalFile &&
      this.workspace.saveBaselineSpec
    ) {
      const specText = await this.workspace.readOptionalFile(this.config.openApiSpecPath);
      if (specText !== null) {
        await this.workspace.saveBaselineSpec(specText);
      }
    }
    return { synced: true, steps, lock, error: null };
  }

  async diff(
    options: { basePath?: string; currentPath?: string; baseRef?: string } = {}
  ): Promise<OpenApiDiffReport & { baseSource: string; currentSource: string }> {
    const currentRel = options.currentPath ?? this.config?.openApiSpecPath;
    if (!currentRel) {
      throw new Error(
        'No OpenAPI spec path provided (pass --current or set contracts.openApiSpecPath in .kyncode/config.json).'
      );
    }
    const currentText = this.workspace.readOptionalFile
      ? await this.workspace.readOptionalFile(currentRel)
      : null;
    if (currentText === null) {
      throw new Error(`Current OpenAPI spec not found: ${currentRel}`);
    }
    let baseText: string | null = null;
    let baseSource = '';
    if (options.basePath && this.workspace.readOptionalFile) {
      baseText = await this.workspace.readOptionalFile(options.basePath);
      baseSource = options.basePath;
    } else if (options.baseRef && this.workspace.readGitRefFile) {
      baseText = await this.workspace.readGitRefFile(options.baseRef, currentRel);
      baseSource = `${options.baseRef}:${currentRel}`;
    } else if (this.workspace.readBaselineSpec) {
      baseText = await this.workspace.readBaselineSpec();
      baseSource = '.kyncode/contracts.openapi.baseline';
    }
    if (baseText === null) {
      throw new Error(
        'No OpenAPI baseline found. Run `kyn contracts sync` first or pass --base <file|git-ref>.'
      );
    }
    const report = diffOpenApiSpecs(
      parseOpenApiDocument(baseText),
      parseOpenApiDocument(currentText)
    );
    return { ...report, baseSource, currentSource: currentRel };
  }
}
