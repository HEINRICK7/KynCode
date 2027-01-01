import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defaultUnifiedConfig,
  resolveStageRoute,
  validateUnifiedConfig,
} from '../src/domain/autonomous/config.js';
import {
  FALLBACK_CONFIG_PATH,
  PRIMARY_CONFIG_PATH,
  loadUnifiedConfig,
  saveUnifiedConfig,
} from '../src/infrastructure/autonomous/config-loader.js';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'kyn-cfg-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('Unified autonomous config & router', () => {
  it('builds safe defaults with immutable human merge review', () => {
    const cfg = defaultUnifiedConfig('hexagonal', true);
    expect(cfg.schemaVersion).toBe(1);
    expect(cfg.execution.autonomousMode).toBe(true);
    expect(cfg.execution.maxAutoFixRetries).toBe(3);
    expect(cfg.execution.rollbackOnFailure).toBe(true);
    expect(cfg.execution.requireHumanMergeReview).toBe(true);
    expect(cfg.memory.dir).toBe('.kyncode/memory');
    expect(cfg.memory.hooks).toEqual(['onSessionCompact', 'onCheckpoint', 'onGateFailure']);
    expect(resolveStageRoute(cfg, 'domain_core').modelTier).toBe('reasoning');
    expect(resolveStageRoute(cfg, 'client_frontend_e2e').preferredAgent).toBe('antigravity');
  });

  it('rejects disabling requireHumanMergeReview', () => {
    const raw = defaultUnifiedConfig('hexagonal', true) as unknown as Record<string, unknown>;
    (raw.execution as Record<string, unknown>).requireHumanMergeReview = false;
    expect(() => validateUnifiedConfig(raw)).toThrow(/requireHumanMergeReview/);
  });

  it('rejects unsupported shell/command programs and unknown fields', () => {
    const badProgram = defaultUnifiedConfig();
    badProgram.gates.tier1 = [
      { id: 'bad', program: 'bash', args: ['-c', 'echo hi'], timeoutMs: 1000 },
    ];
    expect(() => validateUnifiedConfig(badProgram)).toThrow(/Unsupported program/);

    const withExtra = { ...defaultUnifiedConfig(), unexpected: true };
    expect(() => validateUnifiedConfig(withExtra)).toThrow(/Unknown field/);
  });

  it('rejects unsafe relative paths and credential-like args', () => {
    const badPath = defaultUnifiedConfig();
    badPath.memory.dir = '../escape';
    expect(() => validateUnifiedConfig(badPath)).toThrow(/Unsafe segment/);

    const badEnv = defaultUnifiedConfig();
    badEnv.architecture.domainDocsPath = '.env/domain';
    expect(() => validateUnifiedConfig(badEnv)).toThrow(/Unsafe segment/);

    const badArg = defaultUnifiedConfig();
    badArg.gates.tier1 = [
      {
        id: 'leak',
        program: 'node',
        args: ['token=ghp_123456789012345678901234567890123456'],
        timeoutMs: 1000,
      },
    ];
    expect(() => validateUnifiedConfig(badArg)).toThrow();
  });

  it('validates domainCoverage, contracts, monorepo workspaces and custom routes', () => {
    const cfg = defaultUnifiedConfig('modular-monolith', true);
    cfg.gates.domainCoverage = {
      enabled: true,
      format: 'lcov',
      reportPath: 'coverage/lcov.info',
      domainGlobs: ['src/domain/**'],
      minLinePct: 85,
    };
    cfg.contracts = {
      triggerPaths: ['packages/backend/src/http/**'],
      protectedPaths: ['packages/web/src/api/generated/**'],
      specGenerator: {
        id: 'gen-spec',
        program: 'node',
        args: ['scripts/gen-spec.mjs'],
        timeoutMs: 5000,
      },
      clientGenerator: null,
    };
    cfg.monorepo.workspaces = [
      { id: 'backend', path: 'packages/backend', dependsOn: [], verifyCommands: [] },
      { id: 'web', path: 'packages/web', dependsOn: ['backend'], verifyCommands: [] },
    ];
    cfg.router.domain_core = {
      preferredAgent: 'kiro',
      modelTier: 'reasoning',
      rationale: 'Use Kiro for domain modeling in this repository.',
    };
    const validated = validateUnifiedConfig(cfg);
    expect(validated.gates.domainCoverage?.minLinePct).toBe(85);
    expect(validated.contracts?.specGenerator?.id).toBe('gen-spec');
    expect(resolveStageRoute(validated, 'domain_core').preferredAgent).toBe('kiro');
  });

  it('loads defaults, saves safely, respects --force, supports fallback kyn.config.json, and refuses symlinks', async () => {
    await withTempDir(async (dir) => {
      const initial = await loadUnifiedConfig(dir);
      expect(initial.exists).toBe(false);
      expect(initial.path).toBeNull();

      const fallbackCfg = defaultUnifiedConfig('feature-sliced', false);
      await writeFile(join(dir, FALLBACK_CONFIG_PATH), JSON.stringify(fallbackCfg, null, 2));
      const fromFallback = await loadUnifiedConfig(dir);
      expect(fromFallback.exists).toBe(true);
      expect(fromFallback.path).toBe(FALLBACK_CONFIG_PATH);
      expect(fromFallback.config.architecture.preset).toBe('feature-sliced');

      const saved = await saveUnifiedConfig(dir, defaultUnifiedConfig('hexagonal', true), false);
      expect(saved).toBe(PRIMARY_CONFIG_PATH);
      const fromPrimary = await loadUnifiedConfig(dir);
      expect(fromPrimary.path).toBe(PRIMARY_CONFIG_PATH);
      expect(fromPrimary.config.execution.autonomousMode).toBe(true);

      await expect(
        saveUnifiedConfig(dir, defaultUnifiedConfig('custom', false), false)
      ).rejects.toThrow(/--force/);
      await saveUnifiedConfig(dir, defaultUnifiedConfig('custom', false), true);
      expect((await loadUnifiedConfig(dir)).config.architecture.preset).toBe('custom');

      // Symlink refusal
      const symDir = await mkdtemp(join(tmpdir(), 'kyn-cfg-sym-'));
      try {
        await mkdir(join(symDir, '.kyncode'), { recursive: true });
        await symlink(join(dir, PRIMARY_CONFIG_PATH), join(symDir, PRIMARY_CONFIG_PATH));
        await expect(loadUnifiedConfig(symDir)).rejects.toThrow(/symlink/i);
        await expect(saveUnifiedConfig(symDir, defaultUnifiedConfig(), true)).rejects.toThrow(
          /symlink/i
        );
      } finally {
        await rm(symDir, { recursive: true, force: true });
      }
    });
  });
});
