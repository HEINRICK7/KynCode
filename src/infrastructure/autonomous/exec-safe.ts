import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { SafeCommandSpec } from '../../domain/autonomous/config.js';

export interface SafeExecResult {
  id: string;
  status: 'passed' | 'failed' | 'timed_out' | 'output_limit' | 'error';
  exitCode: number | null;
  durationMs: number;
  stdoutDigest: string;
  stderrDigest: string;
  outputBytes: number;
  diagnostic: string | null;
}

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const sha = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

export function runSafeCommand(cwd: string, spec: SafeCommandSpec): Promise<SafeExecResult> {
  const start = performance.now();
  const stdout = createHash('sha256');
  const stderr = createHash('sha256');
  let bytes = 0;
  let stderrTail = '';
  const env: NodeJS.ProcessEnv = { CI: '1' };
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TERM',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SystemRoot',
    'WINDIR',
    'PATHEXT',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.program, spec.args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch {
      resolve({
        id: spec.id,
        status: 'error',
        exitCode: null,
        durationMs: Math.round(performance.now() - start),
        stdoutDigest: sha(''),
        stderrDigest: sha(''),
        outputBytes: 0,
        diagnostic: `Could not spawn command "${spec.program}".`,
      });
      return;
    }
    let stopped: SafeExecResult['status'] | undefined;
    let finished = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => stop('timed_out'), spec.timeoutMs);

    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (fallback) clearTimeout(fallback);
      const status = stopped ?? (code === 0 ? 'passed' : code === null ? 'error' : 'failed');
      const cleanedTail = stderrTail
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 320);
      resolve({
        id: spec.id,
        status,
        exitCode: code,
        durationMs: Math.round(performance.now() - start),
        stdoutDigest: stdout.digest('hex'),
        stderrDigest: stderr.digest('hex'),
        outputBytes: bytes,
        diagnostic:
          status === 'passed' ? null : cleanedTail || `${spec.id} exited with ${String(code)}`,
      });
    };

    const stop = (reason: SafeExecResult['status']) => {
      if (finished || stopped) return;
      stopped = reason;
      try {
        if (child.pid !== undefined && process.platform !== 'win32') {
          process.kill(-child.pid, 'SIGKILL');
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        // Already exited.
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      fallback = setTimeout(() => finish(null), 500);
    };

    const consume = (chunk: Buffer, target: ReturnType<typeof createHash>, isErr: boolean) => {
      if (finished || stopped) return;
      bytes += chunk.length;
      target.update(chunk);
      if (isErr && stderrTail.length < 400) {
        stderrTail += chunk.toString('utf8').slice(0, 400 - stderrTail.length);
      }
      if (bytes > MAX_OUTPUT_BYTES) stop('output_limit');
    };

    child.stdout?.on('data', (chunk: Buffer) => consume(chunk, stdout, false));
    child.stderr?.on('data', (chunk: Buffer) => consume(chunk, stderr, true));
    child.on('error', () => {
      if (!stopped) stopped = 'error';
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}
