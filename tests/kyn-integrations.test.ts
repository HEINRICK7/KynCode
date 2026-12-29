import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IntegrationService } from '../src/application/integrations/service.js';
import { prepareContext } from '../src/domain/context/retrieval.js';
import { hasCurrentKiroSteering, syncKiroSteering } from '../src/domain/governance/policy.js';
import { validateHarnessEvent } from '../src/domain/harness/model.js';
import {
  adaptSkillMarkdown,
  parseIntegrationScope,
  parseOfficialAgents,
  planSkillSync,
  type DesiredSkillFile,
  type ExistingSkillDirState,
} from '../src/domain/integrations/model.js';
import { assertHumanReviewer } from '../src/domain/knowledge/model.js';
import { assertLearningHumanReviewer } from '../src/domain/learning/records.js';
import { validateRegistryManifest } from '../src/domain/registry/model.js';
import { NodeProjectFiles } from '../src/infrastructure/governance/node-project-files.js';
import { NodeHostProbe } from '../src/infrastructure/integrations/host-probe.js';
import { NodeSkillTargetStore } from '../src/infrastructure/integrations/node-store.js';
import { PackageSkillSource } from '../src/infrastructure/integrations/skill-source.js';

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function withEnv(
  run: (ctx: {
    project: string;
    home: string;
    outside: string;
    service: IntegrationService;
  }) => Promise<void>
) {
  const base = await mkdtemp(join(tmpdir(), 'kyn-integrations-'));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const outside = join(base, 'outside');
  await mkdir(project, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(outside, { recursive: true });
  try {
    const source = await PackageSkillSource.fromPackage();
    const service = new IntegrationService(
      new NodeProjectFiles(project),
      source,
      new NodeSkillTargetStore(project, home),
      new NodeHostProbe(home),
      sha256
    );
    await run({ project, home, outside, service });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

describe('Official agent integrations domain', () => {
  it('parses agents and scopes strictly', () => {
    expect(parseOfficialAgents(undefined)).toEqual(['codex', 'claude', 'kiro', 'antigravity']);
    expect(parseOfficialAgents('all')).toEqual(['codex', 'claude', 'kiro', 'antigravity']);
    expect(parseOfficialAgents('kiro, codex, kiro')).toEqual(['kiro', 'codex']);
    expect(() => parseOfficialAgents('unknown')).toThrow(/Unknown official agent/);
    expect(() => parseOfficialAgents(',')).toThrow(/Unknown official agent/);
    expect(parseIntegrationScope(undefined)).toBe('project');
    expect(parseIntegrationScope('user')).toBe('user');
    expect(parseIntegrationScope('all')).toBe('all');
    expect(() => parseIntegrationScope('global')).toThrow(/Unknown integration scope/);
  });

  it('syncs Kiro steering non-destructively with inclusion: always on creation', () => {
    const fresh = syncKiroSteering('');
    expect(fresh.startsWith('---\ninclusion: always\n---\n\n')).toBe(true);
    expect(hasCurrentKiroSteering(fresh)).toBe(true);
    expect(syncKiroSteering(fresh)).toBe(fresh);

    const custom = '---\ninclusion: manual\n---\n\n# Team rules\nKeep strict types.\n';
    const merged = syncKiroSteering(custom);
    expect(merged.startsWith(custom)).toBe(true);
    expect(hasCurrentKiroSteering(merged)).toBe(true);
    expect(() => syncKiroSteering('<!-- kyncode:begin -->\nbroken')).toThrow(/managed block/i);
  });

  it('adapts central SKILL.md per target without stripping frontmatter', () => {
    const src = '---\nname: kyncode\ndescription: Test skill\n---\n\n# Body\n';
    for (const target of ['codex', 'claude', 'kiro', 'antigravity', 'shared'] as const) {
      const adapted = adaptSkillMarkdown('kyncode', target, src);
      expect(adapted.startsWith('---\nname: kyncode\n')).toBe(true);
      expect(adapted).toContain(`<!-- kyncode:adapter skill=kyncode target=${target} -->`);
      expect(adapted).toContain('kyn arch scan');
    }
    expect(adaptSkillMarkdown('kyncode', 'kiro', src)).toContain('--agent kiro');
    expect(adaptSkillMarkdown('kyncode', 'antigravity', src)).toContain('--agent antigravity');
  });

  it('plans all six sync statuses accurately', () => {
    const desired: DesiredSkillFile[] = [
      { relativePath: 'SKILL.md', content: 'v2', sha256: sha256('v2') },
    ];
    const expected = {
      skillId: 'kyncode' as const,
      target: 'codex' as const,
      kyncodeVersion: '0.12.0',
    };
    const baseState: ExistingSkillDirState = {
      kind: 'directory',
      hasSymlink: false,
      manifest: {
        schemaVersion: 1,
        managedBy: 'kyncode',
        skillId: 'kyncode',
        target: 'codex',
        kyncodeVersion: '0.11.0',
        files: { 'SKILL.md': sha256('v1') },
      },
      invalidManifest: false,
      files: { 'SKILL.md': sha256('v1') },
    };

    expect(
      planSkillSync(
        desired,
        expected,
        { ...baseState, kind: 'missing', manifest: null, files: {} },
        false
      )
    ).toBe('create');
    expect(
      planSkillSync(desired, expected, { ...baseState, kind: 'symlink', hasSymlink: true }, false)
    ).toBe('symlink_refused');
    expect(planSkillSync(desired, expected, baseState, false)).toBe('update');
    expect(
      planSkillSync(
        desired,
        expected,
        {
          ...baseState,
          manifest: {
            ...baseState.manifest!,
            kyncodeVersion: '0.12.0',
            files: { 'SKILL.md': sha256('v2') },
          },
          files: { 'SKILL.md': sha256('v2') },
        },
        false
      )
    ).toBe('up_to_date');
    expect(
      planSkillSync(
        desired,
        expected,
        { ...baseState, files: { 'SKILL.md': sha256('edited-by-user') } },
        false
      )
    ).toBe('modified_locally');
    expect(
      planSkillSync(
        desired,
        expected,
        { ...baseState, manifest: null, files: { 'SKILL.md': sha256('old') } },
        false
      )
    ).toBe('unmanaged_conflict');
    expect(
      planSkillSync(
        desired,
        expected,
        { ...baseState, manifest: null, files: { 'SKILL.md': sha256('old') } },
        true
      )
    ).toBe('update');
  });

  it('adds kiro and antigravity profiles and guards without breaking compatibility', () => {
    const policy = {
      path: '.kyncode/governance.md',
      content: 'Follow architecture.',
      sha256: 'a'.repeat(64),
    };
    for (const agent of ['kiro', 'antigravity'] as const) {
      const packet = prepareContext({
        task: 'update architecture workflow',
        agent,
        maxTokens: 1000,
        policies: [policy],
        documents: [],
      });
      expect(packet.agent).toBe(agent);
      const event = validateHarnessEvent({
        schemaVersion: 1,
        id: '11111111-1111-4111-8111-111111111111',
        runId: '11111111-1111-4111-8111-111111111111',
        seq: 1,
        at: '2026-12-29T10:00:00.000Z',
        projectId: 'a'.repeat(64),
        worktreeId: 'b'.repeat(64),
        type: 'started',
        data: {
          specId: '22222222-2222-4222-8222-222222222222',
          workflow: 'integrations',
          agent,
          session: 'session-1',
          maxAttempts: 2,
          timeoutMinutes: 30,
          snapshot: 'c'.repeat(64),
          checkpointId: null,
        },
      });
      expect(event.type === 'started' && event.data.agent).toBe(agent);
    }
    expect(() => assertHumanReviewer('kiro')).toThrow(/self-approval/i);
    expect(() => assertHumanReviewer('agent:kiro')).toThrow(/self-approval/i);
    expect(() => assertLearningHumanReviewer('kiro')).toThrow(/self-approval/i);
    expect(() => assertLearningHumanReviewer('antigravity')).toThrow(/self-approval/i);

    const manifest = validateRegistryManifest({
      schemaVersion: 1,
      entries: [
        {
          id: 'kiro-sample',
          kind: 'skill',
          description: 'Kiro skill metadata',
          enabled: true,
          capabilities: ['discover'],
          source: { kind: 'local', path: '.kiro/skills/kyncode/SKILL.md' },
        },
        {
          id: 'agy-sample',
          kind: 'skill',
          description: 'Antigravity skill metadata',
          enabled: true,
          capabilities: ['discover'],
          source: { kind: 'local', path: '.gemini/config/skills/kyncode/SKILL.md' },
        },
        {
          id: 'agent-sample',
          kind: 'skill',
          description: 'Agent skill metadata',
          enabled: true,
          capabilities: ['discover'],
          source: { kind: 'local', path: '.agent/skills/kyncode/SKILL.md' },
        },
      ],
    });
    expect(manifest).toHaveLength(3);
  });
});

describe('IntegrationService setup & doctor end-to-end', () => {
  it('bootstraps all 4 official agents idempotently and preserves custom files and hooks', async () => {
    await withEnv(async ({ project, home, service }) => {
      const customAgents = '# Custom AGENTS\nKeep me.\n';
      const customClaude = '# Custom CLAUDE\nKeep me.\n';
      const customGemini = '# Custom GEMINI\nKeep me.\n';
      const customKiro = '---\ninclusion: manual\n---\n\n# Custom Kiro\nKeep me.\n';
      const customHook = '{"managedBy":"orca","preserve":true}\n';

      await writeFile(join(project, 'AGENTS.md'), customAgents);
      await writeFile(join(project, 'CLAUDE.md'), customClaude);
      await writeFile(join(project, 'GEMINI.md'), customGemini);
      await mkdir(join(project, '.kiro', 'steering'), { recursive: true });
      await writeFile(join(project, '.kiro', 'steering', 'kyncode.md'), customKiro);
      await mkdir(join(project, '.claude', 'skills', 'custom-check'), { recursive: true });
      await writeFile(join(project, '.claude', 'skills', 'custom-check', 'SKILL.md'), 'custom\n');

      for (const rel of [
        '.codex/hooks.json',
        '.claude/settings.json',
        '.kiro/hooks/orca-agent-status.json',
        '.gemini/config/hooks.json',
      ]) {
        const full = join(home, rel);
        await mkdir(join(full, '..'), { recursive: true });
        await writeFile(full, customHook);
      }

      const first = await service.setup({
        agents: ['codex', 'claude', 'kiro', 'antigravity'],
        scope: 'all',
        installSkills: true,
        adoptSkills: false,
      });
      expect(first.warnings).toEqual([]);
      expect(first.skills.length).toBeGreaterThanOrEqual(36);

      expect((await readFile(join(project, 'AGENTS.md'), 'utf8')).startsWith(customAgents)).toBe(
        true
      );
      expect((await readFile(join(project, 'CLAUDE.md'), 'utf8')).startsWith(customClaude)).toBe(
        true
      );
      expect((await readFile(join(project, 'GEMINI.md'), 'utf8')).startsWith(customGemini)).toBe(
        true
      );
      expect(
        (await readFile(join(project, '.kiro', 'steering', 'kyncode.md'), 'utf8')).startsWith(
          customKiro
        )
      ).toBe(true);
      expect(
        await readFile(join(project, '.claude', 'skills', 'custom-check', 'SKILL.md'), 'utf8')
      ).toBe('custom\n');

      for (const rel of [
        '.codex/hooks.json',
        '.claude/settings.json',
        '.kiro/hooks/orca-agent-status.json',
        '.gemini/config/hooks.json',
      ]) {
        expect(await readFile(join(home, rel), 'utf8')).toBe(customHook);
      }

      const second = await service.setup({
        agents: ['codex', 'claude', 'kiro', 'antigravity'],
        scope: 'all',
        installSkills: true,
        adoptSkills: false,
      });
      expect(second.changed).toEqual([]);
      expect(second.skills.every((item) => item.status === 'up_to_date' && !item.written)).toBe(
        true
      );

      const doctor = await service.doctor({
        agents: ['codex', 'claude', 'kiro', 'antigravity'],
        scope: 'all',
        checkCli: false,
      });
      expect(doctor.ready).toBe(true);
      expect(
        await readFile(join(project, '.agents', 'skills', 'kyncode', 'SKILL.md'), 'utf8')
      ).toContain('target=shared');
      expect(
        await readFile(join(home, '.gemini', 'config', 'skills', 'kyncode', 'SKILL.md'), 'utf8')
      ).toContain('target=antigravity');
      for (const agent of ['codex', 'claude', 'kiro', 'antigravity'] as const) {
        expect(doctor.integrations[agent].hooks.status).toBe('present_preserved');
        expect(doctor.integrations[agent].hooks.modifiedByKyncode).toBe(false);
      }

      // Deduplicated warnings when ~/.agents/skills/kyncode conflicts across codex + antigravity.
      await rm(join(home, '.agents', 'skills', 'kyncode', '.kyncode-skill.json'));
      const dupDoctor = await service.doctor({
        agents: ['codex', 'antigravity'],
        scope: 'user',
        checkCli: false,
      });
      expect(dupDoctor.ready).toBe(false);
      expect(dupDoctor.warnings.filter((w) => w.includes('~/.agents/skills/kyncode'))).toHaveLength(
        1
      );
    });
  });

  it('protects unmanaged conflicts and locally modified skills, adopting only with adoptSkills', async () => {
    await withEnv(async ({ project, service }) => {
      const unmanagedDir = join(project, '.codex', 'skills', 'kyncode');
      await mkdir(unmanagedDir, { recursive: true });
      await writeFile(join(unmanagedDir, 'SKILL.md'), '# Unmanaged user copy\n');
      await writeFile(join(unmanagedDir, 'notes.md'), 'keep extra file\n');

      const res1 = await service.setup({
        agents: ['codex'],
        scope: 'project',
        installSkills: true,
        adoptSkills: false,
      });
      expect(res1.skills.find((s) => s.skillId === 'kyncode')?.status).toBe('unmanaged_conflict');
      expect(await readFile(join(unmanagedDir, 'SKILL.md'), 'utf8')).toBe(
        '# Unmanaged user copy\n'
      );
      expect(res1.warnings.length).toBeGreaterThan(0);

      const doc1 = await service.doctor({ agents: ['codex'], scope: 'project', checkCli: false });
      expect(doc1.ready).toBe(false);

      const res2 = await service.setup({
        agents: ['codex'],
        scope: 'project',
        installSkills: true,
        adoptSkills: true,
      });
      expect(res2.skills.find((s) => s.skillId === 'kyncode')?.status).toBe('update');
      expect(await readFile(join(unmanagedDir, 'notes.md'), 'utf8')).toBe('keep extra file\n');

      await writeFile(join(unmanagedDir, 'SKILL.md'), '# Locally customized\n');
      const res3 = await service.setup({
        agents: ['codex'],
        scope: 'project',
        installSkills: true,
        adoptSkills: true,
      });
      expect(res3.skills.find((s) => s.skillId === 'kyncode')?.status).toBe('modified_locally');
      expect(await readFile(join(unmanagedDir, 'SKILL.md'), 'utf8')).toBe('# Locally customized\n');
    });
  });

  it('refuses symlinked skill directories before writing anything', async () => {
    await withEnv(async ({ project, outside, service }) => {
      await mkdir(join(project, '.codex', 'skills'), { recursive: true });
      await symlink(outside, join(project, '.codex', 'skills', 'kyncode'), 'dir');
      await expect(
        service.setup({
          agents: ['codex'],
          scope: 'project',
          installSkills: true,
          adoptSkills: false,
        })
      ).rejects.toThrow(/symlink/i);
      await expect(
        readFile(join(project, '.kyncode', 'governance.md'), 'utf8')
      ).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });
  });
});
