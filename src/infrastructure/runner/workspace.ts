import { join } from 'node:path';
import { MonorepoRunnerService, type RunnerPort } from '../../application/runner/service.js';
import type { SafeCommandSpec, WorkspaceSpec } from '../../domain/autonomous/config.js';
import { loadUnifiedConfig } from '../autonomous/config-loader.js';
import { runSafeCommand } from '../autonomous/exec-safe.js';
import { gitBytes, gitPaths, readSafeFile, safeFile } from '../workspace/git-files.js';

function parseNul(buf: Buffer): string[] {
  return new TextDecoder('utf-8', { fatal: true }).decode(buf).split('\0').filter(Boolean);
}

async function discoverPackageWorkspaces(root: string): Promise<WorkspaceSpec[]> {
  const pkgPath = await safeFile(root, 'package.json');
  if (!pkgPath) return [];
  const raw = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      await readSafeFile(root, 'package.json', 128 * 1024)
    )
  ) as {
    workspaces?: unknown;
  };
  const globs = Array.isArray(raw.workspaces) ? raw.workspaces.map(String) : [];
  if (!globs.length) return [];

  const allFiles = await gitPaths(root);
  const dirs = new Set<string>();
  for (const glob of globs) {
    const clean = glob.replace(/\/\*$/, '');
    for (const file of allFiles) {
      if (file.endsWith('/package.json') && file.startsWith(clean + '/')) {
        dirs.add(file.slice(0, -'/package.json'.length));
      }
    }
  }
  const metas: Array<{
    id: string;
    path: string;
    pkgName: string;
    deps: string[];
    hasTest: boolean;
  }> = [];
  for (const dir of [...dirs].sort()) {
    const data = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        await readSafeFile(root, `${dir}/package.json`, 64 * 1024)
      )
    ) as {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    const id = dir.split('/').pop() ?? dir;
    metas.push({
      id,
      path: dir,
      pkgName: data.name ?? id,
      deps: [...Object.keys(data.dependencies ?? {}), ...Object.keys(data.devDependencies ?? {})],
      hasTest: Boolean(data.scripts?.test),
    });
  }
  const nameToId = new Map(metas.map((m) => [m.pkgName, m.id]));
  return metas.map((m) => ({
    id: m.id,
    path: m.path,
    dependsOn: [
      ...new Set(
        m.deps.map((d) => nameToId.get(d)).filter((x): x is string => Boolean(x && x !== m.id))
      ),
    ],
    verifyCommands: m.hasTest
      ? [{ id: 'test', program: 'npm', args: ['run', 'test'], timeoutMs: 60000 }]
      : [],
  }));
}

export class LocalMonorepoRunner implements RunnerPort {
  constructor(
    private readonly projectRoot: string,
    private readonly configured: readonly WorkspaceSpec[]
  ) {}

  async listWorkspaces(): Promise<WorkspaceSpec[]> {
    if (this.configured.length > 0) return [...this.configured];
    return discoverPackageWorkspaces(this.projectRoot);
  }

  async listChangedFiles(baseRef?: string): Promise<string[]> {
    const files = new Set<string>();
    const statusBuf = await gitBytes(this.projectRoot, 'status', '--porcelain', '-z');
    const entries = parseNul(statusBuf);
    let i = 0;
    while (i < entries.length) {
      const entry = entries[i++];
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      files.add(entry.slice(3));
      if (code.includes('R') || code.includes('C')) {
        if (i < entries.length) files.add(entries[i++]);
      }
    }
    if (baseRef) {
      const diffBuf = await gitBytes(
        this.projectRoot,
        'diff',
        '--name-only',
        '-z',
        `${baseRef}...HEAD`
      );
      for (const f of parseNul(diffBuf)) files.add(f);
    }
    return [...files].sort();
  }

  async runWorkspaceCommand(workspacePath: string, spec: SafeCommandSpec) {
    const res = await runSafeCommand(join(this.projectRoot, workspacePath), spec);
    return {
      id: res.id,
      status: res.status,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      diagnostic: res.diagnostic,
    };
  }
}

export async function connectRunner(projectRoot: string) {
  const { config } = await loadUnifiedConfig(projectRoot);
  return new MonorepoRunnerService(
    new LocalMonorepoRunner(projectRoot, config.monorepo.workspaces)
  );
}
