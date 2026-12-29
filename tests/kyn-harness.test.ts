import { describe, expect, it } from 'vitest';
import { HarnessService } from '../src/application/harness/service.js';
import {
  replay,
  statusAt,
  validateHarnessEvent,
  type HarnessEvent,
} from '../src/domain/harness/model.js';
const runId = '11111111-1111-4111-8111-111111111111';
const specId = '22222222-2222-4222-8222-222222222222';
const checkpoint = '33333333-3333-4333-8333-333333333333';
const receipt = '44444444-4444-4444-8444-444444444444';
const completion = '55555555-5555-4555-8555-555555555555';
const scope = { projectId: 'a'.repeat(64), worktreeId: 'b'.repeat(64) };
const snapshot = 'c'.repeat(64);
const base = { schemaVersion: 1, id: runId, runId, ...scope };
const start = validateHarnessEvent({
  ...base,
  seq: 1,
  at: '2026-12-28T09:00:00.000Z',
  type: 'started',
  data: {
    specId,
    workflow: 'pix',
    agent: 'codex',
    session: 'session-a',
    maxAttempts: 2,
    timeoutMinutes: 10,
    snapshot,
    checkpointId: null,
  },
});
function event(seq: number, type: string, data: unknown, minute = seq): HarnessEvent {
  return validateHarnessEvent({
    ...base,
    seq,
    type,
    data,
    at: '2026-12-28T09:' + String(minute).padStart(2, '0') + ':00.000Z',
  });
}
describe('Harness lifecycle', () => {
  it('tracks a bounded first attempt and derives expiration without pretending to kill the agent', () => {
    const state = replay([start]);
    expect(state.attempt).toBe(1);
    expect(state.deadlineAt).toBe('2026-12-28T09:10:00.000Z');
    expect(statusAt(state, '2026-12-28T09:09:59.999Z')).toBe('running');
    expect(statusAt(state, '2026-12-28T09:10:00.000Z')).toBe('expired');
  });
  it('resumes with explicit checkpoint, session, new snapshot and bounded attempts', () => {
    const failed = event(2, 'failed', { reason: 'Agent interrupted', checkpointId: null });
    const resumed = event(3, 'resumed', {
      checkpointId: checkpoint,
      session: 'session-b',
      snapshot,
    });
    const state = replay([start, failed, resumed]);
    expect(state).toMatchObject({
      attempt: 2,
      session: 'session-b',
      checkpointId: checkpoint,
      status: 'running',
      deadlineAt: '2026-12-28T09:13:00.000Z',
    });
    expect(() =>
      replay([
        start,
        failed,
        resumed,
        event(4, 'failed', { reason: 'again', checkpointId: null }),
        event(5, 'resumed', { checkpointId: checkpoint, session: 'session-c', snapshot }),
      ])
    ).toThrow(/attempt/i);
  });
  it('requires a recoverable state, rejects completion after deadline and prevents terminal mutation', () => {
    const data = { qualityRunId: receipt, completionId: completion, snapshot };
    expect(() =>
      replay([start, event(2, 'resumed', { checkpointId: checkpoint, session: 'b', snapshot })])
    ).toThrow(/running/i);
    expect(() => replay([start, event(2, 'completed', data, 11)])).toThrow(/expired/i);
    const done = event(2, 'completed', data);
    expect(replay([start, done]).status).toBe('completed');
    expect(() => replay([start, done, event(3, 'cancelled', { reason: 'late' })])).toThrow(
      /terminal/i
    );
  });
  it('permits manual recovery of an expired attempt only with an explicit checkpoint', () => {
    const state = replay([
      start,
      event(2, 'resumed', { checkpointId: checkpoint, session: 'recovery', snapshot }, 11),
    ]);
    expect(state.status).toBe('running');
    expect(state.attempt).toBe(2);
    expect(() =>
      event(2, 'resumed', { checkpointId: null, session: 'recovery', snapshot })
    ).toThrow();
  });
  it('rejects malformed histories and unsafe values', () => {
    expect(() => replay([start, event(3, 'cancelled', { reason: 'gap' })])).toThrow(/sequence/i);
    expect(() =>
      replay([start, { ...event(2, 'cancelled', { reason: 'other' }), worktreeId: 'd'.repeat(64) }])
    ).toThrow(/scope/i);
    expect(() =>
      event(2, 'failed', { reason: 'api_key=abcdefghijklmnop', checkpointId: null })
    ).toThrow(/credential/i);
    expect(() => event(2, 'paused', { reason: 'pause', checkpointId: null })).toThrow();
    expect(() =>
      validateHarnessEvent({ ...start, data: { ...start.data, maxAttempts: 0 } })
    ).toThrow();
    expect(validateHarnessEvent({ ...start, data: { ...start.data, agent: 'kiro' } }).type).toBe(
      'started'
    );
    expect(
      validateHarnessEvent({ ...start, data: { ...start.data, agent: 'antigravity' } }).type
    ).toBe('started');
  });
});

describe('Orca observations are evidence, not completion', () => {
  it('records only the current explicit Orca session, leaving attempt state unchanged', () => {
    const session = 'orca_session_id:session-123';
    const orcaStart = validateHarnessEvent({ ...start, data: { ...start.data, session } });
    const observed = event(2, 'observed', {
      session,
      state: 'working',
      workingMode: 'monitoring',
      mainAgentState: 'done',
    });
    const state = replay([orcaStart, observed]);
    expect(state.status).toBe('running');
    expect(state.lastObservation).toMatchObject({ state: 'working', mainAgentState: 'done' });
    expect(() => replay([start, observed])).toThrow(/session/i);
    const later = event(
      3,
      'observed',
      { session, state: 'done', workingMode: 'unknown', mainAgentState: 'done' },
      11
    );
    expect(statusAt(replay([orcaStart, observed, later]), later.at)).toBe('expired');
  });

  it('never treats Orca done observation as delivery approval in HarnessService.finish', async () => {
    const session = 'orca_session_id:5a0ea74e-0e38-4e29-b7b7-08747282b1ad';
    const events: HarnessEvent[] = [];
    let seq = 0;
    const service = new HarnessService(
      {
        list: async () => [...events],
        append: async (entry) => {
          events.push(entry);
        },
      },
      scope,
      {
        plan: async () => {
          throw new Error('not used');
        },
        status: async () =>
          ({
            spec: {
              id: specId,
              projectId: scope.projectId,
              workflow: 'pix',
            },
            state: 'planned',
            run: null,
            completion: null,
          }) as Awaited<ReturnType<ConstructorParameters<typeof HarnessService>[2]['status']>>,
      },
      {
        show: async () => {
          throw new Error('not used');
        },
      },
      () => runId,
      (id, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      () => '2026-12-28T09:0' + String(Math.min(9, ++seq)) + ':00.000Z'
    );
    events.push(
      validateHarnessEvent({
        schemaVersion: 1,
        id: '00000000-0000-4000-8000-000000000001',
        runId,
        seq: 1,
        at: '2026-12-28T09:00:00.000Z',
        ...scope,
        type: 'started',
        data: {
          specId,
          workflow: 'pix',
          agent: 'orca',
          session,
          maxAttempts: 2,
          timeoutMinutes: 60,
          snapshot,
          checkpointId: null,
        },
      })
    );
    const observed = await service.observe(runId, async () => ({
      state: 'done',
      workingMode: 'unknown',
      mainAgentState: 'done',
    }));
    expect(observed.status).toBe('running');
    expect(observed.lastObservation).toMatchObject({ state: 'done', mainAgentState: 'done' });
    await expect(service.finish(runId, receipt)).rejects.toThrow(/completed specification/i);
  });
});
