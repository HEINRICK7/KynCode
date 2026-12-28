import { validateId } from '../memory/checkpoint.js';
import {
  digest,
  exactObject,
  identifier,
  instant,
  integer,
  label,
} from '../shared/record-validation.js';
import { contentFinding, validateAction, type Action } from '../control/model.js';

export type Provider = 'claude' | 'codex';
export type HookName =
  | 'SessionStart'
  | 'SessionEnd'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'Stop';
export function provider(v: unknown): Provider {
  if (v !== 'claude' && v !== 'codex') throw new Error('Supported providers: claude, codex.');
  return v;
}
function object(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid hook payload.');
  return v as Record<string, unknown>;
}
function nativeId(v: unknown): string {
  if (typeof v !== 'string' || !/^[-a-zA-Z0-9._:]{1,200}$/.test(v))
    throw new Error('Invalid native session or tool ID.');
  return v;
}
export function sessionId(v: unknown) {
  return nativeId(v);
}
function boundedString(v: unknown, max: number): string {
  if (typeof v !== 'string' || !v.length || v.length > max || v.includes('\0'))
    throw new Error('Invalid hook field.');
  return v;
}
function hookName(v: unknown): HookName {
  if (
    v !== 'SessionStart' &&
    v !== 'SessionEnd' &&
    v !== 'PreToolUse' &&
    v !== 'PostToolUse' &&
    v !== 'PostToolUseFailure' &&
    v !== 'Stop'
  )
    throw new Error('Unsupported hook event.');
  return v;
}
export type HookEvent = {
  name: HookName;
  session: string;
  cwd: string;
  toolCwd: string | null;
  tool: string | null;
  call: string | null;
  input: Record<string, unknown>;
  remote: boolean;
  child: boolean;
  reviewOnly: boolean;
};
export function parseHook(raw: unknown): HookEvent {
  const o = object(raw);
  const name = hookName(o.hook_event_name);
  for (const k of ['tool_target_is_remote', 'review_only'])
    if (o[k] != null && typeof o[k] !== 'boolean') throw new Error('Invalid hook context flag.');
  const toolEvent =
    name === 'PreToolUse' || name === 'PostToolUse' || name === 'PostToolUseFailure';
  return {
    name,
    session: nativeId(o.session_id),
    cwd: boundedString(o.cwd, 4096),
    toolCwd: o.tool_cwd == null ? null : boundedString(o.tool_cwd, 4096),
    tool: toolEvent ? label(o.tool_name, 128) : null,
    call: toolEvent ? nativeId(o.tool_use_id) : null,
    input: toolEvent ? object(o.tool_input) : {},
    remote: o.tool_target_is_remote === true,
    child: o.subagent != null || o.agent_id != null || o.parent_tool_use_id != null,
    reviewOnly: o.review_only === true,
  };
}
export function parseLiteralCommand(value: unknown): Action {
  // No shell interpretation: only a single ASCII-token command. Quotes, expansion,
  // operators, redirects, tabs, newlines and leading/trailing spaces are refused.
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^[-A-Za-z0-9._/@:]+(?: [-A-Za-z0-9._/@:]+)*$/.test(value)
  )
    throw new Error('Shell syntax is unsupported; use a literal command.');
  const [target, ...args] = value.split(' ');
  if (
    /^(?:sh|bash|zsh|fish|dash|ksh|cmd|powershell|pwsh|sudo|su|ssh|tmux|screen|env)$/i.test(
      target
    ) ||
    args.some((a) => /^--(?:dangerously|yolo|skip-permissions|bypass)/i.test(a))
  )
    throw new Error('Interactive or bypass command is unsupported.');
  return validateAction({ kind: 'command', target, args });
}
function patchPaths(v: unknown): string[] {
  const text = boundedString(v, 200000);
  if (text.includes('\r')) throw new Error('Unsupported patch line ending.');
  const lines = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
  if (lines.shift() !== '*** Begin Patch' || lines.pop() !== '*** End Patch')
    throw new Error('Unsupported patch envelope.');
  const result: string[] = [];
  let current: 'add' | 'update' | 'delete' | null = null;
  let moved = false;
  for (const line of lines) {
    const match = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (match) {
      current = match[1].toLowerCase() as 'add' | 'update' | 'delete';
      result.push(match[2]);
      moved = false;
    } else if (line.startsWith('*** Move to: ')) {
      if (current !== 'update' || moved) throw new Error('Invalid patch move.');
      result.push(line.slice('*** Move to: '.length));
      moved = true;
    } else if (line === '*** End of File') {
      if (current !== 'update') throw new Error('Invalid patch marker.');
    } else if (
      !current ||
      current === 'delete' ||
      (current === 'add' && !line.startsWith('+')) ||
      (current === 'update' && !/^(?:@@(?: |$)|[ +\-])/.test(line))
    )
      throw new Error('Unsupported patch structure.');
    if (result.length > 50) throw new Error('Patch exceeds 50 paths.');
  }
  if (!result.length) throw new Error('Patch has no files.');
  if (
    contentFinding(
      'patch',
      lines
        .filter((l) => l.startsWith('+'))
        .map((l) => l.slice(1))
        .join('\n')
    )
  )
    throw new Error('Possible credential in patch additions.');
  return [...new Set(result)];
}
export function proposedActions(
  p: Provider,
  event: HookEvent,
  root: string,
  resolve: (path: string, cwd: string) => string
): Action[] {
  if (event.name !== 'PreToolUse' || event.remote || event.child || event.reviewOnly)
    throw new Error('Unsupported execution context.');
  const { tool, input } = event;
  if (p === 'claude' && (tool === 'Read' || tool === 'Write' || tool === 'Edit')) {
    if (typeof input.file_path !== 'string' || !input.file_path.startsWith('/'))
      throw new Error('Expected absolute file path.');
    const allowed =
      tool === 'Read'
        ? ['file_path', 'offset', 'limit', 'pages']
        : tool === 'Write'
          ? ['file_path', 'content']
          : ['file_path', 'old_string', 'new_string', 'replace_all'];
    if (Object.keys(input).some((k) => !allowed.includes(k)))
      throw new Error('Unsupported file tool options.');
    if (tool !== 'Read') {
      const content = tool === 'Write' ? input.content : input.new_string;
      if (typeof content !== 'string' || contentFinding('payload', content))
        throw new Error('Unsupported or sensitive file content.');
    }
    return [
      validateAction({
        kind: tool === 'Read' ? 'read' : 'write',
        target: resolve(input.file_path, event.cwd),
        args: [],
      }),
    ];
  }
  if (tool === 'Bash') {
    if ((p === 'codex' && event.toolCwd !== root) || (p === 'claude' && event.cwd !== root))
      throw new Error('Bash requires an explicit worktree-root cwd.');
    const permitted =
      p === 'claude'
        ? ['command', 'description', 'timeout', 'run_in_background', 'dangerouslyDisableSandbox']
        : ['command'];
    if (
      Object.keys(input).some((k) => !permitted.includes(k)) ||
      (input.run_in_background !== undefined && input.run_in_background !== false) ||
      (input.dangerouslyDisableSandbox !== undefined && input.dangerouslyDisableSandbox !== false)
    )
      throw new Error('Unsupported command execution options.');
    return [parseLiteralCommand(input.command)];
  }
  if (p === 'codex' && tool === 'apply_patch') {
    if (!event.toolCwd) throw new Error('Patch cwd is unavailable.');
    return patchPaths(input.command).map((path) =>
      validateAction({ kind: 'write', target: resolve(path, event.toolCwd!), args: [] })
    );
  }
  throw new Error('Tool is not covered by this runtime adapter.');
}

export type Binding = {
  id: string;
  contractId: string;
  harnessId: string;
  projectId: string;
  worktreeId: string;
  attempt: number;
  provider: Provider;
  sessionHash: string;
  publicKey: string;
  createdAt: string;
};
function key(v: unknown): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9+/]{59}=$/.test(v))
    throw new Error('Invalid Ed25519 public key encoding.');
  return v;
}
export function validateBinding(v: unknown): Binding {
  const o = exactObject(v, [
    'id',
    'contractId',
    'harnessId',
    'projectId',
    'worktreeId',
    'attempt',
    'provider',
    'sessionHash',
    'publicKey',
    'createdAt',
  ]);
  return {
    id: validateId(o.id),
    contractId: validateId(o.contractId),
    harnessId: validateId(o.harnessId),
    projectId: digest(o.projectId),
    worktreeId: digest(o.worktreeId),
    attempt: integer(o.attempt, 1, 100),
    provider: provider(o.provider),
    sessionHash: digest(o.sessionHash),
    publicKey: key(o.publicKey),
    createdAt: instant(o.createdAt),
  };
}
export type ReviewRequest = {
  id: string;
  bindingId: string;
  purpose: 'command' | 'delivery';
  actionHash: string;
  planDigest: string;
  challenge: string;
  createdAt: string;
};
export function validateRequest(v: unknown): ReviewRequest {
  const o = exactObject(v, [
    'id',
    'bindingId',
    'purpose',
    'actionHash',
    'planDigest',
    'challenge',
    'createdAt',
  ]);
  if (o.purpose !== 'command' && o.purpose !== 'delivery')
    throw new Error('Invalid review purpose.');
  return {
    id: validateId(o.id),
    bindingId: validateId(o.bindingId),
    purpose: o.purpose,
    actionHash: digest(o.actionHash),
    planDigest: digest(o.planDigest),
    challenge: digest(o.challenge),
    createdAt: instant(o.createdAt),
  };
}
export type SignedApproval = {
  id: string;
  requestId: string;
  signature: string;
  createdAt: string;
};
export function validateApproval(v: unknown): SignedApproval {
  const o = exactObject(v, ['id', 'requestId', 'signature', 'createdAt']);
  if (typeof o.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(o.signature))
    throw new Error('Invalid Ed25519 signature encoding.');
  return {
    id: validateId(o.id),
    requestId: validateId(o.requestId),
    signature: o.signature,
    createdAt: instant(o.createdAt),
  };
}
type Outcome = 'allow' | 'deny' | 'review' | 'observed' | 'unmatched';
export type RuntimeEvent = {
  id: string;
  bindingId: string;
  at: string;
  event: HookName;
  outcome: Outcome;
  tool: string | null;
  callHash: string | null;
  actionHash: string | null;
  snapshot: string | null;
  requestId: string | null;
  reason: string;
};
export function validateRuntimeEvent(v: unknown): RuntimeEvent {
  const o = exactObject(v, [
    'id',
    'bindingId',
    'at',
    'event',
    'outcome',
    'tool',
    'callHash',
    'actionHash',
    'snapshot',
    'requestId',
    'reason',
  ]);
  const outcome = o.outcome;
  if (
    outcome !== 'allow' &&
    outcome !== 'deny' &&
    outcome !== 'review' &&
    outcome !== 'observed' &&
    outcome !== 'unmatched'
  )
    throw new Error('Invalid runtime verdict.');
  return {
    id: validateId(o.id),
    bindingId: validateId(o.bindingId),
    at: instant(o.at),
    event: hookName(o.event),
    outcome,
    tool: o.tool === null ? null : label(o.tool),
    callHash: o.callHash === null ? null : digest(o.callHash),
    actionHash: o.actionHash === null ? null : digest(o.actionHash),
    snapshot: o.snapshot === null ? null : digest(o.snapshot),
    requestId: o.requestId === null ? null : validateId(o.requestId),
    reason: identifier(o.reason),
  };
}
