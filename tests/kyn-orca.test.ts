import { describe, expect, it } from 'vitest';
import { normalizeOrcaObservation, orcaCliName } from '../src/infrastructure/harness/orca.js';

const sessionId = '5a0ea74e-0e38-4e29-b7b7-08747282b1ad';
const sessionLabel = 'orca_session_id:' + sessionId;
const foreignId = '9f9f9f9f-1111-4222-8333-444444444444';

describe('Orca CLI adapter', () => {
  it('uses orca-ide on Linux, never the GNOME screen reader', () => {
    expect(orcaCliName('linux')).toBe('orca-ide');
    expect(orcaCliName('darwin')).toBe('orca');
  });

  it('normalizes documented legacy states without treating absent fields as done', () => {
    expect(
      normalizeOrcaObservation({
        result: {
          agent: {
            state: 'working',
            workingMode: 'monitoring',
            mainAgentState: 'done',
            transcript: 'must not copy',
          },
        },
      })
    ).toEqual({ state: 'working', workingMode: 'monitoring', mainAgentState: 'done' });
    expect(normalizeOrcaObservation({ result: { unexpected: 'done' } })).toEqual({
      state: 'unknown',
      workingMode: 'unknown',
      mainAgentState: 'unknown',
    });
    expect(normalizeOrcaObservation({ state: 'done' })).toEqual({
      state: 'done',
      workingMode: 'unknown',
      mainAgentState: 'unknown',
    });
    expect(
      normalizeOrcaObservation(
        {
          result: {
            orcaSessionId: foreignId,
            agent: { state: 'done', workingMode: 'unknown', mainAgentState: 'done' },
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'unknown' });
    expect(
      normalizeOrcaObservation(
        {
          result: {
            agent: {
              orcaSessionId: foreignId,
              state: 'done',
              workingMode: 'unknown',
              mainAgentState: 'done',
            },
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'unknown' });
  });

  it('normalizes Orca 1.4.324 result.places[] single-pane payloads without leaking message content', () => {
    const result = normalizeOrcaObservation(
      {
        id: 'req-1',
        ok: true,
        result: {
          orcaSessionId: sessionId,
          kind: 'chat',
          places: [
            {
              orcaSessionId: sessionId,
              kind: 'chat',
              agent: 'codex',
              state: 'done',
              mainAgentState: 'done',
              lastAssistantMessage: 'PRIVATE_TEXT',
            },
          ],
        },
      },
      sessionLabel
    );
    expect(result).toEqual({ state: 'done', workingMode: 'unknown', mainAgentState: 'done' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_TEXT');
  });

  it('returns unknown for empty places[] payloads', () => {
    expect(
      normalizeOrcaObservation(
        {
          ok: true,
          result: { orcaSessionId: sessionId, kind: 'chat', places: [] },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'unknown' });
  });

  it('aggregates multiple places[] conservatively for the observed session', () => {
    expect(
      normalizeOrcaObservation(
        {
          result: {
            orcaSessionId: sessionId,
            places: [
              { orcaSessionId: sessionId, state: 'working', mainAgentState: 'working' },
              { orcaSessionId: sessionId, state: 'done', mainAgentState: 'done' },
            ],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'working', workingMode: 'unknown', mainAgentState: 'working' });

    expect(
      normalizeOrcaObservation(
        {
          result: {
            orcaSessionId: sessionId,
            places: [
              { orcaSessionId: sessionId, state: 'done', mainAgentState: 'done' },
              { orcaSessionId: sessionId, state: 'unknown', mainAgentState: 'done' },
            ],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'done' });

    expect(
      normalizeOrcaObservation(
        {
          result: {
            orcaSessionId: sessionId,
            places: [
              {
                orcaSessionId: sessionId,
                state: 'done',
                workingMode: 'monitoring',
                mainAgentState: 'done',
              },
              { orcaSessionId: sessionId, state: 'done', mainAgentState: 'done' },
            ],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'done', workingMode: 'monitoring', mainAgentState: 'done' });
  });

  it('validates session binding and ignores foreign or unverified places[] entries', () => {
    expect(
      normalizeOrcaObservation(
        {
          result: {
            orcaSessionId: foreignId,
            places: [{ orcaSessionId: foreignId, state: 'done', mainAgentState: 'done' }],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'unknown' });

    expect(
      normalizeOrcaObservation(
        {
          result: {
            places: [
              { orcaSessionId: sessionId, state: 'working', mainAgentState: 'working' },
              { orcaSessionId: foreignId, state: 'done', mainAgentState: 'done' },
            ],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'working', workingMode: 'unknown', mainAgentState: 'working' });

    expect(
      normalizeOrcaObservation(
        {
          result: {
            places: [{ orcaSessionId: foreignId, state: 'done', mainAgentState: 'done' }],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'unknown' });

    expect(
      normalizeOrcaObservation(
        {
          result: {
            places: [{ state: 'done', mainAgentState: 'done' }],
          },
        },
        sessionLabel
      )
    ).toEqual({ state: 'unknown', workingMode: 'unknown', mainAgentState: 'unknown' });
  });
});
