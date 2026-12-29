// Execution records describe an externally managed agent; they do not grant permissions.
import { validateId, validateWorkflow } from '../memory/checkpoint.js';
import { assertContextText } from '../context/retrieval.js';

type Agent = 'generic' | 'codex' | 'claude' | 'kiro' | 'antigravity' | 'opencode' | 'orca';
type Status = 'running' | 'paused' | 'failed' | 'completed' | 'cancelled';
type Start = {
  specId: string;
  workflow: string;
  agent: Agent;
  session: string;
  maxAttempts: number;
  timeoutMinutes: number;
  snapshot: string;
  checkpointId: string | null;
};
export interface OrcaObservation {
  state: 'working' | 'done' | 'unknown';
  workingMode: 'monitoring' | 'unknown';
  mainAgentState: 'working' | 'done' | 'unknown';
}
type EventData =
  | { type: 'started'; data: Start }
  | { type: 'paused' | 'failed'; data: { reason: string; checkpointId: string | null } }
  | { type: 'resumed'; data: { session: string; snapshot: string; checkpointId: string } }
  | { type: 'completed'; data: { qualityRunId: string; completionId: string; snapshot: string } }
  | { type: 'observed'; data: OrcaObservation & { session: string } }
  | { type: 'cancelled'; data: { reason: string } };
export type HarnessAction = EventData;
export type HarnessEvent = {
  schemaVersion: 1;
  id: string;
  runId: string;
  seq: number;
  at: string;
  projectId: string;
  worktreeId: string;
} & EventData;
export interface HarnessState {
  runId: string;
  projectId: string;
  worktreeId: string;
  specId: string;
  workflow: string;
  agent: Agent;
  session: string;
  maxAttempts: number;
  timeoutMinutes: number;
  attempt: number;
  attemptStartedAt: string;
  deadlineAt: string;
  attemptSnapshot: string;
  checkpointId: string | null;
  status: Status;
  seq: number;
  lastEventAt: string;
  reason: string | null;
  lastObservation: (OrcaObservation & { session: string; at: string }) | null;
  completion: { qualityRunId: string; completionId: string; snapshot: string } | null;
}

function object(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid harness event object.');
  const result = value as Record<string, unknown>;
  if (
    Object.keys(result).length !== keys.length ||
    Object.keys(result).some((k) => !keys.includes(k))
  )
    throw new Error('Invalid harness event fields.');
  return result;
}
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    throw new Error('Invalid harness scope or snapshot digest.');
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new Error('Invalid harness limit or sequence.');
  return value;
}
function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\r\n\t]/.test(value))
    throw new Error('Invalid harness metadata; use short, single-line text.');
  assertContextText(value);
  return value.trim();
}
function session(value: unknown): string {
  const result = text(value, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(result)) throw new Error('Invalid session label.');
  return result;
}
function timestamp(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    throw new Error('Invalid harness event timestamp.');
  return value;
}
function optionalId(value: unknown): string | null {
  return value === null ? null : validateId(value);
}
function agent(value: unknown): Agent {
  if (
    typeof value !== 'string' ||
    !['generic', 'codex', 'claude', 'kiro', 'antigravity', 'opencode', 'orca'].includes(value)
  )
    throw new Error('Unknown agent profile.');
  return value as Agent;
}
export function validateHarnessEvent(input: unknown): HarnessEvent {
  const v = object(input, [
    'schemaVersion',
    'id',
    'runId',
    'seq',
    'at',
    'projectId',
    'worktreeId',
    'type',
    'data',
  ]);
  if (v.schemaVersion !== 1) throw new Error('Unsupported harness schema.');
  const base = {
    schemaVersion: 1 as const,
    id: validateId(v.id),
    runId: validateId(v.runId),
    seq: integer(v.seq, 1, 2000),
    at: timestamp(v.at),
    projectId: digest(v.projectId),
    worktreeId: digest(v.worktreeId),
  };
  switch (v.type) {
    case 'started': {
      const d = object(v.data, [
        'specId',
        'workflow',
        'agent',
        'session',
        'maxAttempts',
        'timeoutMinutes',
        'snapshot',
        'checkpointId',
      ]);
      return {
        ...base,
        type: v.type,
        data: {
          specId: validateId(d.specId),
          workflow: validateWorkflow(d.workflow),
          agent: agent(d.agent),
          session: session(d.session),
          maxAttempts: integer(d.maxAttempts, 1, 10),
          timeoutMinutes: integer(d.timeoutMinutes, 1, 1440),
          snapshot: digest(d.snapshot),
          checkpointId: optionalId(d.checkpointId),
        },
      };
    }
    case 'paused':
    case 'failed': {
      const d = object(v.data, ['reason', 'checkpointId']);
      return {
        ...base,
        type: v.type,
        data: {
          reason: text(d.reason, 300),
          checkpointId:
            v.type === 'paused' ? validateId(d.checkpointId) : optionalId(d.checkpointId),
        },
      };
    }
    case 'resumed': {
      const d = object(v.data, ['session', 'snapshot', 'checkpointId']);
      return {
        ...base,
        type: v.type,
        data: {
          session: session(d.session),
          snapshot: digest(d.snapshot),
          checkpointId: validateId(d.checkpointId),
        },
      };
    }
    case 'completed': {
      const d = object(v.data, ['qualityRunId', 'completionId', 'snapshot']);
      return {
        ...base,
        type: v.type,
        data: {
          qualityRunId: validateId(d.qualityRunId),
          completionId: validateId(d.completionId),
          snapshot: digest(d.snapshot),
        },
      };
    }
    case 'observed': {
      const d = object(v.data, ['session', 'state', 'workingMode', 'mainAgentState']);
      if (
        typeof d.state !== 'string' ||
        !['working', 'done', 'unknown'].includes(d.state) ||
        typeof d.workingMode !== 'string' ||
        !['monitoring', 'unknown'].includes(d.workingMode) ||
        typeof d.mainAgentState !== 'string' ||
        !['working', 'done', 'unknown'].includes(d.mainAgentState)
      )
        throw new Error('Invalid Orca observation.');
      return {
        ...base,
        type: v.type,
        data: {
          session: session(d.session),
          state: d.state as OrcaObservation['state'],
          workingMode: d.workingMode as OrcaObservation['workingMode'],
          mainAgentState: d.mainAgentState as OrcaObservation['mainAgentState'],
        },
      };
    }
    case 'cancelled': {
      const d = object(v.data, ['reason']);
      return { ...base, type: v.type, data: { reason: text(d.reason, 300) } };
    }
    default:
      throw new Error('Unknown harness event.');
  }
}
function deadline(at: string, minutes: number): string {
  return new Date(Date.parse(at) + minutes * 60000).toISOString();
}
export function statusAt(state: HarnessState, now: string): Status | 'expired' {
  return state.status === 'running' && timestamp(now) >= state.deadlineAt
    ? 'expired'
    : state.status;
}
export function replay(events: readonly HarnessEvent[]): HarnessState {
  const first = events[0];
  if (!first || first.type !== 'started' || first.seq !== 1)
    throw new Error('Harness history must start at sequence 1.');
  let state: HarnessState = {
    runId: first.runId,
    projectId: first.projectId,
    worktreeId: first.worktreeId,
    specId: first.data.specId,
    workflow: first.data.workflow,
    agent: first.data.agent,
    session: first.data.session,
    maxAttempts: first.data.maxAttempts,
    timeoutMinutes: first.data.timeoutMinutes,
    attempt: 1,
    attemptStartedAt: first.at,
    deadlineAt: deadline(first.at, first.data.timeoutMinutes),
    attemptSnapshot: first.data.snapshot,
    checkpointId: first.data.checkpointId,
    status: 'running',
    seq: 1,
    lastEventAt: first.at,
    reason: null,
    completion: null,
    lastObservation: null,
  };
  for (const event of events.slice(1)) {
    if (event.seq !== state.seq + 1 || event.type === 'started' || event.at < state.lastEventAt)
      throw new Error('Invalid harness event sequence or time.');
    if (
      event.runId !== state.runId ||
      event.projectId !== state.projectId ||
      event.worktreeId !== state.worktreeId
    )
      throw new Error('Invalid harness event scope.');
    const status = statusAt(state, event.at);
    if (status === 'completed' || status === 'cancelled') throw new Error('Harness is terminal.');
    state = { ...state, seq: event.seq, lastEventAt: event.at };
    if (event.type === 'resumed') {
      if (status === 'running')
        throw new Error('Cannot resume a running attempt; pause or fail it first.');
      if (state.attempt >= state.maxAttempts) throw new Error('Harness attempt limit reached.');
      state = {
        ...state,
        status: 'running',
        attempt: state.attempt + 1,
        session: event.data.session,
        checkpointId: event.data.checkpointId,
        attemptSnapshot: event.data.snapshot,
        attemptStartedAt: event.at,
        deadlineAt: deadline(event.at, state.timeoutMinutes),
        reason: null,
        lastObservation: null,
      };
    } else if (event.type === 'observed') {
      if (
        (status !== 'running' && status !== 'expired') ||
        event.data.session !== state.session ||
        !/^orca_session_id:[A-Za-z0-9._-]+$/.test(state.session)
      )
        throw new Error('Orca observation requires the registered active or expired session.');
      state = { ...state, lastObservation: { ...event.data, at: event.at } };
    } else if (event.type === 'cancelled') {
      state = { ...state, status: 'cancelled', reason: event.data.reason };
    } else {
      if (status !== 'running')
        throw new Error('Cannot record ' + event.type + ' on ' + status + ' attempt.');
      if (event.type === 'completed') {
        state = { ...state, status: 'completed', completion: event.data, reason: null };
      } else {
        state = {
          ...state,
          status: event.type,
          reason: event.data.reason,
          checkpointId: event.data.checkpointId ?? state.checkpointId,
        };
      }
    }
  }
  return state;
}
