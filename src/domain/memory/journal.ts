// Pure decoupled local Markdown memory journal (no Node/FS/SQLite imports).
import {
  assertContextText,
  buildIndex,
  rankPassages,
  type ContextDocument,
} from '../context/retrieval.js';
import { validateId } from './checkpoint.js';

export const JOURNAL_CATEGORIES = ['decision', 'convention', 'gate-failure'] as const;
export type JournalCategory = (typeof JOURNAL_CATEGORIES)[number];

export const JOURNAL_HOOKS = ['onSessionCompact', 'onCheckpoint', 'onGateFailure'] as const;
export type JournalHook = (typeof JOURNAL_HOOKS)[number];

export interface JournalEntryDraft {
  category: JournalCategory;
  hook?: JournalHook | 'manual';
  title: string;
  summary: string;
  rationale?: string | null;
  boundedContext?: string | null;
  tags?: string[];
  evidence?: string[];
  fingerprint?: string | null;
}

export interface JournalEntry {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  category: JournalCategory;
  hook: JournalHook | 'manual';
  title: string;
  summary: string;
  rationale: string | null;
  boundedContext: string | null;
  tags: string[];
  evidence: string[];
  fingerprint: string | null;
}

const ENTRY_HEADER_RE = /^<!-- kyn-memory-entry (\{.+\}) -->$/gm;
const CATEGORY_FILES: Record<JournalCategory, string> = {
  decision: 'decisions.md',
  convention: 'conventions.md',
  'gate-failure': 'gate-failures.md',
};

export function categoryFileName(category: JournalCategory): string {
  return CATEGORY_FILES[category];
}

function cleanText(raw: unknown, field: string, max = 1200): string {
  if (typeof raw !== 'string') throw new Error(`Invalid ${field}: expected string.`);
  const trimmed = raw.replace(/\r\n/g, '\n').trim();
  if (!trimmed || trimmed.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(trimmed)) {
    throw new Error(`Invalid ${field}: must be non-empty text (max ${max} chars).`);
  }
  assertContextText(trimmed);
  return trimmed;
}

function cleanList(raw: unknown, field: string, maxItems = 12): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > maxItems) {
    throw new Error(`Invalid ${field}: expected array up to ${maxItems} entries.`);
  }
  return [...new Set(raw.map((item) => cleanText(item, field, 240)))];
}

export function validateJournalDraft(input: unknown): JournalEntryDraft {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Journal entry draft must be an object.');
  }
  const obj = input as Record<string, unknown>;
  const category = String(obj.category ?? '');
  if (!(JOURNAL_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error(`Invalid journal category "${category}".`);
  }
  const hook = obj.hook === undefined ? 'manual' : String(obj.hook);
  if (hook !== 'manual' && !(JOURNAL_HOOKS as readonly string[]).includes(hook)) {
    throw new Error(`Invalid journal hook "${hook}".`);
  }
  return {
    category: category as JournalCategory,
    hook: hook as JournalHook | 'manual',
    title: cleanText(obj.title, 'title', 160),
    summary: cleanText(obj.summary, 'summary', 2000),
    rationale:
      obj.rationale === undefined || obj.rationale === null || String(obj.rationale).trim() === ''
        ? null
        : cleanText(obj.rationale, 'rationale', 2000),
    boundedContext:
      obj.boundedContext === undefined ||
      obj.boundedContext === null ||
      String(obj.boundedContext).trim() === ''
        ? null
        : cleanText(obj.boundedContext, 'boundedContext', 80),
    tags: cleanList(obj.tags, 'tags', 12),
    evidence: cleanList(obj.evidence, 'evidence', 12),
    fingerprint:
      obj.fingerprint === undefined ||
      obj.fingerprint === null ||
      String(obj.fingerprint).trim() === ''
        ? null
        : cleanText(obj.fingerprint, 'fingerprint', 128),
  };
}

export function formatJournalMarkdown(entry: JournalEntry): string {
  const safeMeta = JSON.stringify({
    schemaVersion: 1,
    id: validateId(entry.id, 'journal id'),
    createdAt: entry.createdAt,
    category: entry.category,
    hook: entry.hook,
    title: entry.title,
    summary: entry.summary,
    rationale: entry.rationale,
    boundedContext: entry.boundedContext,
    tags: entry.tags,
    evidence: entry.evidence,
    fingerprint: entry.fingerprint,
  });
  const lines = [
    `<!-- kyn-memory-entry ${safeMeta} -->`,
    `### ${entry.title}`,
    `- **Data:** ${entry.createdAt} | **Hook:** ${entry.hook}${entry.boundedContext ? ` | **Contexto:** ${entry.boundedContext}` : ''}`,
    '',
    entry.summary,
  ];
  if (entry.rationale) {
    lines.push('', `**Justificativa:** ${entry.rationale}`);
  }
  if (entry.tags.length) {
    lines.push('', `**Tags:** ${entry.tags.join(', ')}`);
  }
  if (entry.evidence.length) {
    lines.push('', `**Evidências:** ${entry.evidence.join(' · ')}`);
  }
  return lines.join('\n') + '\n\n';
}

export function parseJournalMarkdown(markdown: string): JournalEntry[] {
  const entries: JournalEntry[] = [];
  ENTRY_HEADER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ENTRY_HEADER_RE.exec(markdown)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as Partial<JournalEntry>;
      if (parsed.schemaVersion !== 1 || !parsed.id || !parsed.createdAt) continue;
      const draft = validateJournalDraft(parsed);
      entries.push({
        schemaVersion: 1,
        id: validateId(parsed.id, 'journal id'),
        createdAt: String(parsed.createdAt),
        category: draft.category,
        hook: draft.hook ?? 'manual',
        title: draft.title,
        summary: draft.summary,
        rationale: draft.rationale ?? null,
        boundedContext: draft.boundedContext ?? null,
        tags: draft.tags ?? [],
        evidence: draft.evidence ?? [],
        fingerprint: draft.fingerprint ?? null,
      });
    } catch {
      // Ignore malformed/corrupt entries safely without crashing reads.
    }
  }
  return entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function fingerprintFailure(
  title: string,
  boundedContext: string | null,
  summary: string
): string {
  return [title, boundedContext ?? '', summary.slice(0, 120)]
    .join('|')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 128);
}

export function searchJournalEntries(
  entries: readonly JournalEntry[],
  query: string,
  options: { category?: JournalCategory; limit?: number; maxChars?: number } = {}
) {
  const filtered = entries.filter((e) => !options.category || e.category === options.category);
  const docs: ContextDocument[] = filtered.map((e) => ({
    path: `${categoryFileName(e.category)}#${e.id}`,
    content: [
      e.title,
      e.summary,
      e.rationale ?? '',
      e.boundedContext ?? '',
      e.tags.join(' '),
      e.evidence.join(' '),
    ].join('\n'),
    sha256: e.id.replace(/-/g, '').padEnd(64, '0'),
  }));
  const ranked = query.trim()
    ? rankPassages(buildIndex(docs), query)
    : filtered
        .slice()
        .reverse()
        .map((e) => ({
          path: `${categoryFileName(e.category)}#${e.id}`,
          score: 1,
          matchedTerms: [] as string[],
        }));
  const byId = new Map(filtered.map((e) => [e.id, e]));
  const limit = Math.max(1, Math.min(50, options.limit ?? 10));
  const maxChars = Math.max(200, Math.min(100000, options.maxChars ?? 8000));
  const results: Array<{ entry: JournalEntry; score: number; matchedTerms: string[] }> = [];
  const seen = new Set<string>();
  let usedChars = 0;
  let omittedBudget = 0;

  for (const item of ranked) {
    const id = item.path.split('#')[1];
    if (!id || seen.has(id)) continue;
    const entry = byId.get(id);
    if (!entry) continue;
    if (results.length >= limit) break;
    const payloadLen = JSON.stringify(entry).length;
    if (usedChars + payloadLen > maxChars && results.length > 0) {
      omittedBudget++;
      continue;
    }
    seen.add(id);
    usedChars += payloadLen;
    results.push({ entry, score: Number(item.score.toFixed(4)), matchedTerms: item.matchedTerms });
  }

  return {
    schemaVersion: 1 as const,
    authority: 'none' as const,
    query,
    totalCandidates: filtered.length,
    omittedBudget,
    results,
  };
}
