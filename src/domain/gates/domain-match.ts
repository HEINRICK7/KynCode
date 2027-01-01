// Pure shared glob matcher for domain-focused coverage and mutation reports.
import { globMatches } from '../arch-guard/model.js';

export function matchesDomainGlobs(filePath: string, globs: readonly string[]): boolean {
  const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return globs.some((g) => {
    if (globMatches(g, norm)) return true;
    // Allow matching relative suffix when LCOV/JaCoCo/Stryker emits absolute repo paths.
    const idx = norm.indexOf('/src/');
    if (idx >= 0 && globMatches(g, norm.slice(idx + 1))) return true;
    const pkgIdx = norm.indexOf('/packages/');
    if (pkgIdx >= 0 && globMatches(g, norm.slice(pkgIdx + 1))) return true;
    return false;
  });
}
