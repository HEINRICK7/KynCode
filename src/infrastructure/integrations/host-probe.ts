import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type {
  CliProbeResult,
  HookProbeResult,
  HostProbePort,
} from '../../application/integrations/service.js';

function sanitizeVersionLine(raw: string): string | null {
  const first = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/[\x00-\x1f\x7f]/g, '').trim())
    .find((line) => line.length > 0);
  return first ? first.slice(0, 120) : null;
}

async function resolveExecutable(command: string): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(command)) return null;
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      await access(candidate, constants.X_OK);
      const info = await stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
      // Keep scanning PATH entries.
    }
  }
  return null;
}

export class NodeHostProbe implements HostProbePort {
  constructor(private readonly userHomeDir: string) {}

  async probeCli(commands: readonly string[]): Promise<CliProbeResult> {
    for (const command of commands) {
      const resolved = await resolveExecutable(command);
      if (!resolved) continue;
      const result = spawnSync(resolved, ['--version'], {
        shell: false,
        timeout: 3000,
        encoding: 'utf8',
      });
      const version =
        result.status === 0 ? sanitizeVersionLine(result.stdout || result.stderr || '') : null;
      return { installed: true, command, version };
    }
    return { installed: false, command: null, version: null };
  }

  async probeHooks(relativeHomePath: string): Promise<HookProbeResult> {
    const segments = relativeHomePath.split('/');
    if (segments.some((s) => !s || s === '.' || s === '..')) {
      throw new Error(`Invalid hooks inspection path: ${relativeHomePath}`);
    }
    const target = join(this.userHomeDir, ...segments);
    try {
      await lstat(target);
      return {
        path: `~/${relativeHomePath}`,
        status: 'present_preserved',
        modifiedByKyncode: false,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          path: `~/${relativeHomePath}`,
          status: 'absent',
          modifiedByKyncode: false,
        };
      }
      return {
        path: `~/${relativeHomePath}`,
        status: 'present_preserved',
        modifiedByKyncode: false,
      };
    }
  }
}
