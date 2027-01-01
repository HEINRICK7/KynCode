import type { SafeCommandSpec, WorkspaceSpec } from '../../domain/autonomous/config.js';
import { computeAffectedWorkspaces } from '../../domain/runner/model.js';

export interface RunnerPort {
  listWorkspaces(): Promise<WorkspaceSpec[]>;
  listChangedFiles(baseRef?: string): Promise<string[]>;
  runWorkspaceCommand(
    workspacePath: string,
    spec: SafeCommandSpec
  ): Promise<{
    id: string;
    status: string;
    exitCode: number | null;
    durationMs: number;
    diagnostic: string | null;
  }>;
}

export class MonorepoRunnerService {
  constructor(private readonly port: RunnerPort) {}

  async affected(baseRef?: string, includeAll = false) {
    const [workspaces, changedFiles] = await Promise.all([
      this.port.listWorkspaces(),
      includeAll ? Promise.resolve([]) : this.port.listChangedFiles(baseRef),
    ]);
    return computeAffectedWorkspaces(workspaces, changedFiles, includeAll);
  }

  async verify(baseRef?: string, includeAll = false) {
    const workspaces = await this.port.listWorkspaces();
    const byId = new Map(workspaces.map((w) => [w.id, w]));
    const plan = await this.affected(baseRef, includeAll);
    const results: Array<{
      workspaceId: string;
      path: string;
      commandId: string;
      status: string;
      exitCode: number | null;
      durationMs: number;
      diagnostic: string | null;
    }> = [];

    for (const id of plan.order) {
      const ws = byId.get(id);
      if (!ws) continue;
      for (const cmd of ws.verifyCommands) {
        const res = await this.port.runWorkspaceCommand(ws.path, cmd);
        results.push({
          workspaceId: ws.id,
          path: ws.path,
          commandId: res.id,
          status: res.status,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
          diagnostic: res.diagnostic,
        });
      }
    }

    return {
      schemaVersion: 1,
      passed: results.every((r) => r.status === 'passed'),
      plan,
      results,
    };
  }
}
