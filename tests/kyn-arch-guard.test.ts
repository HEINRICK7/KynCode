import { describe, expect, it } from 'vitest';
import {
  detectImportCycles,
  evaluateArchitectureGuard,
  globMatches,
} from '../src/domain/arch-guard/model.js';

describe('Active architecture guard', () => {
  it('matches glob patterns accurately including nested and external targets', () => {
    expect(globMatches('src/domain/**', 'src/domain/order.ts')).toBe(true);
    expect(globMatches('src/domain/**', 'src/domain/billing/invoice.ts')).toBe(true);
    expect(globMatches('src/domain/**', 'src/infrastructure/db.ts')).toBe(false);
    expect(globMatches('external:*', 'external:node:fs')).toBe(true);
    expect(globMatches('external:react', 'external:react/jsx-runtime')).toBe(true);
    expect(globMatches('external:react', 'external:lodash')).toBe(false);
  });

  it('enforces hexagonal preset purity for domain, application and external leaks', () => {
    const report = evaluateArchitectureGuard({
      files: ['src/domain/order.ts', 'src/application/place-order.ts', 'src/infrastructure/db.ts'],
      imports: [
        {
          fromFile: 'src/domain/order.ts',
          toTarget: '../infrastructure/db.js',
          resolvedFile: 'src/infrastructure/db.ts',
          isExternal: false,
          line: 1,
          language: 'typescript',
        },
        {
          fromFile: 'src/domain/order.ts',
          toTarget: 'node:fs',
          resolvedFile: null,
          isExternal: true,
          line: 2,
          language: 'typescript',
        },
        {
          fromFile: 'src/application/place-order.ts',
          toTarget: '../infrastructure/db.js',
          resolvedFile: 'src/infrastructure/db.ts',
          isExternal: false,
          line: 1,
          language: 'typescript',
        },
      ],
      preset: 'hexagonal',
      sourceRoot: 'src',
      rules: [],
      forbidCycles: true,
    });
    expect(report.ok).toBe(false);
    expect(report.summary.boundaryViolations).toBe(2);
    expect(report.summary.frameworkLeaks).toBe(1);
    expect(report.violations.some((v) => v.rule === 'hexagonal-domain-purity')).toBe(true);
    expect(report.violations.some((v) => v.rule === 'hexagonal-application-inward')).toBe(true);
  });

  it('enforces modular-monolith cross-context boundaries while allowing public-api.ts', () => {
    const report = evaluateArchitectureGuard({
      files: [
        'src/contexts/billing/service.ts',
        'src/contexts/users/public-api.ts',
        'src/contexts/users/internal-repo.ts',
      ],
      imports: [
        {
          fromFile: 'src/contexts/billing/service.ts',
          toTarget: '../users/public-api.js',
          resolvedFile: 'src/contexts/users/public-api.ts',
          isExternal: false,
          line: 1,
          language: 'typescript',
        },
        {
          fromFile: 'src/contexts/billing/service.ts',
          toTarget: '../users/internal-repo.js',
          resolvedFile: 'src/contexts/users/internal-repo.ts',
          isExternal: false,
          line: 2,
          language: 'typescript',
        },
      ],
      preset: 'modular-monolith',
      sourceRoot: 'src',
      rules: [],
      forbidCycles: true,
    });
    expect(report.ok).toBe(false);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0].rule).toBe('modular-monolith-cross-context');
    expect(report.violations[0].toTarget).toBe('src/contexts/users/internal-repo.ts');
  });

  it('enforces feature-sliced upward import prohibition and frontend model/transport isolation', () => {
    const fsd = evaluateArchitectureGuard({
      files: ['src/shared/utils.ts', 'src/features/cart/view.ts'],
      imports: [
        {
          fromFile: 'src/shared/utils.ts',
          toTarget: '../features/cart/view.js',
          resolvedFile: 'src/features/cart/view.ts',
          isExternal: false,
          line: 4,
          language: 'typescript',
        },
      ],
      preset: 'feature-sliced',
      sourceRoot: 'src',
      rules: [],
      forbidCycles: false,
    });
    expect(fsd.ok).toBe(false);
    expect(fsd.violations[0].rule).toBe('fsd-shared-no-upward-import');

    const transport = evaluateArchitectureGuard({
      files: ['packages/web/src/domain/model/order.ts', 'packages/web/src/api/generated/client.ts'],
      imports: [
        {
          fromFile: 'packages/web/src/domain/model/order.ts',
          toTarget: '../../api/generated/client.js',
          resolvedFile: 'packages/web/src/api/generated/client.ts',
          isExternal: false,
          line: 1,
          language: 'typescript',
        },
      ],
      preset: 'custom',
      sourceRoot: 'packages',
      rules: [],
      forbidCycles: false,
      frontendGeneratedPaths: ['packages/web/src/api/generated/**'],
      frontendModelPaths: ['packages/web/src/domain/model/**'],
    });
    expect(transport.ok).toBe(false);
    expect(transport.summary.generatedTransportLeaks).toBe(1);
    expect(transport.violations[0].rule).toBe('frontend-model-transport-isolation');
  });

  it('detects circular dependencies deterministically and supports custom allowOnly rules', () => {
    const cycles = detectImportCycles([
      { from: 'src/c.ts', to: 'src/a.ts' },
      { from: 'src/a.ts', to: 'src/b.ts' },
      { from: 'src/b.ts', to: 'src/c.ts' },
    ]);
    expect(cycles).toEqual([['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts']]);

    const custom = evaluateArchitectureGuard({
      files: ['src/payments/a.ts', 'src/payments/ports/p.ts', 'src/admin/secret.ts'],
      imports: [
        {
          fromFile: 'src/payments/a.ts',
          toTarget: './ports/p.js',
          resolvedFile: 'src/payments/ports/p.ts',
          isExternal: false,
          line: 1,
          language: 'typescript',
        },
        {
          fromFile: 'src/payments/a.ts',
          toTarget: '../admin/secret.js',
          resolvedFile: 'src/admin/secret.ts',
          isExternal: false,
          line: 2,
          language: 'typescript',
        },
      ],
      preset: 'custom',
      sourceRoot: 'src',
      rules: [
        {
          name: 'payments-allow-only-ports',
          from: 'src/payments/*.ts',
          disallow: [],
          allowOnly: ['src/payments/ports/**'],
        },
      ],
      forbidCycles: true,
    });
    expect(custom.ok).toBe(false);
    expect(custom.violations).toHaveLength(1);
    expect(custom.violations[0].toTarget).toBe('src/admin/secret.ts');
  });
});
