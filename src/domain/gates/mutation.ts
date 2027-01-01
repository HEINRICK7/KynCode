// Pure domain-focused mutation testing parsers (Stryker JSON & PIT XML, no Node imports).
import { matchesDomainGlobs } from './domain-match.js';

export interface MutationGateResult {
  tool: 'stryker-json' | 'pit-xml';
  domainGlobs: string[];
  matchedFiles: number;
  killed: number;
  survived: number;
  total: number;
  mutationScorePct: number;
  thresholdPct: number;
  passed: boolean;
}

function finalize(
  tool: MutationGateResult['tool'],
  domainGlobs: readonly string[],
  matchedFiles: number,
  killed: number,
  survived: number,
  thresholdPct: number
): MutationGateResult {
  const total = killed + survived;
  const mutationScorePct = total === 0 ? 0 : Number(((killed / total) * 100).toFixed(2));
  return {
    tool,
    domainGlobs: [...domainGlobs],
    matchedFiles,
    killed,
    survived,
    total,
    mutationScorePct,
    thresholdPct,
    passed: matchedFiles > 0 && total > 0 && mutationScorePct >= thresholdPct,
  };
}

export function parseStrykerMutationJson(
  jsonText: string,
  domainGlobs: readonly string[],
  thresholdPct: number
): MutationGateResult {
  const report = JSON.parse(jsonText) as {
    files?: Record<string, { mutants?: Array<{ status?: string }> }>;
  };
  let matchedFiles = 0;
  let killed = 0;
  let survived = 0;
  for (const [filePath, info] of Object.entries(report.files ?? {})) {
    if (!matchesDomainGlobs(filePath, domainGlobs)) continue;
    matchedFiles++;
    for (const mutant of info.mutants ?? []) {
      if (mutant.status === 'Killed' || mutant.status === 'Timeout') killed++;
      else if (mutant.status === 'Survived' || mutant.status === 'NoCoverage') survived++;
    }
  }
  return finalize('stryker-json', domainGlobs, matchedFiles, killed, survived, thresholdPct);
}

export function parsePitMutationXml(
  xmlText: string,
  domainGlobs: readonly string[],
  thresholdPct: number
): MutationGateResult {
  const files = new Set<string>();
  let killed = 0;
  let survived = 0;
  const mutRe = /<mutation\s+[^>]*status="([^"]+)"[^>]*>([\s\S]*?)<\/mutation>/g;
  let m: RegExpExecArray | null;
  while ((m = mutRe.exec(xmlText)) !== null) {
    const status = m[1];
    const body = m[2];
    const classMatch = /<mutatedClass>([^<]+)<\/mutatedClass>/.exec(body);
    const fileMatch = /<sourceFile>([^<]+)<\/sourceFile>/.exec(body);
    if (!classMatch) continue;
    const pkgPath = classMatch[1].replace(/\./g, '/');
    const virtualPath = fileMatch
      ? `${pkgPath.split('/').slice(0, -1).join('/')}/${fileMatch[1]}`
      : pkgPath;
    if (!matchesDomainGlobs(virtualPath, domainGlobs)) continue;
    files.add(virtualPath);
    if (status === 'KILLED' || status === 'TIMED_OUT') killed++;
    else if (status === 'SURVIVED' || status === 'NO_COVERAGE') survived++;
  }
  return finalize('pit-xml', domainGlobs, files.size, killed, survived, thresholdPct);
}
