import { validateId, validateWorkflow } from '../memory/checkpoint.js';

export interface Criterion {
  id: string;
  description: string;
  gates: string[];
}
export interface SpecDraft {
  workflow: string;
  title: string;
  objective: string;
  criteria: Criterion[];
  legacyTask?: string;
}
export interface Specification extends SpecDraft {
  schemaVersion: 1;
  id: string;
  projectId: string;
  createdAt: string;
}
export type Gate =
  | { id: string; kind: 'command'; program: string; args: string[]; timeoutMs: number }
  | { id: string; kind: 'architecture'; sourceRoot: string };
export interface QualityConfig {
  schemaVersion: 1;
  gates: Gate[];
}
export type GateStatus = 'passed' | 'failed' | 'timed_out' | 'output_limit' | 'error';
export interface GateResult {
  gateId: string;
  status: GateStatus;
  exitCode: number | null;
  durationMs: number;
  stdoutDigest: string;
  stderrDigest: string;
  outputBytes: number;
  diagnostics: string[];
}
export interface QualityRun {
  schemaVersion: 1;
  id: string;
  specId: string;
  projectId: string;
  worktreeId: string;
  specDigest: string;
  configDigest: string;
  before: string;
  after: string | null;
  gateIds: string[];
  results: GateResult[];
  invalidReason: 'workspace_changed' | 'snapshot_unavailable' | null;
  finishedAt: string;
}
export interface Completion {
  schemaVersion: 1;
  id: string;
  specId: string;
  runId: string;
  projectId: string;
  worktreeId: string;
  createdAt: string;
}

const identifier = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const digestPattern = /^[0-9a-f]{64}$/;
// Explicitly supported package/tool entry points. These remain trusted local code, not a sandbox.
const programs = new Set([
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'python',
  'python3',
  'pytest',
  'go',
  'cargo',
  'rustc',
  'mix',
  'dotnet',
  'mvn',
  'gradle',
  'make',
  'tsc',
  'eslint',
  'vitest',
]);
const credential =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer\s+[a-z0-9._~+/=-]{12,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sk-[a-z0-9_-]{20,})|\b(?:[a-z0-9_]*(?:api[_-]?key|access[_-]?token|password|secret|authorization)[a-z0-9_]*)\s*[:=]\s*["']?[^\s"']{8,}/i;

function obj(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(field + ' must be an object.');
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some((key) => !keys.includes(key)))
    throw new Error('Unknown field in ' + field + '.');
  return result;
}
function text(value: unknown, field: string, max = 1200): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) ||
    credential.test(value)
  )
    throw new Error('Invalid or sensitive ' + field + '.');
  return value.trim();
}
function slug(value: unknown, field: string): string {
  if (typeof value !== 'string' || !identifier.test(value))
    throw new Error('Invalid ' + field + '.');
  return value;
}
function arr(value: unknown, field: string, min = 0, max = 20): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new Error('Invalid ' + field + ' array.');
  return value;
}
function unique(values: string[], field: string): string[] {
  if (new Set(values).size !== values.length) throw new Error('Duplicate ' + field + '.');
  return values;
}
function amount(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error('Invalid ' + field + '.');
  return value;
}
function digest(value: unknown, field: string): string {
  if (typeof value !== 'string' || !digestPattern.test(value))
    throw new Error('Invalid ' + field + ' digest.');
  return value;
}
function timestamp(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    throw new Error('Invalid evidence timestamp.');
  return value;
}
function version(value: unknown): 1 {
  if (value !== 1) throw new Error('Unsupported quality schema.');
  return 1;
}
const specKeys = ['workflow', 'title', 'objective', 'criteria', 'legacyTask'] as const;
export function validateSpecDraft(input: unknown): SpecDraft {
  const v = obj(input, specKeys, 'specification');
  const criteria = arr(v.criteria, 'criteria', 1).map((item) => {
    const c = obj(item, ['id', 'description', 'gates'], 'criterion');
    return {
      id: slug(c.id, 'criterion ID'),
      description: text(c.description, 'criterion description'),
      gates: unique(
        arr(c.gates, 'criterion gates', 1, 16).map((g) => slug(g, 'gate ID')),
        'criterion gate IDs'
      ),
    };
  });
  unique(
    criteria.map((c) => c.id),
    'criterion IDs'
  );
  return {
    workflow: validateWorkflow(v.workflow),
    title: text(v.title, 'title', 200),
    objective: text(v.objective, 'objective', 2000),
    criteria,
    ...(v.legacyTask === undefined ? {} : { legacyTask: slug(v.legacyTask, 'legacy task') }),
  };
}
export function validateSpecification(input: unknown): Specification {
  const v = obj(
    input,
    [...specKeys, 'schemaVersion', 'id', 'projectId', 'createdAt'],
    'stored specification'
  );
  const draft = validateSpecDraft(
    Object.fromEntries(
      Object.entries(v).filter(([key]) => (specKeys as readonly string[]).includes(key))
    )
  );
  return {
    schemaVersion: version(v.schemaVersion),
    id: validateId(v.id, 'spec ID'),
    projectId: digest(v.projectId, 'project'),
    createdAt: timestamp(v.createdAt),
    ...draft,
  };
}
export function validateQualityConfig(input: unknown): QualityConfig {
  const v = obj(input, ['schemaVersion', 'gates'], 'quality configuration');
  const gates: Gate[] = arr(v.gates, 'gates', 1, 16).map((item) => {
    const g = obj(item, ['id', 'kind', 'program', 'args', 'timeoutMs', 'sourceRoot'], 'gate');
    const id = slug(g.id, 'gate ID');
    if (g.kind === 'command') {
      obj(g, ['id', 'kind', 'program', 'args', 'timeoutMs'], 'command gate');
      if (typeof g.program !== 'string' || !programs.has(g.program))
        throw new Error(
          'Unsupported gate program; use an approved tool entry point without a shell.'
        );
      // Preserve argv exactly; no trimming or interpretation.
      const args = arr(g.args, 'gate args', 0, 32).map((a) => {
        if (
          typeof a !== 'string' ||
          a.length > 1000 ||
          /[\x00-\x1f\x7f]/.test(a) ||
          credential.test(a)
        )
          throw new Error('Invalid or sensitive gate argument.');
        return a;
      });
      return {
        id,
        kind: 'command',
        program: g.program,
        args,
        timeoutMs: amount(g.timeoutMs, 'gate timeout', 50, 180000),
      };
    }
    if (g.kind === 'architecture') {
      obj(g, ['id', 'kind', 'sourceRoot'], 'architecture gate');
      if (
        typeof g.sourceRoot !== 'string' ||
        !/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/.test(g.sourceRoot)
      )
        throw new Error('Invalid architecture source root.');
      return { id, kind: 'architecture', sourceRoot: g.sourceRoot };
    }
    throw new Error('Unsupported gate kind.');
  });
  unique(
    gates.map((g) => g.id),
    'gate IDs'
  );
  return { schemaVersion: version(v.schemaVersion), gates };
}
export function validateGateResult(input: unknown): GateResult {
  const v = obj(
    input,
    [
      'gateId',
      'status',
      'exitCode',
      'durationMs',
      'stdoutDigest',
      'stderrDigest',
      'outputBytes',
      'diagnostics',
    ],
    'gate evidence'
  );
  const status = v.status;
  if (
    status !== 'passed' &&
    status !== 'failed' &&
    status !== 'timed_out' &&
    status !== 'output_limit' &&
    status !== 'error'
  )
    throw new Error('Invalid gate status.');
  const exitCode = v.exitCode === null ? null : amount(v.exitCode, 'exit code', 0, 255);
  if (
    (status === 'passed' && exitCode !== 0) ||
    (status === 'failed' && (exitCode === null || exitCode === 0))
  )
    throw new Error('Inconsistent gate result and exit code.');
  return {
    gateId: slug(v.gateId, 'gate ID'),
    status,
    exitCode,
    durationMs: amount(v.durationMs, 'duration', 0, 600000),
    stdoutDigest: digest(v.stdoutDigest, 'stdout'),
    stderrDigest: digest(v.stderrDigest, 'stderr'),
    outputBytes: amount(v.outputBytes, 'output bytes', 0, 100000000),
    diagnostics: arr(v.diagnostics, 'diagnostics', 0, 25).map((d) => text(d, 'diagnostic', 500)),
  };
}
export function validateRun(input: unknown): QualityRun {
  const v = obj(
    input,
    [
      'schemaVersion',
      'id',
      'specId',
      'projectId',
      'worktreeId',
      'specDigest',
      'configDigest',
      'before',
      'after',
      'gateIds',
      'results',
      'invalidReason',
      'finishedAt',
    ],
    'run receipt'
  );
  const gateIds = unique(
    arr(v.gateIds, 'gate IDs', 1, 16).map((g) => slug(g, 'gate ID')),
    'gate IDs'
  );
  const results = arr(v.results, 'results', 0, 16).map(validateGateResult);
  if (results.length > gateIds.length || results.some((r, i) => r.gateId !== gateIds[i]))
    throw new Error('Invalid gate evidence order.');
  const invalidReason = v.invalidReason;
  if (
    invalidReason !== null &&
    invalidReason !== 'workspace_changed' &&
    invalidReason !== 'snapshot_unavailable'
  )
    throw new Error('Invalid run reason.');
  const before = digest(v.before, 'source before');
  const after = v.after === null ? null : digest(v.after, 'source after');
  if (
    (invalidReason === null && after !== before) ||
    (invalidReason === 'snapshot_unavailable' && after !== null) ||
    (invalidReason === 'workspace_changed' && (after === null || after === before))
  )
    throw new Error('Inconsistent source snapshot evidence.');
  return {
    schemaVersion: version(v.schemaVersion),
    id: validateId(v.id, 'run ID'),
    specId: validateId(v.specId, 'spec ID'),
    projectId: digest(v.projectId, 'project'),
    worktreeId: digest(v.worktreeId, 'worktree'),
    specDigest: digest(v.specDigest, 'spec'),
    configDigest: digest(v.configDigest, 'config'),
    before,
    after,
    gateIds,
    results,
    invalidReason,
    finishedAt: timestamp(v.finishedAt),
  };
}
export function validateCompletion(input: unknown): Completion {
  const v = obj(
    input,
    ['schemaVersion', 'id', 'specId', 'runId', 'projectId', 'worktreeId', 'createdAt'],
    'completion receipt'
  );
  return {
    schemaVersion: version(v.schemaVersion),
    id: validateId(v.id, 'completion ID'),
    specId: validateId(v.specId, 'spec ID'),
    runId: validateId(v.runId, 'run ID'),
    projectId: digest(v.projectId, 'project'),
    worktreeId: digest(v.worktreeId, 'worktree'),
    createdAt: timestamp(v.createdAt),
  };
}
export function covers(spec: Specification, config: QualityConfig): void {
  const ids = new Set(config.gates.map((g) => g.id));
  if (spec.criteria.some((c) => c.gates.some((g) => !ids.has(g))))
    throw new Error('Gate coverage incomplete: every criterion must reference configured gates.');
}
export function allPassed(run: QualityRun): boolean {
  return (
    run.invalidReason === null &&
    run.before === run.after &&
    run.results.length === run.gateIds.length &&
    run.results.every((r) => r.status === 'passed' && r.exitCode === 0)
  );
}
