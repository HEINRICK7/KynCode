export type CheckpointStatus = 'in_progress' | 'ready' | 'blocked';
export type CheckStatus = 'passed' | 'failed' | 'not_run';

export interface ReportedCheck {
  name: string;
  status: CheckStatus;
  evidence: string;
}

export interface CheckpointDraft {
  workflow: string;
  agent: string;
  session: string;
  objective: string;
  status: CheckpointStatus;
  decisions: string[];
  completed: string[];
  filesChanged: string[];
  checks: ReportedCheck[];
  blockers: string[];
  nextAction: string;
  parentId?: string;
}

export interface WorkspaceScope {
  kind: 'git' | 'directory';
  projectId: string;
  worktreeId: string;
  branch: string | null;
  head: string | null;
}

export interface Checkpoint extends CheckpointDraft {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  scope: WorkspaceScope;
}

export const maxRecordChars = 32000;
export const maxRecordBytes = 128000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const hash = /^[a-f0-9]{64}$/;
const draftKeys = [
  'workflow',
  'agent',
  'session',
  'objective',
  'status',
  'decisions',
  'completed',
  'filesChanged',
  'checks',
  'blockers',
  'nextAction',
  'parentId',
] as const;

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(field + ' must be an object.');
  return value as Record<string, unknown>;
}

function knownKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new Error('Unknown field in ' + field + '.');
}

// Deliberately conservative tripwire; does not claim comprehensive secret detection.
function obviousCredential(value: string): boolean {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer\s+[a-z0-9._~+/=-]{12,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|AKIA[A-Z0-9]{16}|sk-[a-z0-9_-]{20,})|\b(?:[a-z0-9_]*(?:api[_-]?key|access[_-]?token|password|secret|authorization)[a-z0-9_]*)\s*[:=]\s*["']?[^\s"']{8,}/i.test(
    value
  );
}

function string(value: unknown, field: string, max = 1000): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
  ) {
    throw new Error(field + ' must be nonempty text (max ' + max + ' characters).');
  }
  if (obviousCredential(value))
    throw new Error('Possible credential in ' + field + '; redact before saving.');
  return value.trim();
}

function array(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || value.length > 25)
    throw new Error(field + ' must be an array with at most 25 entries.');
  return value;
}

function strings(value: unknown, field: string): string[] {
  return array(value, field).map((item) => string(item, field));
}

function relativePath(value: unknown): string {
  const path = string(value, 'filesChanged path', 300);
  const parts = path.split('/');
  if (
    path.includes('\\') ||
    /^[a-z]:/i.test(path) ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|id_(?:rsa|ed25519|ecdsa)|credentials(?:\..*)?|secrets?(?:\..*)?)$/i.test(
          part
        ) ||
        /\.(?:pem|key|p12|pfx)$/i.test(part)
    )
  ) {
    throw new Error('filesChanged path must be a non-sensitive relative project path.');
  }
  return path;
}

export function validateWorkflow(value: unknown): string {
  if (typeof value !== 'string' || !identifier.test(value))
    throw new Error(
      'Invalid workflow: use 1–64 lowercase letters, digits, dot, underscore or hyphen.'
    );
  return value;
}

export function validateId(value: unknown, field = 'checkpoint id'): string {
  if (typeof value !== 'string' || !uuid.test(value))
    throw new Error('Invalid ' + field + ': expected UUID v4.');
  return value;
}

export function validateDraft(input: unknown): CheckpointDraft {
  const value = object(input, 'checkpoint draft');
  knownKeys(value, draftKeys, 'checkpoint draft');
  const status = value.status;
  if (status !== 'in_progress' && status !== 'ready' && status !== 'blocked')
    throw new Error('Invalid checkpoint status.');
  const blockers = strings(value.blockers, 'blockers');
  if (status === 'blocked' && !blockers.length)
    throw new Error('A blocked checkpoint requires blockers.');
  const draft: CheckpointDraft = {
    workflow: validateWorkflow(value.workflow),
    agent: string(value.agent, 'agent', 100),
    session: string(value.session, 'session', 150),
    objective: string(value.objective, 'objective', 2000),
    status,
    decisions: strings(value.decisions, 'decisions'),
    completed: strings(value.completed, 'completed'),
    filesChanged: array(value.filesChanged, 'filesChanged').map(relativePath),
    checks: array(value.checks, 'checks').map((item) => {
      const check = object(item, 'check');
      knownKeys(check, ['name', 'status', 'evidence'], 'check');
      const status = check.status;
      if (status !== 'passed' && status !== 'failed' && status !== 'not_run')
        throw new Error('Invalid check status.');
      return {
        name: string(check.name, 'check name', 200),
        status,
        evidence: string(check.evidence, 'check evidence'),
      };
    }),
    blockers,
    nextAction: string(value.nextAction, 'nextAction', 2000),
    ...(value.parentId === undefined ? {} : { parentId: validateId(value.parentId, 'parentId') }),
  };
  if (JSON.stringify(draft).length > maxRecordChars - 1024)
    throw new Error('Checkpoint exceeds the summary size limit.');
  return draft;
}

export function validateCheckpoint(input: unknown): Checkpoint {
  const record = object(input, 'checkpoint');
  knownKeys(record, [...draftKeys, 'schemaVersion', 'id', 'createdAt', 'scope'], 'checkpoint');
  if (record.schemaVersion !== 1) throw new Error('Unsupported checkpoint schema.');
  const draft = validateDraft(
    Object.fromEntries(
      Object.entries(record).filter(([key]) => (draftKeys as readonly string[]).includes(key))
    )
  );
  const scope = object(record.scope, 'scope');
  knownKeys(scope, ['kind', 'projectId', 'worktreeId', 'branch', 'head'], 'scope');
  if (scope.kind !== 'git' && scope.kind !== 'directory')
    throw new Error('Invalid checkpoint workspace kind.');
  if (
    typeof scope.projectId !== 'string' ||
    !hash.test(scope.projectId) ||
    typeof scope.worktreeId !== 'string' ||
    !hash.test(scope.worktreeId)
  )
    throw new Error('Invalid checkpoint scope.');
  if (
    scope.head !== null &&
    (typeof scope.head !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(scope.head))
  )
    throw new Error('Invalid checkpoint Git head.');
  const branch = scope.branch === null ? null : string(scope.branch, 'Git branch', 300);
  if (scope.kind === 'directory' && (branch !== null || scope.head !== null))
    throw new Error('Directory scope cannot have Git metadata.');
  const createdAt = record.createdAt;
  if (
    typeof createdAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(createdAt) ||
    !Number.isFinite(Date.parse(createdAt)) ||
    new Date(createdAt).toISOString() !== createdAt
  )
    throw new Error('Invalid checkpoint timestamp.');
  const checkpoint: Checkpoint = {
    schemaVersion: 1,
    id: validateId(record.id),
    createdAt,
    scope: {
      kind: scope.kind,
      projectId: scope.projectId,
      worktreeId: scope.worktreeId,
      branch,
      head: scope.head,
    },
    ...draft,
  };
  if (JSON.stringify(checkpoint).length > maxRecordChars)
    throw new Error('Checkpoint exceeds the summary size limit.');
  return checkpoint;
}
