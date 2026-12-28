import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bootstrapGovernance,
  collectContext,
  inspectGovernance,
} from '../src/application/governance/workspace.js';
import { NodeProjectFiles } from '../src/infrastructure/governance/node-project-files.js';

async function withWorkspace(run: (root: string, files: NodeProjectFiles) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'kyn-governance-'));
  try {
    await run(root, new NodeProjectFiles(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('KynCode governance workspace', () => {
  it('bootstraps clean projects without an LLM and is idempotent', async () => {
    await withWorkspace(async (root, files) => {
      expect((await inspectGovernance(files)).ready).toBe(false);
      await bootstrapGovernance(files);
      const first = await readFile(join(root, 'AGENTS.md'), 'utf8');
      const policy = await readFile(join(root, '.kyncode/governance.md'), 'utf8');
      expect(policy).toContain('RED');
      expect(policy).toContain('domain/');
      expect(first).toContain('.kyncode/governance.md');
      expect(await readFile(join(root, 'CLAUDE.md'), 'utf8')).toContain('.kyncode/governance.md');
      await bootstrapGovernance(files);
      expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(first);
      expect((await inspectGovernance(files)).ready).toBe(true);
    });
  });

  it('preserves user instructions and an edited policy', async () => {
    await withWorkspace(async (root, files) => {
      const legacy = '# My instructions\nDo not edit this.\n';
      await writeFile(join(root, 'AGENTS.md'), legacy);
      await bootstrapGovernance(files);
      const bridge = await readFile(join(root, 'AGENTS.md'), 'utf8');
      expect(bridge.startsWith(legacy)).toBe(true);
      await writeFile(join(root, '.kyncode/governance.md'), 'Custom policy\n');
      await bootstrapGovernance(files);
      expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(bridge);
      expect(await readFile(join(root, '.kyncode/governance.md'), 'utf8')).toBe('Custom policy\n');
    });
  });

  it('rejects incomplete managed blocks without touching user instructions', async () => {
    await withWorkspace(async (root, files) => {
      const invalid = '# Instructions\n<!-- kyncode:begin -->\nDo not lose this\n';
      await writeFile(join(root, 'CLAUDE.md'), invalid);
      await expect(bootstrapGovernance(files)).rejects.toThrow(/managed block/i);
      expect(await readFile(join(root, 'CLAUDE.md'), 'utf8')).toBe(invalid);
      await expect(readFile(join(root, 'AGENTS.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('collects only approved context files and reports skipped content under a budget', async () => {
    await withWorkspace(async (root, files) => {
      await bootstrapGovernance(files);
      await mkdir(join(root, 'sophiAgents/context'), { recursive: true });
      await writeFile(join(root, 'sophiAgents/context/architecture.md'), 'architecture');
      await writeFile(join(root, 'sophiAgents/context/coding-patterns.md'), 'x'.repeat(5000));
      await writeFile(join(root, '.env'), 'SECRET=do-not-include');
      const policy = await readFile(join(root, '.kyncode/governance.md'), 'utf8');
      const pack = await collectContext(files, policy.length + 100);
      expect(pack.documents.map((d) => d.path)).toEqual([
        '.kyncode/governance.md',
        'sophiAgents/context/architecture.md',
      ]);
      expect(pack.skipped).toContainEqual({
        path: 'sophiAgents/context/coding-patterns.md',
        reason: 'budget',
      });
      expect(JSON.stringify(pack)).not.toContain('SECRET');
      expect(pack.usedChars).toBeLessThanOrEqual(pack.maxChars);
      await expect(collectContext(files, 1)).rejects.toThrow(/budget/i);
    });
  });

  it('does not follow a redirected governance directory or agent file', async () => {
    await withWorkspace(async (root, files) => {
      const outside = await mkdtemp(join(tmpdir(), 'kyn-outside-'));
      try {
        await symlink(outside, join(root, '.kyncode'), 'dir');
        await expect(bootstrapGovernance(files)).rejects.toThrow(/symlink/i);
        await expect(readFile(join(outside, 'governance.md'))).rejects.toMatchObject({
          code: 'ENOENT',
        });
        await rm(join(root, '.kyncode'));
        await writeFile(join(outside, 'agents.md'), 'outside');
        await symlink(join(outside, 'agents.md'), join(root, 'AGENTS.md'));
        await expect(bootstrapGovernance(files)).rejects.toThrow(/symlink/i);
        expect(await readFile(join(outside, 'agents.md'), 'utf8')).toBe('outside');
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    });
  });
});
