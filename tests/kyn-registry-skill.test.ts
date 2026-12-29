import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectRegistry } from '../src/infrastructure/registry/workspace.js';

const repoRoot = process.cwd();
const skillDir = join(repoRoot, 'skills', 'kyncode');

describe('Universal kyncode skill and registry integration', () => {
  it('provides valid frontmatter, concise size, auto-discovery and one-level links', () => {
    const skillPath = join(skillDir, 'SKILL.md');
    const raw = readFileSync(skillPath, 'utf8');
    const bytes = Buffer.byteLength(raw, 'utf8');
    const lines = raw.split('\n').length;

    expect(lines).toBeLessThan(500);
    expect(bytes).toBeLessThan(64_000);
    expect(raw).toMatch(/^---\nname: kyncode\ndescription: .+\n---\n/s);
    expect(raw).not.toMatch(/disable-model-invocation:/);
    expect(raw).toContain('[reference.md](reference.md)');
    expect(raw).toContain('[examples.md](examples.md)');

    const ref = readFileSync(join(skillDir, 'reference.md'), 'utf8');
    expect(ref).toContain('kyn arch scan');
    expect(ref).toContain('kyn workflow verify');
  });

  it('keeps every JSON example in examples.md strictly parseable', () => {
    const examples = readFileSync(join(skillDir, 'examples.md'), 'utf8');
    const blocks = [...examples.matchAll(/```json\n([\s\S]*?)\n```/g)];
    expect(blocks.length).toBeGreaterThanOrEqual(8);
    for (const [, jsonText] of blocks) {
      expect(() => JSON.parse(jsonText)).not.toThrow();
    }
  });

  it('registers all three local skills cleanly in .kyncode/registry.json', async () => {
    const registry = await connectRegistry(repoRoot);
    const entries = await registry.list();
    const ids = entries.map((e) => e.id).sort();
    expect(ids).toEqual(['kyncode', 'kyncode-design-review', 'kyncode-governance']);
    for (const entry of entries) {
      expect(entry.kind).toBe('skill');
      expect(entry.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(entry.reviewDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(entry.scope).toBe('discovery-metadata-only');
    }
  });
});
