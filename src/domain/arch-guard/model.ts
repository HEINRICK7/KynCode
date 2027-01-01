// Pure declarative architecture boundary enforcement and cycle detection (no Node/FS imports).
import type { ArchGuardRule, ArchPreset } from '../autonomous/config.js';

export interface SourceImport {
  fromFile: string;
  toTarget: string;
  resolvedFile: string | null;
  isExternal: boolean;
  line: number;
  language: string;
}

export interface ArchViolation {
  rule: string;
  kind: 'boundary_violation' | 'cycle' | 'framework_leak' | 'generated_transport_leak';
  fromFile: string;
  toTarget: string;
  line: number | null;
  message: string;
  suggestion: string;
}

export interface ArchGuardReport {
  schemaVersion: 1;
  ok: boolean;
  preset: ArchPreset;
  sourceRoot: string;
  filesChecked: number;
  importsChecked: number;
  violations: ArchViolation[];
  cycles: string[][];
  summary: {
    boundaryViolations: number;
    frameworkLeaks: number;
    generatedTransportLeaks: number;
    cycles: number;
  };
}

export function globMatches(pattern: string, candidate: string): boolean {
  const normPat = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  const normCand = candidate.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normPat.startsWith('external:')) {
    const prefix = normPat.slice('external:'.length);
    if (prefix === '*') return normCand.startsWith('external:');
    return normCand === normPat || normCand.startsWith(normPat + '/');
  }
  let regexStr = '^';
  for (let i = 0; i < normPat.length; i++) {
    const ch = normPat[i];
    if (ch === '*') {
      if (normPat[i + 1] === '*') {
        if (normPat[i + 2] === '/') {
          regexStr += '(?:.+/)?';
          i += 2;
        } else {
          regexStr += '.*';
          i += 1;
        }
      } else {
        regexStr += '[^/]*';
      }
    } else if (/[.+?^${}()|[\]\\]/.test(ch)) {
      regexStr += '\\' + ch;
    } else {
      regexStr += ch;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr).test(normCand);
}

export function rulesForPreset(preset: ArchPreset, sourceRoot: string): ArchGuardRule[] {
  const root = sourceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  if (preset === 'hexagonal') {
    return [
      {
        name: 'hexagonal-domain-purity',
        from: `${root}/domain/**`,
        disallow: [
          `${root}/infrastructure/**`,
          `${root}/adapters/**`,
          `${root}/presentation/**`,
          `${root}/http/**`,
          `${root}/ui/**`,
          'external:*',
        ],
      },
      {
        name: 'hexagonal-application-inward',
        from: `${root}/application/**`,
        disallow: [
          `${root}/infrastructure/**`,
          `${root}/adapters/**`,
          `${root}/presentation/**`,
          `${root}/http/**`,
          `${root}/ui/**`,
        ],
      },
    ];
  }
  if (preset === 'feature-sliced') {
    const layers = ['shared', 'entities', 'features', 'widgets', 'pages', 'app'];
    const rules: ArchGuardRule[] = [];
    for (let i = 0; i < layers.length; i++) {
      const upper = layers.slice(i + 1).map((l) => `${root}/${l}/**`);
      if (upper.length) {
        rules.push({
          name: `fsd-${layers[i]}-no-upward-import`,
          from: `${root}/${layers[i]}/**`,
          disallow: upper,
        });
      }
    }
    return rules;
  }
  return [];
}

function extractBoundedContext(
  filePath: string
): { rootPrefix: string; context: string; rest: string } | null {
  const match = /^((?:.+\/)?(?:contexts|modules))\/([^/]+)\/(.+)$/.exec(filePath);
  if (!match) return null;
  return { rootPrefix: match[1], context: match[2], rest: match[3] };
}

function isPublicApi(rest: string): boolean {
  return /^(?:public-api|index)\.(?:[cm]?ts|tsx|[cm]?js|jsx|java|kt|py|go|rs)$/i.test(rest);
}

export function detectImportCycles(edges: readonly { from: string; to: string }[]): string[][] {
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adj.get(edge.from) ?? [];
    if (!list.includes(edge.to)) list.push(edge.to);
    adj.set(edge.from, list);
  }
  for (const list of adj.values()) list.sort();
  const nodes = [...adj.keys()].sort();
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const seenCycles = new Set<string>();
  const cycles: string[][] = [];

  function canonicalize(raw: string[]): string[] {
    let minIdx = 0;
    for (let i = 1; i < raw.length; i++) {
      if (raw[i] < raw[minIdx]) minIdx = i;
    }
    const rotated = [...raw.slice(minIdx), ...raw.slice(0, minIdx)];
    return [...rotated, rotated[0]];
  }

  function dfs(node: string) {
    if (cycles.length >= 25) return;
    state.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const st = state.get(next);
      if (st === 1) {
        const start = stack.indexOf(next);
        if (start >= 0) {
          const cycle = canonicalize(stack.slice(start));
          const key = cycle.join('->');
          if (!seenCycles.has(key)) {
            seenCycles.add(key);
            cycles.push(cycle);
          }
        }
      } else if (!st) {
        dfs(next);
      }
      if (cycles.length >= 25) break;
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of nodes) {
    if (!state.get(node)) dfs(node);
    if (cycles.length >= 25) break;
  }
  return cycles;
}

export function evaluateArchitectureGuard(input: {
  files: readonly string[];
  imports: readonly SourceImport[];
  preset: ArchPreset;
  sourceRoot: string;
  rules: readonly ArchGuardRule[];
  forbidCycles: boolean;
  frontendGeneratedPaths?: readonly string[];
  frontendModelPaths?: readonly string[];
}): ArchGuardReport {
  const effectiveRules =
    input.preset === 'custom'
      ? [...input.rules]
      : [...rulesForPreset(input.preset, input.sourceRoot), ...input.rules];

  const violations: ArchViolation[] = [];
  const internalEdges: { from: string; to: string }[] = [];

  for (const imp of input.imports) {
    const targetKey = imp.isExternal
      ? `external:${imp.toTarget}`
      : (imp.resolvedFile ?? imp.toTarget);
    if (!imp.isExternal && imp.resolvedFile) {
      internalEdges.push({ from: imp.fromFile, to: imp.resolvedFile });
    }

    for (const rule of effectiveRules) {
      if (!globMatches(rule.from, imp.fromFile)) continue;
      if (rule.allowOnly && rule.allowOnly.length > 0 && !imp.isExternal) {
        if (
          imp.resolvedFile &&
          !rule.allowOnly.some((allowed) => globMatches(allowed, imp.resolvedFile!))
        ) {
          violations.push({
            rule: rule.name,
            kind: 'boundary_violation',
            fromFile: imp.fromFile,
            toTarget: targetKey,
            line: imp.line,
            message: `${imp.fromFile}:${imp.line} imports "${targetKey}", which is outside allowOnly for rule "${rule.name}".`,
            suggestion: `Depend only on allowed contracts/ports (${rule.allowOnly.join(', ')}).`,
          });
        }
      }
      if (rule.disallow.some((pattern) => globMatches(pattern, targetKey))) {
        const isFrameworkLeak = imp.isExternal;
        violations.push({
          rule: rule.name,
          kind: isFrameworkLeak ? 'framework_leak' : 'boundary_violation',
          fromFile: imp.fromFile,
          toTarget: targetKey,
          line: imp.line,
          message: `${imp.fromFile}:${imp.line} violates rule "${rule.name}" by importing "${targetKey}".`,
          suggestion: isFrameworkLeak
            ? 'Move external SDK/framework dependency behind an infrastructure adapter and inject a domain/application port.'
            : 'Invert dependency through a domain/application interface (port) instead of importing outer layers directly.',
        });
      }
    }

    if (input.preset === 'modular-monolith' && !imp.isExternal && imp.resolvedFile) {
      const fromCtx = extractBoundedContext(imp.fromFile);
      const toCtx = extractBoundedContext(imp.resolvedFile);
      if (fromCtx && toCtx && fromCtx.context !== toCtx.context && !isPublicApi(toCtx.rest)) {
        violations.push({
          rule: 'modular-monolith-cross-context',
          kind: 'boundary_violation',
          fromFile: imp.fromFile,
          toTarget: imp.resolvedFile,
          line: imp.line,
          message: `Bounded context "${fromCtx.context}" imports internal file "${imp.resolvedFile}" from "${toCtx.context}".`,
          suggestion: `Expose the contract via "${toCtx.rootPrefix}/${toCtx.context}/public-api.ts" (or index.ts) or communicate via domain events.`,
        });
      }
    }

    if (
      input.frontendModelPaths?.length &&
      input.frontendGeneratedPaths?.length &&
      !imp.isExternal &&
      imp.resolvedFile &&
      input.frontendModelPaths.some((p) => globMatches(p, imp.fromFile)) &&
      input.frontendGeneratedPaths.some((p) => globMatches(p, imp.resolvedFile!))
    ) {
      violations.push({
        rule: 'frontend-model-transport-isolation',
        kind: 'generated_transport_leak',
        fromFile: imp.fromFile,
        toTarget: imp.resolvedFile,
        line: imp.line,
        message: `Frontend domain model "${imp.fromFile}" imports generated transport file "${imp.resolvedFile}" directly.`,
        suggestion:
          'Keep transport DTOs inside api/generated and map them into domain/model via an explicit mapper adapter.',
      });
    }
  }

  const cycles = input.forbidCycles ? detectImportCycles(internalEdges) : [];
  for (const cycle of cycles) {
    violations.push({
      rule: 'no-circular-dependencies',
      kind: 'cycle',
      fromFile: cycle[0],
      toTarget: cycle.join(' -> '),
      line: null,
      message: `Circular dependency detected: ${cycle.join(' -> ')}.`,
      suggestion:
        'Extract shared types/contracts into an inner module or break the cycle with domain events.',
    });
  }

  const summary = {
    boundaryViolations: violations.filter((v) => v.kind === 'boundary_violation').length,
    frameworkLeaks: violations.filter((v) => v.kind === 'framework_leak').length,
    generatedTransportLeaks: violations.filter((v) => v.kind === 'generated_transport_leak').length,
    cycles: cycles.length,
  };

  return {
    schemaVersion: 1,
    ok: violations.length === 0,
    preset: input.preset,
    sourceRoot: input.sourceRoot,
    filesChecked: input.files.length,
    importsChecked: input.imports.length,
    violations,
    cycles,
    summary,
  };
}
