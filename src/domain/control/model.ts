import { assertContextText } from '../context/retrieval.js';
import { validateId } from '../memory/checkpoint.js';
import {
  digest,
  exactObject,
  instant,
  integer,
  label,
  shortText,
} from '../shared/record-validation.js';

export type Decision = 'allow' | 'deny' | 'review';
export type Action = {
  kind: 'read' | 'write' | 'command' | 'tool' | 'network';
  target: string;
  args: string[];
};
export type Policy = {
  reads: string[];
  writes: string[];
  deny: string[];
  commands: { program: string; args: string[] }[];
  tools: string[];
  tokenLimit: number | null;
  costLimitMicros: number | null;
  designReview: boolean;
};
export function pathName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 240 ||
    /[\\:*?"<>|\x00-\x1f\x7f]/.test(value) ||
    value.split('/').some((p) => !p || p === '.' || p === '..' || p.toLowerCase() === '.git')
  )
    throw new Error('Expected a safe repository-relative path.');
  return value;
}
export function selector(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid path selector.');
  return value.endsWith('/**') ? pathName(value.slice(0, -3)) + '/**' : pathName(value);
}
export function matches(pattern: string, path: string): boolean {
  return pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : pattern === path;
}
export function overlaps(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.endsWith('/**') && b.endsWith('/**'))
    return a.startsWith(b.slice(0, -2)) || b.startsWith(a.slice(0, -2));
  return matches(a, b) || matches(b, a);
}
export function sensitivePath(path: string): boolean {
  return path
    .split('/')
    .some(
      (p) =>
        (/^\.env(?:\.|$)/i.test(p) && !/^\.env\.(example|sample|template)$/i.test(p)) ||
        /^(?:id_rsa|id_ed25519|\.npmrc|\.netrc|\.ssh|credentials(?:\.json)?|secrets(?:\.json)?)$/i.test(
          p
        ) ||
        /\.(pem|key|p12|pfx|jks)$/i.test(p)
    );
}
function array<T>(v: unknown, parse: (x: unknown) => T, max = 100): T[] {
  if (!Array.isArray(v) || v.length > max) throw new Error('Invalid policy list.');
  const values = v.map(parse);
  if (new Set(values.map((x) => JSON.stringify(x))).size !== values.length)
    throw new Error('Duplicate policy entry.');
  return values;
}
function args(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 30) throw new Error('Invalid argument list.');
  return v.map((x) => {
    if (typeof x !== 'string' || x.length > 240 || /[\x00-\x1f\x7f]/.test(x))
      throw new Error('Invalid literal argument.');
    assertContextText(x);
    return x;
  });
}
function program(v: unknown) {
  const name = label(v, 64);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name))
    throw new Error('Use a program name, not a shell expression or path.');
  return name;
}
function limit(v: unknown) {
  return v === null ? null : integer(v, 1, 1_000_000_000_000);
}
export function validatePolicy(input: unknown): Policy {
  const o = exactObject(input, [
    'reads',
    'writes',
    'deny',
    'commands',
    'tools',
    'tokenLimit',
    'costLimitMicros',
    'designReview',
  ]);
  if (typeof o.designReview !== 'boolean') throw new Error('Invalid design review flag.');
  return {
    reads: array(o.reads, selector),
    writes: array(o.writes, selector),
    deny: array(o.deny, selector),
    commands: array(o.commands, (x) => {
      const c = exactObject(x, ['program', 'args']);
      return { program: program(c.program), args: args(c.args) };
    }),
    tools: array(o.tools, (x) => label(x)),
    tokenLimit: limit(o.tokenLimit),
    costLimitMicros: limit(o.costLimitMicros),
    designReview: o.designReview,
  };
}
export function validateAction(input: unknown): Action {
  const o = exactObject(input, ['kind', 'target', 'args']);
  const kind = o.kind;
  if (
    kind !== 'read' &&
    kind !== 'write' &&
    kind !== 'command' &&
    kind !== 'tool' &&
    kind !== 'network'
  )
    throw new Error('Unknown action.');
  const a = args(o.args);
  if (kind !== 'command' && kind !== 'tool' && a.length)
    throw new Error('Only commands and tools accept literal arguments.');
  return {
    kind,
    target:
      kind === 'read' || kind === 'write'
        ? pathName(o.target)
        : kind === 'command'
          ? program(o.target)
          : shortText(o.target, 240),
    args: a,
  };
}
export function decide(p: Policy, a: Action): Decision {
  if (a.kind === 'network') return 'deny';
  if (a.kind === 'read' || a.kind === 'write')
    return (a.kind === 'write' &&
      /(?:^|\/)(?:AGENTS\.md$|CLAUDE\.md$|GEMINI\.md$|\.kyncode(?:\/|$)|\.claude(?:\/|$)|\.codex(?:\/|$)|\.kiro(?:\/|$)|\.agents(?:\/|$)|\.agent(?:\/|$)|\.gemini(?:\/|$)|\.github\/workflows(?:\/|$))/i.test(
        a.target
      )) ||
      sensitivePath(a.target) ||
      p.deny.some((s) => matches(s, a.target)) ||
      !(a.kind === 'read' ? p.reads : p.writes).some((s) => matches(s, a.target))
      ? 'deny'
      : 'allow';
  if (a.kind === 'command')
    return p.commands.some(
      (c) => c.program === a.target && JSON.stringify(c.args) === JSON.stringify(a.args)
    )
      ? 'review'
      : 'deny';
  return p.tools.includes(a.target) ? 'review' : 'deny';
}
export type Usage = { attempt: number; tokens: number; costMicros: number };
export function budgetState(policy: Policy, attempt: number, reports: Usage[]) {
  const latest = new Map<number, Usage>();
  for (const u of reports) {
    const last = latest.get(u.attempt);
    if (!last || (u.tokens >= last.tokens && u.costMicros >= last.costMicros))
      latest.set(u.attempt, u);
  }
  const tokens = [...latest.values()].reduce((sum, u) => sum + u.tokens, 0);
  const costMicros = [...latest.values()].reduce((sum, u) => sum + u.costMicros, 0);
  const missing = Array.from({ length: attempt }, (_, i) => i + 1).filter((i) => !latest.has(i));
  return {
    tokens,
    costMicros,
    missing,
    tracked: policy.tokenLimit !== null || policy.costLimitMicros !== null,
    exceeded:
      (policy.tokenLimit !== null && tokens > policy.tokenLimit) ||
      (policy.costLimitMicros !== null && costMicros > policy.costLimitMicros),
    exhausted:
      (policy.tokenLimit !== null && tokens >= policy.tokenLimit) ||
      (policy.costLimitMicros !== null && costMicros >= policy.costLimitMicros),
  };
}
export type Contract = {
  id: string;
  harnessId: string;
  specId: string;
  projectId: string;
  worktreeId: string;
  baseline: string;
  branch: string;
  createdAt: string;
  policy: Policy;
};
export function validateContract(input: unknown): Contract {
  const o = exactObject(input, [
    'id',
    'harnessId',
    'specId',
    'projectId',
    'worktreeId',
    'baseline',
    'branch',
    'createdAt',
    'policy',
  ]);
  if (typeof o.baseline !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(o.baseline))
    throw new Error('Invalid Git baseline.');
  return {
    id: validateId(o.id),
    harnessId: validateId(o.harnessId),
    specId: validateId(o.specId),
    projectId: digest(o.projectId),
    worktreeId: digest(o.worktreeId),
    baseline: o.baseline,
    branch: shortText(o.branch, 240),
    createdAt: instant(o.createdAt),
    policy: validatePolicy(o.policy),
  };
}
export type DesignChecklist = {
  visualConsistency: true;
  responsive: true;
  accessibility: true;
  interactionStates: true;
  contentClarity: true;
  evidenceRef: string;
};
export function validateDesignChecklist(input: unknown): DesignChecklist {
  const o = exactObject(input, [
    'visualConsistency',
    'responsive',
    'accessibility',
    'interactionStates',
    'contentClarity',
    'evidenceRef',
  ]);
  if (
    o.visualConsistency !== true ||
    o.responsive !== true ||
    o.accessibility !== true ||
    o.interactionStates !== true ||
    o.contentClarity !== true
  )
    throw new Error('Design review requires every manual checklist item to pass.');
  return {
    visualConsistency: true,
    responsive: true,
    accessibility: true,
    interactionStates: true,
    contentClarity: true,
    evidenceRef: shortText(o.evidenceRef, 240),
  };
}
export type Evidence = { id: string; contractId: string; attempt: number; at: string } & (
  | { kind: 'action' | 'delivery'; digest: string; note: string }
  | { kind: 'design'; digest: string; note: string; checklist: DesignChecklist }
  | { kind: 'usage'; sequence: number; tokens: number; costMicros: number }
);
export function validateEvidence(input: unknown): Evidence {
  const kind = (input as { kind?: unknown } | null)?.kind;
  const common = ['id', 'contractId', 'attempt', 'at', 'kind'];
  if (kind === 'usage') {
    const o = exactObject(input, [...common, 'sequence', 'tokens', 'costMicros']);
    return {
      id: validateId(o.id),
      contractId: validateId(o.contractId),
      attempt: integer(o.attempt, 1, 100),
      at: instant(o.at),
      kind,
      sequence: integer(o.sequence, 1, 2000),
      tokens: integer(o.tokens, 0, 1_000_000_000_000),
      costMicros: integer(o.costMicros, 0, 1_000_000_000_000),
    };
  }
  if (kind !== 'action' && kind !== 'delivery' && kind !== 'design')
    throw new Error('Unknown evidence kind.');
  const o = exactObject(input, [
    ...common,
    'digest',
    'note',
    ...(kind === 'design' ? ['checklist'] : []),
  ]);
  const approval = {
    id: validateId(o.id),
    contractId: validateId(o.contractId),
    attempt: integer(o.attempt, 1, 100),
    at: instant(o.at),
    kind,
    digest: digest(o.digest),
    note: shortText(o.note, 500),
  };
  return kind === 'design'
    ? { ...approval, kind, checklist: validateDesignChecklist(o.checklist) }
    : { ...approval, kind };
}
export type Finding = {
  path: string;
  code: 'outside_scope' | 'sensitive_path' | 'possible_credential' | 'unscanned';
};
export function contentFinding(path: string, text: string): Finding | undefined {
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|AKIA[A-Z0-9]{16}|sk-[a-z0-9_-]{20,}|bearer\s+[a-z0-9._~+/=-]{20,})/i.test(
      text
    ) ||
    /\b(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["'][^\s"']{12,}["']/i.test(text)
  )
    return { path, code: 'possible_credential' };
  if (text.includes('\0')) return { path, code: 'unscanned' };
}

/** UI-affecting changes always require a visual review, even if the contract did not predict them. */
export function needsDesignReview(policy: Policy, paths: string[]): boolean {
  return (
    policy.designReview ||
    paths.some(
      (p) =>
        /\.(tsx|jsx|css|scss|sass|less|html|vue|svelte|swift|dart)$/i.test(p) ||
        /^(?:src\/presentation|app\/src\/main\/res\/layout)\//i.test(p)
    )
  );
}
