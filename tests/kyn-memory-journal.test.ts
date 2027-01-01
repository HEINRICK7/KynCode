import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  formatJournalMarkdown,
  parseJournalMarkdown,
  searchJournalEntries,
  type JournalEntry,
} from '../src/domain/memory/journal.js';
import {
  MemoryJournalService,
  type MemoryJournalStorePort,
} from '../src/application/memory/journal-service.js';

function createMemoryStore(): MemoryJournalStorePort & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    dir: '.kyncode/memory',
    files,
    async readCategory(fileName) {
      return files.get(fileName) ?? '';
    },
    async appendEntry(fileName, headerTitle, markdown) {
      const existing = files.get(fileName) ?? '';
      files.set(fileName, existing ? existing + markdown : `${headerTitle}\n\n${markdown}`);
    },
  };
}

describe('Local Markdown memory journal', () => {
  it('round-trips formatted Markdown entries with metadata comments and tolerates corrupt blocks', () => {
    const entry: JournalEntry = {
      schemaVersion: 1,
      id: randomUUID(),
      createdAt: '2027-01-01T10:00:00.000Z',
      category: 'decision',
      hook: 'onSessionCompact',
      title: 'Separar API gerada do modelo do frontend',
      summary: 'DTOs de transporte ficam em api/generated e nunca vazam para domain/model.',
      rationale: 'Permite trocar HTTP por WebSocket sem reescrever regras da UI.',
      boundedContext: 'billing',
      tags: ['openapi', 'frontend'],
      evidence: ['docs/domain/billing.md'],
      fingerprint: null,
    };
    const md = `<!-- kyn-memory-entry {not-json} -->\n\n` + formatJournalMarkdown(entry);
    const parsed = parseJournalMarkdown(md);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toEqual(entry);
  });

  it('saves entries via remember and passive lifecycle hooks, deduplicating recurring gate failures', async () => {
    const store = createMemoryStore();
    let tick = 0;
    const svc = new MemoryJournalService(
      store,
      () => randomUUID(),
      () => `2027-01-01T10:00:0${tick++}.000Z`
    );

    const d = await svc.save({
      category: 'decision',
      title: 'Usar Money value object',
      summary: 'Valores monetários em centavos inteiros no domínio.',
      rationale: 'Evita erro de ponto flutuante.',
      boundedContext: 'billing',
      tags: ['ddd', 'money'],
    });
    expect(d.deduplicated).toBe(false);

    const compact = await svc.hook('onSessionCompact', {
      title: 'Estado salvo antes da compactação',
      summary: 'Domínio de billing validado; falta adapter HTTP.',
      boundedContext: 'billing',
    });
    expect(compact.entry.category).toBe('decision');
    expect(compact.entry.hook).toBe('onSessionCompact');

    const ckpt = await svc.hook('onCheckpoint', {
      title: 'Checkpoint domain_core',
      summary: 'Agregados e testes de domínio passaram no Tier 2.',
    });
    expect(ckpt.entry.category).toBe('convention');

    const f1 = await svc.hook('onGateFailure', {
      title: 'Tier 1 gate failed: arch-guard',
      summary: 'src/domain/order.ts imports src/infrastructure/db.ts',
      boundedContext: 'orders',
    });
    const f2 = await svc.hook('onGateFailure', {
      title: 'Tier 1 gate failed: arch-guard',
      summary: 'src/domain/order.ts imports src/infrastructure/db.ts',
      boundedContext: 'orders',
    });
    expect(f1.deduplicated).toBe(false);
    expect(f2.deduplicated).toBe(true);
    expect(f2.entry.id).toBe(f1.entry.id);

    const summary = await svc.summary();
    expect(summary.decisions).toBe(2);
    expect(summary.conventions).toBe(1);
    expect(summary.gateFailures).toBe(1);
    expect(summary.total).toBe(4);
  });

  it('recalls entries deterministically with BM25 and budget cap, with authority=none', async () => {
    const store = createMemoryStore();
    const svc = new MemoryJournalService(
      store,
      () => randomUUID(),
      () => '2027-01-01T10:00:00.000Z'
    );
    await svc.save({
      category: 'decision',
      title: 'Deduplicação de eventos Pix',
      summary: 'Usar chave de idempotência bankTxId no agregado Payment.',
      boundedContext: 'payments',
      tags: ['pix', 'idempotency'],
    });
    await svc.save({
      category: 'convention',
      title: 'Nomenclatura de rotas REST',
      summary: 'Rotas sempre no plural e versionadas sob /api/v1.',
    });

    const hit = await svc.recall('idempotência Pix');
    expect(hit.authority).toBe('none');
    expect(hit.results.length).toBeGreaterThanOrEqual(1);
    expect(hit.results[0].entry.title).toContain('Pix');

    const budgeted = searchJournalEntries(await svc.listAll(), '', { maxChars: 250 });
    expect(budgeted.results.length).toBe(1);
    expect(budgeted.omittedBudget).toBe(1);
  });

  it('rejects credentials in journal titles and summaries', async () => {
    const store = createMemoryStore();
    const svc = new MemoryJournalService(
      store,
      () => randomUUID(),
      () => '2027-01-01T10:00:00.000Z'
    );
    await expect(
      svc.save({
        category: 'decision',
        title: 'Configuração de token',
        summary: 'Usar chave ghp_123456789012345678901234567890123456 no ambiente',
      })
    ).rejects.toThrow();
  });
});
