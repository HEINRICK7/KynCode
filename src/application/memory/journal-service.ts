import {
  JOURNAL_CATEGORIES,
  categoryFileName,
  fingerprintFailure,
  formatJournalMarkdown,
  parseJournalMarkdown,
  searchJournalEntries,
  validateJournalDraft,
  type JournalCategory,
  type JournalEntry,
  type JournalHook,
} from '../../domain/memory/journal.js';

export interface MemoryJournalStorePort {
  readonly dir: string;
  readCategory(fileName: string): Promise<string>;
  appendEntry(fileName: string, headerTitle: string, markdown: string): Promise<void>;
}

const CATEGORY_TITLES: Record<JournalCategory, string> = {
  decision: '# KynCode Memory — Decisões Arquiteturais e Autônomas',
  convention: '# KynCode Memory — Convenções e Checkpoints',
  'gate-failure': '# KynCode Memory — Falhas de Quality Gates',
};

export class MemoryJournalService {
  constructor(
    private readonly store: MemoryJournalStorePort,
    private readonly newId: () => string,
    private readonly now: () => string
  ) {}

  async listAll(): Promise<JournalEntry[]> {
    const all: JournalEntry[] = [];
    for (const category of JOURNAL_CATEGORIES) {
      const content = await this.store.readCategory(categoryFileName(category));
      if (content) all.push(...parseJournalMarkdown(content));
    }
    return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async save(rawDraft: unknown): Promise<{ deduplicated: boolean; entry: JournalEntry }> {
    const draft = validateJournalDraft(rawDraft);
    const fingerprint =
      draft.fingerprint ??
      (draft.category === 'gate-failure'
        ? fingerprintFailure(draft.title, draft.boundedContext ?? null, draft.summary)
        : null);
    if (fingerprint) {
      const existing = parseJournalMarkdown(
        await this.store.readCategory(categoryFileName(draft.category))
      ).find((entry) => entry.fingerprint === fingerprint);
      if (existing) {
        return { deduplicated: true, entry: existing };
      }
    }
    const entry: JournalEntry = {
      schemaVersion: 1,
      id: this.newId(),
      createdAt: this.now(),
      category: draft.category,
      hook: draft.hook ?? 'manual',
      title: draft.title,
      summary: draft.summary,
      rationale: draft.rationale ?? null,
      boundedContext: draft.boundedContext ?? null,
      tags: draft.tags ?? [],
      evidence: draft.evidence ?? [],
      fingerprint,
    };
    await this.store.appendEntry(
      categoryFileName(entry.category),
      CATEGORY_TITLES[entry.category],
      formatJournalMarkdown(entry)
    );
    return { deduplicated: false, entry };
  }

  async hook(hookKind: JournalHook, payload: unknown) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error(`Invalid payload for memory hook ${hookKind}.`);
    }
    const obj = payload as Record<string, unknown>;
    const defaultCategory: JournalCategory =
      hookKind === 'onGateFailure'
        ? 'gate-failure'
        : hookKind === 'onCheckpoint'
          ? 'convention'
          : 'decision';
    const category =
      obj.category === undefined ? defaultCategory : (String(obj.category) as JournalCategory);
    return this.save({
      ...obj,
      category,
      hook: hookKind,
    });
  }

  async recall(
    query: string,
    options: { category?: JournalCategory; limit?: number; maxChars?: number } = {}
  ) {
    const entries = await this.listAll();
    return searchJournalEntries(entries, query, options);
  }

  async summary() {
    const entries = await this.listAll();
    return {
      dir: this.store.dir,
      total: entries.length,
      decisions: entries.filter((e) => e.category === 'decision').length,
      conventions: entries.filter((e) => e.category === 'convention').length,
      gateFailures: entries.filter((e) => e.category === 'gate-failure').length,
      recentDecisions: entries
        .filter((e) => e.category === 'decision')
        .slice(-10)
        .reverse()
        .map((e) => ({
          id: e.id,
          createdAt: e.createdAt,
          title: e.title,
          summary: e.summary,
          rationale: e.rationale,
          boundedContext: e.boundedContext,
        })),
      recentFailures: entries
        .filter((e) => e.category === 'gate-failure')
        .slice(-10)
        .reverse()
        .map((e) => ({
          id: e.id,
          createdAt: e.createdAt,
          title: e.title,
          summary: e.summary,
          boundedContext: e.boundedContext,
        })),
    };
  }
}
