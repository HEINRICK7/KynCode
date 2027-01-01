// Pure tiered quality gates and domain-focused coverage parsers (no Node/FS imports).
import { globMatches } from '../arch-guard/model.js';

export type GateTier = '1' | '2' | '3' | 'all';

export interface DomainCoverageResult {
  format: 'lcov' | 'coverage-summary-json' | 'jacoco-xml';
  domainGlobs: string[];
  matchedFiles: number;
  coveredLines: number;
  totalLines: number;
  linePct: number;
  thresholdPct: number;
  passed: boolean;
}

export interface TierGateItem {
  tier: '1' | '2' | '3';
  id: string;
  kind: 'arch-guard' | 'contracts-check' | 'domain-docs' | 'domain-coverage' | 'command';
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  diagnostic: string | null;
}

export interface TieredGatesReceipt {
  schemaVersion: 1;
  id: string;
  tier: GateTier;
  finishedAt: string;
  passed: boolean;
  items: TierGateItem[];
  domainCoverage: DomainCoverageResult | null;
}

function normalizePathForMatch(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '');
}

function matchesAnyDomain(filePath: string, globs: readonly string[]): boolean {
  const norm = normalizePathForMatch(filePath);
  return globs.some((g) => {
    if (globMatches(g, norm)) return true;
    // Allow matching relative suffix when LCOV/JaCoCo emits absolute repo paths.
    const idx = norm.indexOf('/src/');
    if (idx >= 0 && globMatches(g, norm.slice(idx + 1))) return true;
    const pkgIdx = norm.indexOf('/packages/');
    if (pkgIdx >= 0 && globMatches(g, norm.slice(pkgIdx + 1))) return true;
    return false;
  });
}

function finalizeCoverage(
  format: DomainCoverageResult['format'],
  domainGlobs: readonly string[],
  matchedFiles: number,
  coveredLines: number,
  totalLines: number,
  thresholdPct: number
): DomainCoverageResult {
  const linePct = totalLines === 0 ? 0 : Number(((coveredLines / totalLines) * 100).toFixed(2));
  return {
    format,
    domainGlobs: [...domainGlobs],
    matchedFiles,
    coveredLines,
    totalLines,
    linePct,
    thresholdPct,
    passed: matchedFiles > 0 && totalLines > 0 && linePct >= thresholdPct,
  };
}

export function parseLcovDomainCoverage(
  lcovContent: string,
  domainGlobs: readonly string[],
  thresholdPct: number
): DomainCoverageResult {
  const lines = lcovContent.split(/\r?\n/);
  let currentFile: string | null = null;
  let currentMatched = false;
  let fileLf = 0;
  let fileLh = 0;
  let matchedFiles = 0;
  let totalLines = 0;
  let coveredLines = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      currentFile = line.slice(3).trim();
      currentMatched = matchesAnyDomain(currentFile, domainGlobs);
      fileLf = 0;
      fileLh = 0;
    } else if (line.startsWith('LF:') && currentMatched) {
      fileLf = Number(line.slice(3)) || 0;
    } else if (line.startsWith('LH:') && currentMatched) {
      fileLh = Number(line.slice(3)) || 0;
    } else if (line === 'end_of_record' && currentFile !== null) {
      if (currentMatched) {
        matchedFiles++;
        totalLines += fileLf;
        coveredLines += fileLh;
      }
      currentFile = null;
      currentMatched = false;
    }
  }
  return finalizeCoverage(
    'lcov',
    domainGlobs,
    matchedFiles,
    coveredLines,
    totalLines,
    thresholdPct
  );
}

export function parseCoverageSummaryJson(
  jsonText: string,
  domainGlobs: readonly string[],
  thresholdPct: number
): DomainCoverageResult {
  const parsed = JSON.parse(jsonText) as Record<
    string,
    { lines?: { total?: number; covered?: number } }
  >;
  let matchedFiles = 0;
  let totalLines = 0;
  let coveredLines = 0;
  for (const [key, stats] of Object.entries(parsed)) {
    if (key === 'total' || !matchesAnyDomain(key, domainGlobs)) continue;
    matchedFiles++;
    totalLines += Number(stats?.lines?.total ?? 0);
    coveredLines += Number(stats?.lines?.covered ?? 0);
  }
  return finalizeCoverage(
    'coverage-summary-json',
    domainGlobs,
    matchedFiles,
    coveredLines,
    totalLines,
    thresholdPct
  );
}

export function parseJacocoXmlDomainCoverage(
  xmlText: string,
  domainGlobs: readonly string[],
  thresholdPct: number
): DomainCoverageResult {
  let matchedFiles = 0;
  let totalLines = 0;
  let coveredLines = 0;
  const pkgRe = /<package\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/package>/g;
  let pkgMatch: RegExpExecArray | null;
  while ((pkgMatch = pkgRe.exec(xmlText)) !== null) {
    const pkgName = pkgMatch[1];
    const body = pkgMatch[2];
    const sfRe = /<sourcefile\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/sourcefile>/g;
    let sfMatch: RegExpExecArray | null;
    while ((sfMatch = sfRe.exec(body)) !== null) {
      const virtualPath = `${pkgName}/${sfMatch[1]}`;
      if (!matchesAnyDomain(virtualPath, domainGlobs)) continue;
      const lineCounter = /<counter\s+type="LINE"\s+missed="(\d+)"\s+covered="(\d+)"\s*\/>/.exec(
        sfMatch[2]
      );
      if (!lineCounter) continue;
      const missed = Number(lineCounter[1]);
      const covered = Number(lineCounter[2]);
      matchedFiles++;
      totalLines += missed + covered;
      coveredLines += covered;
    }
  }
  return finalizeCoverage(
    'jacoco-xml',
    domainGlobs,
    matchedFiles,
    coveredLines,
    totalLines,
    thresholdPct
  );
}

export function validateTieredGatesReceipt(input: unknown): TieredGatesReceipt {
  if (!input || typeof input !== 'object') throw new Error('Invalid gate receipt object.');
  const rec = input as Record<string, unknown>;
  if (rec.schemaVersion !== 1 || typeof rec.id !== 'string' || !rec.id) {
    throw new Error('Invalid gate receipt schemaVersion or id.');
  }
  if (!['1', '2', '3', 'all'].includes(String(rec.tier))) {
    throw new Error('Invalid gate receipt tier.');
  }
  if (
    typeof rec.finishedAt !== 'string' ||
    typeof rec.passed !== 'boolean' ||
    !Array.isArray(rec.items)
  ) {
    throw new Error('Invalid gate receipt fields.');
  }
  return rec as unknown as TieredGatesReceipt;
}
