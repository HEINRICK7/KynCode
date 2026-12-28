import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { OrcaObservation } from '../../domain/harness/model.js';
const exec = promisify(execFile);
type ProbeStatus = 'responded' | 'unavailable' | 'timeout' | 'failed' | 'invalid_json';
type JsonRecord = Record<string, unknown>;
export function orcaCliName(platform: NodeJS.Platform): string {
  return platform === 'linux' ? 'orca-ide' : 'orca';
}
function object(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}
async function request(
  program: string,
  root: string,
  args: string[]
): Promise<{ status: ProbeStatus; body?: JsonRecord }> {
  try {
    const { stdout } = await exec(program, args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 256000,
      windowsHide: true,
    });
    try {
      const result = object(JSON.parse(stdout));
      if (!result) return { status: 'invalid_json' };
      if (
        result.ok === false ||
        result.success === false ||
        (result.error !== undefined && result.error !== null && result.error !== false)
      )
        return { status: 'failed' };
      return { status: 'responded', body: result };
    } catch {
      return { status: 'invalid_json' };
    }
  } catch (error) {
    const e = error as { code?: unknown; killed?: boolean };
    if (e.code === 'ENOENT') return { status: 'unavailable' };
    if (e.killed) return { status: 'timeout' };
    return { status: 'failed' };
  }
}
export async function probeOrca(root: string) {
  const cli = orcaCliName(process.platform);
  const { status: runtime } = await request(cli, root, ['status', '--json']);
  const worktree =
    runtime === 'responded'
      ? (await request(cli, root, ['worktree', 'show', '--worktree', 'path:' + root, '--json']))
          .status
      : 'not_checked';
  return { cli, runtime, worktree, mode: 'read-only-probe', identityVerified: false };
}
function observedState(value: unknown): OrcaObservation['state'] {
  return value === 'working' || value === 'done' ? value : 'unknown';
}
function normalizeSessionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('orca_session_id:')
    ? trimmed.slice('orca_session_id:'.length)
    : trimmed;
}
function aggregateState(states: readonly OrcaObservation['state'][]): OrcaObservation['state'] {
  if (states.length === 0) return 'unknown';
  if (states.includes('working')) return 'working';
  if (states.every((state) => state === 'done')) return 'done';
  return 'unknown';
}
/** Normalize only known documented fields. Unknown versions/fields remain unknown; no raw JSON is stored. */
export function normalizeOrcaObservation(
  body: JsonRecord,
  expectedSession?: string
): OrcaObservation {
  const unknown: OrcaObservation = {
    state: 'unknown',
    workingMode: 'unknown',
    mainAgentState: 'unknown',
  };
  const result = object(body.result) ?? body;
  const expected = expectedSession !== undefined ? normalizeSessionId(expectedSession) : null;
  const topSession = normalizeSessionId(result.orcaSessionId ?? result.sessionId);
  if (expected !== null && topSession !== null && topSession !== expected) return unknown;

  if (Array.isArray(result.places)) {
    const places = result.places.map(object).filter((place): place is JsonRecord => place !== null);
    const matching = places.filter((place) => {
      const placeSession = normalizeSessionId(place.orcaSessionId ?? place.sessionId);
      if (expected !== null) {
        return placeSession !== null ? placeSession === expected : topSession === expected;
      }
      if (topSession !== null) {
        return placeSession === null || placeSession === topSession;
      }
      return true;
    });
    if (matching.length === 0) return unknown;
    return {
      state: aggregateState(matching.map((place) => observedState(place.state))),
      workingMode: matching.some((place) => place.workingMode === 'monitoring')
        ? 'monitoring'
        : 'unknown',
      mainAgentState: aggregateState(matching.map((place) => observedState(place.mainAgentState))),
    };
  }

  const agent = object(result.agent) ?? result;
  const legacySession = normalizeSessionId(agent.orcaSessionId ?? agent.sessionId ?? agent.session);
  if (expected !== null && legacySession !== null && legacySession !== expected) return unknown;
  return {
    state: observedState(agent.state),
    workingMode: agent.workingMode === 'monitoring' ? 'monitoring' : 'unknown',
    mainAgentState: observedState(agent.mainAgentState),
  };
}
export async function observeOrcaSession(root: string, session: string): Promise<OrcaObservation> {
  if (!/^orca_session_id:[A-Za-z0-9._-]{1,100}$/.test(session))
    throw new Error('Explicit Orca session ID required.');
  const response = await request(orcaCliName(process.platform), root, [
    'agent',
    'show',
    session,
    '--json',
  ]);
  if (response.status !== 'responded' || !response.body)
    throw new Error('Orca observation unavailable: ' + response.status);
  return normalizeOrcaObservation(response.body, session);
}
