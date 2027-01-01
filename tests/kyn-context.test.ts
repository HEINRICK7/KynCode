import { describe, expect, it } from 'vitest';
import {
  prepareContext,
  buildIndex,
  parseManifest,
  estimateTokens,
} from '../src/domain/context/retrieval.js';
import type { ContextDocument } from '../src/domain/context/retrieval.js';

const doc = (path: string, content: string): ContextDocument => ({
  path,
  content,
  sha256: 'a'.repeat(64),
});
const policy = doc('.kyncode/governance.md', 'Always test business rules.');
const documents = [
  doc('docs/pix.md', '# Cobrança\nPix deduplicação de pagamentos.\n'),
  doc('docs/ui.md', '# Layout\nReact menu e cores.\n'),
];
describe('selective context', () => {
  it('retrieves relevant passages with exact source lines and digest', () => {
    const result = prepareContext({
      task: 'deduplicacao Pix',
      agent: 'orca',
      maxTokens: 1000,
      policies: [policy],
      documents,
    });
    expect(result.selected.map((x) => x.path)).toEqual(['docs/pix.md']);
    expect(result.selected[0]).toMatchObject({ startLine: 1, endLine: 2, sha256: 'a'.repeat(64) });
    expect(result.selected[0].matchedTerms).toContain('deduplicacao');
    expect(result.prompt).toContain(policy.content);
    expect(result.prompt).not.toContain('React menu');
    expect(result.budget.estimatedTokens).toBe(estimateTokens(result.prompt));
    expect(result.budget.estimatedTokens).toBeLessThanOrEqual(1000);
  });
  it('requires both full policies and attachments; never silently truncates', () => {
    const input = {
      task: 'pix',
      agent: 'codex',
      maxTokens: 2000,
      policies: [policy, doc('global-policy', 'Global rules')],
      documents,
      attachments: [
        { kind: 'checkpoint', id: 'checkpoint-id', content: { objective: 'preserve me' } },
      ],
    } as const;
    const result = prepareContext(input);
    expect(result.prompt).toContain('Global rules');
    expect(result.prompt).toContain('preserve me');
    expect(() => prepareContext({ ...input, maxTokens: 5 })).toThrow(/mandatory/i);
  });
  it('excludes unrelated and oversize candidates and keeps deterministic ordering', () => {
    const input = {
      task: 'pix',
      agent: 'claude',
      maxTokens: 1000,
      policies: [policy],
      documents: [
        doc('docs/z.md', 'pix'),
        doc('docs/a.md', 'pix'),
        doc('docs/unrelated.md', 'layout'),
      ],
    };
    const result = prepareContext(input);
    expect(result.selected.map((x) => x.path)).toEqual(['docs/a.md', 'docs/z.md']);
    expect(result).toEqual(prepareContext({ ...input, documents: [...input.documents].reverse() }));
    const mandatoryOnly = prepareContext({ ...input, documents: [] });
    const tight = prepareContext({ ...input, maxTokens: mandatoryOnly.budget.estimatedTokens });
    expect(tight.selected).toHaveLength(0);
    expect(tight.omitted.budget).toBe(2);
    expect(tight.omitted.irrelevant).toBe(1);
  });
  it('chunks long documents with valid source line ranges', () => {
    const index = buildIndex([doc('docs/long.md', 'a\n' + 'p'.repeat(5000) + '\nfinal pix\n')]);
    expect(index.length).toBeGreaterThan(2);
    expect(index.every((x) => x.content.length <= 1800)).toBe(true);
    expect(index.at(-1)).toMatchObject({ endLine: 3 });
  });
  it('rejects unsafe manifests, secret markers, invalid agents and budgets', () => {
    for (const path of [
      '../README.md',
      '/tmp/README.md',
      '.env.md',
      'docs/credentials.md',
      'foo/.git/readme.md',
      'docs/key.pem',
      'docs//a.md',
      'docs\\a.md',
    ]) {
      expect(() => parseManifest({ schemaVersion: 1, documents: [path] })).toThrow();
    }
    expect(() =>
      parseManifest({ schemaVersion: 1, documents: ['docs/a.md', 'docs/a.md'] })
    ).toThrow();
    expect(
      prepareContext({ task: 'pix', agent: 'kiro', maxTokens: 1000, policies: [policy], documents })
        .agent
    ).toBe('kiro');
    expect(
      prepareContext({
        task: 'pix',
        agent: 'antigravity',
        maxTokens: 1000,
        policies: [policy],
        documents,
      }).agent
    ).toBe('antigravity');
    expect(() =>
      prepareContext({
        task: 'pix',
        agent: 'other',
        maxTokens: 1000,
        policies: [policy],
        documents,
      })
    ).toThrow(/agent/i);
    expect(() =>
      prepareContext({ task: 'pix', agent: 'orca', maxTokens: NaN, policies: [policy], documents })
    ).toThrow(/budget/i);
    const secretDoc = doc('docs/private.md', 'api_key=abcdefghijklmnop');
    expect(() => buildIndex([secretDoc])).toThrow(/credential/i);
  });
});
