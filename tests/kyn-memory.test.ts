import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, mkdir, symlink, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { MemoryService } from '../src/application/memory/service.js';
import { validateDraft } from '../src/domain/memory/checkpoint.js';
import { openMemoryWorkspace } from '../src/infrastructure/memory/workspace.js';
import { bootstrapGovernance } from '../src/application/governance/workspace.js';
import { NodeProjectFiles } from '../src/infrastructure/governance/node-project-files.js';

const draft = {
  workflow: 'pix-monitor',
  agent: 'codex',
  session: 'session-a',
  objective: 'Recuperar notificações perdidas',
  status: 'ready',
  decisions: ['Preservar o contrato de eventos'],
  completed: ['Reproduzir o problema'],
  filesChanged: ['src/domain/event.ts'],
  checks: [{ name: 'test:run', status: 'passed', evidence: '12 testes relatados' }],
  blockers: [],
  nextAction: 'Implementar o teste de deduplicação',
};

async function fixture<T>(run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'kyn-memory-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function git(dir: string, ...args: string[]) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function repo(dir: string) {
  await mkdir(dir);
  git(dir, 'init', '-b', 'main');
  git(
    dir,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'init'
  );
}

function service(workspace: Awaited<ReturnType<typeof openMemoryWorkspace>>) {
  return new MemoryService(
    workspace.repository,
    workspace.scope,
    randomUUID,
    () => '2026-12-28T12:00:00.000Z'
  );
}

describe('checkpoint validation', () => {
  it('accepts explicit structured summaries only', () => {
    expect(validateDraft(draft).nextAction).toBe(draft.nextAction);
    expect(() => validateDraft({ ...draft, transcript: 'raw session' })).toThrow(/unknown/i);
    expect(() => validateDraft({ ...draft, nextAction: ' ' })).toThrow(/nextAction/i);
    expect(() => validateDraft({ ...draft, status: 'done' })).toThrow(/status/i);
    expect(() =>
      validateDraft({ ...draft, checks: [{ name: 'tests', status: 'passed', evidence: '' }] })
    ).toThrow(/evidence/i);
  });
  it('rejects traversal, sensitive filenames and obvious credential patterns', () => {
    for (const path of [
      '../outside',
      '/etc/passwd',
      '.env.local',
      'src/.git/config',
      'keys/id_rsa',
      'secret.pem',
      'a\\b',
    ]) {
      expect(() => validateDraft({ ...draft, filesChanged: [path] })).toThrow(/path/i);
    }
    expect(() =>
      validateDraft({ ...draft, decisions: ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz'] })
    ).toThrow(/credential/i);
    expect(() =>
      validateDraft({ ...draft, decisions: ['API_KEY=sk-example-secret-long-value'] })
    ).toThrow(/credential/i);
  });
  it('requires blockers for a blocked checkpoint and rejects traversal ids', () => {
    expect(() => validateDraft({ ...draft, status: 'blocked' })).toThrow(/blockers/i);
    expect(() => validateDraft({ ...draft, parentId: '../other' })).toThrow(/parentId/i);
    expect(() => validateDraft({ ...draft, workflow: '../other' })).toThrow(/workflow/i);
  });
});

describe('local memory workflow', () => {
  it('saves immutable checkpoints with explicit parent, resumes a unique head', async () => {
    await fixture(async (dir) => {
      const project = join(dir, 'repo');
      await repo(project);
      const w = await openMemoryWorkspace(project);
      const s = service(w);
      const first = await s.save(draft, true);
      expect(first.scope.projectId).toBe(w.scope.projectId);
      await expect(s.save(draft, true)).rejects.toThrow(/parent/i);
      await expect(s.save({ ...draft, parentId: randomUUID() }, true)).rejects.toThrow(/parent/i);
      const second = await s.save(
        { ...draft, agent: 'claude', session: 'session-b', parentId: first.id },
        true
      );
      expect((await s.select(draft.workflow)).id).toBe(second.id);
      expect(await s.show(first.id)).toEqual(first);
      expect((await s.list(draft.workflow)).length).toBe(2);
      await expect(w.repository.append(first)).rejects.toThrow();
      expect(await s.show(first.id)).toEqual(first);
    });
  });
  it('does not silently select divergent concurrent heads', async () => {
    await fixture(async (dir) => {
      const project = join(dir, 'repo');
      await repo(project);
      const s = service(await openMemoryWorkspace(project));
      const first = await s.save(draft, true);
      const [a, b] = await Promise.all([
        s.save({ ...draft, parentId: first.id, session: 'a' }, true),
        s.save({ ...draft, parentId: first.id, session: 'b' }, true),
      ]);
      expect(a.id).not.toBe(b.id);
      await expect(s.select(draft.workflow)).rejects.toThrow(/multiple heads/i);
      expect((await s.select(draft.workflow, a.id)).id).toBe(a.id);
      expect((await s.select(draft.workflow, b.id)).id).toBe(b.id);
      await expect(s.select('other', a.id)).rejects.toThrow(/workflow/i);
    });
  });
  it('shares explicitly saved checkpoints across real worktrees but not other repos', async () => {
    await fixture(async (dir) => {
      const main = join(dir, 'main');
      const other = join(dir, 'other');
      const wt = join(dir, 'worker');
      await repo(main);
      await bootstrapGovernance(new NodeProjectFiles(main));
      git(
        main,
        'add',
        '.kyncode/governance.md',
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.kiro/steering/kyncode.md'
      );
      git(
        main,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '-m',
        'governance'
      );
      git(main, 'worktree', 'add', '-b', 'worker', wt);
      await repo(other);
      const first = await openMemoryWorkspace(main);
      const second = await openMemoryWorkspace(wt);
      const unrelated = await openMemoryWorkspace(other);
      expect(first.scope.projectId).toBe(second.scope.projectId);
      expect(first.scope.worktreeId).not.toBe(second.scope.worktreeId);
      expect(first.scope.projectId).not.toBe(unrelated.scope.projectId);
      const saved = await service(first).save(draft, true);
      const resumed = await service(second).resume(draft.workflow, new NodeProjectFiles(wt), 24000);
      expect(resumed.checkpoint.id).toBe(saved.id);
      expect(resumed.checkpoint.nextAction).toBe(draft.nextAction);
      expect(resumed.destination.worktreeId).toBe(second.scope.worktreeId);
      expect(resumed.warnings.join(' ')).toMatch(/worktree/i);
      expect(resumed.context.documents[0].path).toBe('.kyncode/governance.md');
      expect(resumed.budget.usedChars).toBeLessThanOrEqual(24000);
      await expect(
        service(second).resume(draft.workflow, new NodeProjectFiles(wt), 10)
      ).rejects.toThrow(/budget/i);
      expect(await service(unrelated).list()).toEqual([]);
      expect(git(main, 'status', '--porcelain')).toBe('');
      expect(git(wt, 'status', '--porcelain')).toBe('');
    });
  });
  it('handoff requires ready or blocked but normal checkpoints allow progress', async () => {
    await fixture(async (dir) => {
      const project = join(dir, 'repo');
      await repo(project);
      const s = service(await openMemoryWorkspace(project));
      await expect(s.save({ ...draft, status: 'in_progress' }, true)).rejects.toThrow(/handoff/i);
      expect((await s.save({ ...draft, status: 'in_progress' }, false)).status).toBe('in_progress');
    });
  });
  it('does not follow symlinks, fails closed on malformed stored records', async () => {
    await fixture(async (dir) => {
      const main = join(dir, 'main');
      const outside = join(dir, 'outside');
      await repo(main);
      await mkdir(outside);
      const workspace = await openMemoryWorkspace(main);
      const redirect = join(main, '.git', 'kyncode');
      await symlink(outside, redirect, 'dir');
      await expect(service(workspace).save(draft, true)).rejects.toThrow(/symlink/i);
      expect(await readdir(outside)).toEqual([]);
      await rm(redirect);
      const saved = await service(workspace).save(draft, true);
      const path = join(main, '.git', 'kyncode', 'memory', 'v1', 'checkpoints', saved.id + '.json');
      expect(JSON.parse(await readFile(path, 'utf8')).id).toBe(saved.id);
      await writeFile(path, '{broken');
      await expect(service(workspace).list()).rejects.toThrow(/checkpoint/i);
    });
  });
  it('isolates non-Git directories in private local state outside projects', async () => {
    await fixture(async (dir) => {
      const a = join(dir, 'plain-a');
      const b = join(dir, 'plain-b');
      const state = join(dir, 'state');
      await mkdir(a);
      await mkdir(b);
      const first = await openMemoryWorkspace(a, state);
      const other = await openMemoryWorkspace(b, state);
      expect(first.scope.kind).toBe('directory');
      expect(first.scope.projectId).not.toBe(other.scope.projectId);
      const saved = await service(first).save(draft, true);
      expect(await service(await openMemoryWorkspace(a, state)).show(saved.id)).toEqual(saved);
      expect(await service(other).list()).toEqual([]);
      expect(await readdir(a)).toEqual([]);
    });
  });

  it('rejects a foreign checkpoint and a parent from another workflow', async () => {
    await fixture(async (dir) => {
      const a = join(dir, 'repo-a');
      const b = join(dir, 'repo-b');
      await repo(a);
      await repo(b);
      const first = await openMemoryWorkspace(a);
      const other = await openMemoryWorkspace(b);
      const saved = await service(first).save(draft, true);
      await expect(
        service(first).save({ ...draft, workflow: 'another', parentId: saved.id }, true)
      ).rejects.toThrow(/parent/i);
      await other.repository.append(saved);
      await expect(service(other).list()).rejects.toThrow(/scope/i);
    });
  });

  it('does not use the parent repo by accident from a nested directory', async () => {
    await fixture(async (dir) => {
      const project = join(dir, 'repo');
      await repo(project);
      await mkdir(join(project, 'nested'));
      await expect(openMemoryWorkspace(join(project, 'nested'))).rejects.toThrow(/root/i);
    });
  });

  it('requires explicit setup before producing a resume packet', async () => {
    await fixture(async (dir) => {
      const main = join(dir, 'main');
      await repo(main);
      const s = service(await openMemoryWorkspace(main));
      await s.save(draft, true);
      await expect(s.resume(draft.workflow, new NodeProjectFiles(main), 24000)).rejects.toThrow(
        /governance/i
      );
    });
  });
});
