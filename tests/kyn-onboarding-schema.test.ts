import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProjectManifests } from '../src/infrastructure/autonomous/stack-detector.js';
import {
  buildUnifiedConfigJsonSchema,
  CONFIG_SCHEMA_ID,
} from '../src/domain/autonomous/config-schema.js';
import {
  CONFIG_TEMPLATES,
  buildTemplateConfig,
  detectProjectConfig,
} from '../src/domain/autonomous/detect.js';
import { validateUnifiedConfig } from '../src/domain/autonomous/config.js';
import { IntegrationService } from '../src/application/integrations/service.js';
import { adaptSkillMarkdown } from '../src/domain/integrations/model.js';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('Zero-friction onboarding, JSON Schema & doctor version drift', () => {
  it('generates valid Draft 2020-12 JSON schema with immutable human merge review', () => {
    const schema = buildUnifiedConfigJsonSchema() as {
      $schema: string;
      $id: string;
      properties: { execution: { properties: { requireHumanMergeReview: { const: boolean } } } };
    };
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$id).toBe(CONFIG_SCHEMA_ID);
    expect(schema.properties.execution.properties.requireHumanMergeReview.const).toBe(true);
  });

  it('builds valid configs for all curated templates', () => {
    for (const template of CONFIG_TEMPLATES) {
      const cfg = buildTemplateConfig(template, true);
      expect(cfg.$schema).toBe(CONFIG_SCHEMA_ID);
      expect(validateUnifiedConfig(cfg).execution.requireHumanMergeReview).toBe(true);
    }
  });

  it('autodetects Node/TS monorepo + Stryker + LCOV + OpenAPI and other stacks', () => {
    const nodeRes = detectProjectConfig({
      filesPresent: ['package.json', 'coverage/lcov.info', 'openapi.json'],
      rootPackageJson: {
        scripts: { typecheck: 'tsc', lint: 'eslint .', 'test:run': 'vitest run', build: 'tsc' },
        workspaces: ['packages/*'],
        hasTypeScript: true,
        hasVitest: true,
        hasEslint: true,
        hasPlaywright: true,
        hasStryker: true,
      },
      packages: [
        {
          name: '@acme/backend',
          path: 'packages/backend',
          scripts: { build: 'tsc' },
          dependencies: [],
        },
        {
          name: '@acme/web',
          path: 'packages/web',
          scripts: { build: 'vite build', test: 'vitest' },
          dependencies: ['@acme/backend'],
        },
      ],
      hasPnpmWorkspace: false,
      hasPomXml: false,
      hasGradle: false,
      hasPyproject: false,
      hasGoMod: false,
      hasCargoToml: false,
      openApiSpecPath: 'openapi.json',
      hasDocsDomain: false,
    });
    expect(nodeRes.stacks).toEqual(['node-typescript']);
    expect(nodeRes.config.gates.tier1.map((c) => c.id)).toContain('typecheck');
    expect(nodeRes.config.gates.mutation?.tool).toBe('stryker-json');
    expect(nodeRes.config.gates.domainCoverage?.enabled).toBe(true);
    expect(nodeRes.config.monorepo.workspaces.find((w) => w.id === 'web')?.dependsOn).toEqual([
      'backend',
    ]);
    expect(nodeRes.config.contracts?.openApiSpecPath).toBe('openapi.json');

    const maven = detectProjectConfig({
      filesPresent: ['pom.xml'],
      rootPackageJson: null,
      packages: [],
      hasPnpmWorkspace: false,
      hasPomXml: true,
      hasGradle: false,
      hasPyproject: false,
      hasGoMod: false,
      hasCargoToml: false,
      openApiSpecPath: null,
      hasDocsDomain: true,
    });
    expect(maven.stacks).toEqual(['java-maven']);
    expect(maven.config.architecture.preset).toBe('modular-monolith');
    expect(maven.config.gates.domainCoverage?.format).toBe('jacoco-xml');

    const py = detectProjectConfig({
      filesPresent: ['pyproject.toml'],
      rootPackageJson: null,
      packages: [],
      hasPnpmWorkspace: false,
      hasPomXml: false,
      hasGradle: false,
      hasPyproject: true,
      hasGoMod: false,
      hasCargoToml: false,
      openApiSpecPath: null,
      hasDocsDomain: true,
    });
    expect(py.stacks).toEqual(['python']);

    const go = detectProjectConfig({
      filesPresent: ['go.mod'],
      rootPackageJson: null,
      packages: [],
      hasPnpmWorkspace: false,
      hasPomXml: false,
      hasGradle: false,
      hasPyproject: false,
      hasGoMod: true,
      hasCargoToml: false,
      openApiSpecPath: null,
      hasDocsDomain: true,
    });
    expect(go.stacks).toEqual(['go']);
    expect(go.config.gates.tier1[0].program).toBe('go');
  });

  it('reports versionDrift warning in doctor when installed skill manifest version differs from CLI', async () => {
    const rawSkill = '# KynCode Skill\n';
    const adapted = adaptSkillMarkdown('kyncode', 'codex', rawSkill);
    const service = new IntegrationService(
      {
        async read() {
          return '# policy\n';
        },
        async write() {},
      },
      {
        root: '/skills',
        version: '0.14.0',
        async loadAll() {
          return [{ id: 'kyncode', files: [{ relativePath: 'SKILL.md', content: rawSkill }] }];
        },
      },
      {
        async inspect(scope, dir) {
          if (scope === 'project' && dir === '.codex/skills') {
            return {
              kind: 'directory',
              hasSymlink: false,
              invalidManifest: false,
              manifest: {
                schemaVersion: 1,
                managedBy: 'kyncode',
                skillId: 'kyncode',
                target: 'codex',
                kyncodeVersion: '0.13.0',
                files: { 'SKILL.md': sha(adapted) },
              },
              files: { 'SKILL.md': sha(adapted) },
            };
          }
          return {
            kind: 'missing',
            hasSymlink: false,
            invalidManifest: false,
            manifest: null,
            files: {} as Record<string, string>,
          };
        },
        async write() {},
        describePath: (s, d) => (s === 'user' ? `~/${d}` : d),
      },
      {
        async probeCli() {
          return { installed: true, command: 'codex', version: '1.0.0' };
        },
        async probeHooks() {
          return { path: '~/.codex/hooks.json', status: 'absent', modifiedByKyncode: false };
        },
      },
      sha
    );
    const res = await service.doctor({ agents: ['codex'], scope: 'project', checkCli: false });
    expect(res.ready).toBe(false);
    expect(res.integrations.codex.projectSkills.skills[0].versionDrift).toBe(true);
    expect(res.integrations.codex.projectSkills.skills[0].installedVersion).toBe('0.13.0');
    expect(res.warnings.some((w) => w.includes('version drift'))).toBe(true);
  });

  it('rejects escaping ../ and symlinked workspace directories in inspectProjectManifests', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kyn-detect-sym-'));
    const outside = mkdtempSync(join(tmpdir(), 'kyn-detect-out-'));
    try {
      mkdirSync(join(dir, 'packages'), { recursive: true });
      writeFileSync(join(outside, 'package.json'), JSON.stringify({ name: 'escaped' }));
      symlinkSync(outside, join(dir, 'packages', 'linked'));
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'root', workspaces: ['../escape/*', 'packages/*'] })
      );
      const facts = await inspectProjectManifests(dir);
      expect(facts.packages).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
