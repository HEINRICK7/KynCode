import { describe, expect, it } from 'vitest';
import {
  validatePolicy,
  decide,
  validateAction,
  overlaps,
  budgetState,
  needsDesignReview,
  validateDesignChecklist,
} from '../src/domain/control/model.js';

const policy = validatePolicy({
  reads: ['src/**'],
  writes: ['src/payment/**'],
  deny: ['src/payment/private/**'],
  commands: [{ program: 'npm', args: ['test'] }],
  tools: ['browser.inspect'],
  tokenLimit: 200,
  costLimitMicros: 10000,
  designReview: true,
});

describe('agent contract policy', () => {
  it('automatically requires UI review and rejects incomplete design attestation', () => {
    expect(needsDesignReview({ ...policy, designReview: false }, ['src/ui/Button.tsx'])).toBe(true);
    expect(needsDesignReview({ ...policy, designReview: false }, ['src/domain/payment.ts'])).toBe(
      false
    );
    expect(() =>
      validateDesignChecklist({
        visualConsistency: true,
        responsive: false,
        accessibility: true,
        interactionStates: true,
        contentClarity: true,
        evidenceRef: 'Review notes',
      })
    ).toThrow();
  });
  it('uses explicit allowlists, deny precedence and safe relative paths', () => {
    expect(
      decide(policy, validateAction({ kind: 'write', target: 'src/payment/index.ts', args: [] }))
    ).toBe('allow');
    expect(
      decide(
        policy,
        validateAction({ kind: 'write', target: 'src/payment/private/key.ts', args: [] })
      )
    ).toBe('deny');
    expect(
      decide(policy, validateAction({ kind: 'write', target: 'src/payments/index.ts', args: [] }))
    ).toBe('deny');
    expect(decide(policy, validateAction({ kind: 'read', target: 'src/.env', args: [] }))).toBe(
      'deny'
    );
    const widePolicy = validatePolicy({
      ...policy,
      writes: [
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.kiro/**',
        '.agents/**',
        '.agent/**',
        '.gemini/**',
      ],
    });
    for (const protectedPath of [
      'AGENTS.md',
      'CLAUDE.md',
      'GEMINI.md',
      '.kiro/steering/kyncode.md',
      '.agents/skills/kyncode/SKILL.md',
      '.agent/skills/kyncode/SKILL.md',
      '.gemini/config/hooks.json',
    ]) {
      expect(
        decide(widePolicy, validateAction({ kind: 'write', target: protectedPath, args: [] }))
      ).toBe('deny');
    }
    expect(() => validateAction({ kind: 'read', target: 'src/../secret', args: [] })).toThrow();
    expect(() => validateAction({ kind: 'write', target: '.git/config', args: [] })).toThrow();
  });
  it('requires approval for exact command and tool requests; network always denied', () => {
    expect(decide(policy, validateAction({ kind: 'command', target: 'npm', args: ['test'] }))).toBe(
      'review'
    );
    expect(
      decide(policy, validateAction({ kind: 'command', target: 'npm', args: ['test', '--force'] }))
    ).toBe('deny');
    expect(
      decide(policy, validateAction({ kind: 'tool', target: 'browser.inspect', args: [] }))
    ).toBe('review');
    expect(
      decide(policy, validateAction({ kind: 'network', target: 'https://example.com', args: [] }))
    ).toBe('deny');
  });
  it('rejects ambiguous patterns and extra fields', () => {
    expect(() => validatePolicy({ ...policy, writes: ['src/*'] })).toThrow();
    expect(() => validatePolicy({ ...policy, allowAll: true })).toThrow();
  });
  it('finds potential overlapping writes using segment boundaries', () => {
    expect(overlaps('src/**', 'src/payment/**')).toBe(true);
    expect(overlaps('src/payment/**', 'src/payments/x.ts')).toBe(false);
    expect(overlaps('src/payment/a.ts', 'src/payment/a.ts')).toBe(true);
  });
  it('sums cumulative usage by attempt, detects missing reports and exhaustion', () => {
    expect(
      budgetState(policy, 2, [
        { attempt: 1, tokens: 40, costMicros: 1000 },
        { attempt: 1, tokens: 70, costMicros: 2000 },
      ])
    ).toMatchObject({ tokens: 70, costMicros: 2000, missing: [2], exceeded: false });
    expect(
      budgetState(policy, 2, [
        { attempt: 1, tokens: 100, costMicros: 1000 },
        { attempt: 2, tokens: 101, costMicros: 2000 },
      ])
    ).toMatchObject({ tokens: 201, missing: [], exceeded: true });
  });
});
