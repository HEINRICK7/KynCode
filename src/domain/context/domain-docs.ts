// Pure domain documentation consistency analyzer (docs/domain/ glossary & rules).
import type { ContextDocument } from './retrieval.js';

export interface GlossaryEntry {
  term: string;
  definition: string;
  boundedContext: string;
  path: string;
}

export interface DomainDocInfo {
  path: string;
  boundedContext: string;
  title: string;
  glossaryTerms: GlossaryEntry[];
  rules: string[];
  sha256: string;
}

export interface DomainDocDuplicate {
  term: string;
  occurrences: Array<{ boundedContext: string; path: string; definition: string }>;
}

export interface DomainDocsReport {
  schemaVersion: 1;
  ok: boolean;
  contexts: string[];
  docs: Array<{
    path: string;
    boundedContext: string;
    title: string;
    glossaryCount: number;
    ruleCount: number;
    sha256: string;
  }>;
  glossaryCount: number;
  duplicates: DomainDocDuplicate[];
  missingContexts: string[];
  warnings: string[];
}

export function parseDomainDoc(doc: ContextDocument): DomainDocInfo {
  const baseName = doc.path.split('/').pop() ?? doc.path;
  const boundedContext = baseName.replace(/\.(md|txt)$/i, '').toLowerCase();
  const lines = doc.content.replace(/\r\n/g, '\n').split('\n');
  const titleLine = lines.find((l) => /^#\s+/.test(l));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : boundedContext;

  const glossaryTerms: GlossaryEntry[] = [];
  const rules: string[] = [];
  let section: 'none' | 'glossary' | 'rules' = 'none';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^##+\s+/.test(line)) {
      const heading = line.replace(/^##+\s+/, '').toLowerCase();
      if (/gloss[aá]rio|glossary|ubiquitous|linguagem ub[ií]qua/.test(heading)) {
        section = 'glossary';
      } else if (/regras?|rules?|invariantes?|invariants?/.test(heading)) {
        section = 'rules';
      } else {
        section = 'none';
      }
      continue;
    }
    if (section === 'glossary') {
      const bullet = /^[-*]\s+\*{0,2}([^:*]+?)\*{0,2}\s*[:—-]\s*(.+)$/.exec(line);
      if (bullet) {
        glossaryTerms.push({
          term: bullet[1].trim(),
          definition: bullet[2].trim(),
          boundedContext,
          path: doc.path,
        });
      }
    } else if (section === 'rules') {
      const item = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line);
      if (item) rules.push(item[1].trim());
    }
  }

  return { path: doc.path, boundedContext, title, glossaryTerms, rules, sha256: doc.sha256 };
}

export function checkDomainDocsConsistency(
  docs: readonly ContextDocument[],
  touchedContexts: readonly string[] = []
): DomainDocsReport {
  const parsed = docs.map(parseDomainDoc);
  const contexts = [...new Set(parsed.map((d) => d.boundedContext))].sort();
  const warnings: string[] = [];

  const byTerm = new Map<string, GlossaryEntry[]>();
  for (const doc of parsed) {
    if (doc.glossaryTerms.length === 0) {
      warnings.push(`Domain doc "${doc.path}" has no glossary terms (expected "## Glossário").`);
    }
    for (const entry of doc.glossaryTerms) {
      const key = entry.term.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
      const list = byTerm.get(key) ?? [];
      list.push(entry);
      byTerm.set(key, list);
    }
  }

  const duplicates: DomainDocDuplicate[] = [];
  for (const [, list] of byTerm.entries()) {
    const distinctDefs = new Set(list.map((e) => e.definition.toLowerCase().trim()));
    if (list.length > 1 && distinctDefs.size > 1) {
      duplicates.push({
        term: list[0].term,
        occurrences: list.map((e) => ({
          boundedContext: e.boundedContext,
          path: e.path,
          definition: e.definition,
        })),
      });
    }
  }

  const normalizedTouched = [
    ...new Set(touchedContexts.map((c) => c.trim().toLowerCase()).filter(Boolean)),
  ];
  const missingContexts = normalizedTouched.filter((ctx) => !contexts.includes(ctx));

  const glossaryCount = parsed.reduce((sum, d) => sum + d.glossaryTerms.length, 0);
  const ok = duplicates.length === 0 && missingContexts.length === 0;

  return {
    schemaVersion: 1,
    ok,
    contexts,
    docs: parsed.map((d) => ({
      path: d.path,
      boundedContext: d.boundedContext,
      title: d.title,
      glossaryCount: d.glossaryTerms.length,
      ruleCount: d.rules.length,
      sha256: d.sha256,
    })),
    glossaryCount,
    duplicates,
    missingContexts,
    warnings,
  };
}
