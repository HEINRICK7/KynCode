import { describe, expect, it } from 'vitest';
import { normalizeOrcaObservation, orcaCliName } from '../src/infrastructure/harness/orca.js';
describe('Orca CLI adapter', () => {
  it('uses orca-ide on Linux, never the GNOME screen reader', () => {
    expect(orcaCliName('linux')).toBe('orca-ide');
    expect(orcaCliName('darwin')).toBe('orca');
  });
  it('normalizes documented states without treating absent fields as done', () => {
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
  });
});
