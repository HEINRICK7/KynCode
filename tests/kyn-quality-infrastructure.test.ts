import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitSnapshot } from '../src/infrastructure/quality/git-snapshot.js';
import { runGate } from '../src/infrastructure/quality/gate-runner.js';

async function fixture<T>(f: (root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'kyn-quality-'));
  try {
    execFileSync('git', ['-C', root, 'init', '-b', 'main'], { stdio: 'ignore' });
    return await f(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('quality execution infrastructure', () => {
  it('records actual process exit and digests without exposing output', async () => {
    await fixture(async (root) => {
      const gate = {
        id: 'test',
        kind: 'command' as const,
        program: 'node',
        args: ['-e', 'console.log("private output"); process.exit(7)'],
        timeoutMs: 3000,
      };
      const failed = await runGate(root, gate);
      expect(failed.status).toBe('failed');
      expect(failed.exitCode).toBe(7);
      expect(failed.outputBytes).toBeGreaterThan(0);
      expect(JSON.stringify(failed)).not.toContain('private output');
      expect((await runGate(root, { ...gate, args: ['-e', 'process.exit(0)'] })).status).toBe(
        'passed'
      );
    });
  });
  it('limits runtime and output, does not inherit credential-like environment values', async () => {
    await fixture(async (root) => {
      const gate = {
        id: 'test',
        kind: 'command' as const,
        program: 'node',
        args: ['-e', 'setTimeout(()=>{},10000)'],
        timeoutMs: 200,
      };
      expect((await runGate(root, gate)).status).toBe('timed_out');
      expect(
        (
          await runGate(root, {
            ...gate,
            args: ['-e', 'process.stdout.write("x".repeat(3*1024*1024))'],
            timeoutMs: 3000,
          })
        ).status
      ).toBe('output_limit');
      const original = process.env.KYN_TEST_TOKEN;
      process.env.KYN_TEST_TOKEN = 'local-only';
      try {
        expect(
          (
            await runGate(root, {
              ...gate,
              args: ['-e', 'process.exit(process.env.KYN_TEST_TOKEN?1:0)'],
              timeoutMs: 3000,
            })
          ).status
        ).toBe('passed');
      } finally {
        if (original === undefined) delete process.env.KYN_TEST_TOKEN;
        else process.env.KYN_TEST_TOKEN = original;
      }
    });
  });
  it('checks real source imports (including type and dynamic imports) and fails if no source exists', async () => {
    await fixture(async (root) => {
      const gate = { id: 'arch', kind: 'architecture' as const, sourceRoot: 'src' };
      expect((await runGate(root, gate)).status).toBe('failed');
      await mkdir(join(root, 'src/domain'), { recursive: true });
      await mkdir(join(root, 'src/application'), { recursive: true });
      await writeFile(join(root, 'src/domain/model.ts'), 'export type Model = { id: string };');
      await writeFile(
        join(root, 'src/application/use.ts'),
        'import type {Model} from "../domain/model.js"; export type Result = Model;'
      );
      expect((await runGate(root, gate)).status).toBe('passed');
      await writeFile(
        join(root, 'src/domain/model.ts'),
        'import type {Result} from "../application/use.js"; const x=import("node:fs"); export type Model=Result;'
      );
      const bad = await runGate(root, gate);
      expect(bad.status).toBe('failed');
      expect(bad.diagnostics).toHaveLength(2);
    });
  });
  it('fingerprints file changes, untracked files and staging; ignores declared build output', async () => {
    await fixture(async (root) => {
      await writeFile(join(root, '.gitignore'), 'dist/\n');
      await writeFile(join(root, 'code.ts'), 'export const a=1;');
      const initial = await gitSnapshot(root);
      await mkdir(join(root, 'dist'));
      await writeFile(join(root, 'dist/bundle.js'), 'generated');
      expect(await gitSnapshot(root)).toBe(initial);
      await writeFile(join(root, 'code.ts'), 'export const a=2;');
      const changed = await gitSnapshot(root);
      expect(changed).not.toBe(initial);
      execFileSync('git', ['-C', root, 'add', 'code.ts']);
      expect(await gitSnapshot(root)).not.toBe(changed);
      await symlink(join(root, 'code.ts'), join(root, 'link.ts'));
      await expect(gitSnapshot(root)).rejects.toThrow(/symlink/i);
    });
  });
});
