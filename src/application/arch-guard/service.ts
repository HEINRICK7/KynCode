import type { ArchGuardRule, ArchPreset } from '../../domain/autonomous/config.js';
import {
  evaluateArchitectureGuard,
  type ArchGuardReport,
  type SourceImport,
} from '../../domain/arch-guard/model.js';

export interface DependencyGraphPort {
  collect(sourceRoot: string): Promise<{ files: string[]; imports: SourceImport[] }>;
}

export class ArchGuardService {
  constructor(private readonly graph: DependencyGraphPort) {}

  async check(options: {
    preset: ArchPreset;
    sourceRoot: string;
    rules: readonly ArchGuardRule[];
    forbidCycles: boolean;
    frontendGeneratedPaths?: readonly string[];
    frontendModelPaths?: readonly string[];
  }): Promise<ArchGuardReport> {
    const collected = await this.graph.collect(options.sourceRoot);
    return evaluateArchitectureGuard({
      files: collected.files,
      imports: collected.imports,
      preset: options.preset,
      sourceRoot: options.sourceRoot,
      rules: options.rules,
      forbidCycles: options.forbidCycles,
      frontendGeneratedPaths: options.frontendGeneratedPaths,
      frontendModelPaths: options.frontendModelPaths,
    });
  }
}
