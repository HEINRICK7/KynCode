import { describe, it, expect } from 'vitest';
import { decide, validatePolicy } from '../src/domain/control/model.js';
import { parseHook, proposedActions, parseLiteralCommand } from '../src/domain/runtime/model.js';

const root = '/repo';
const resolve = (path: string, cwd: string) => {
  const p = path.startsWith('/') ? path : cwd + '/' + path;
  if (!p.startsWith(root + '/') || p.includes('/../')) throw new Error('outside');
  return p.slice(root.length + 1);
};
function event(tool_name: string, tool_input: unknown, extra: Record<string, unknown> = {}) {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'native-001',
    cwd: root,
    tool_name,
    tool_input,
    tool_use_id: 'call-001',
    ...extra,
  };
}
describe('runtime hooks', () => {
  it('protects provider hook configurations even in an allowed write scope', () => {
    const policy = validatePolicy({
      reads: [],
      writes: ['.claude/**', '.codex/**', '.kyncode/**', 'CLAUDE.md'],
      deny: [],
      commands: [],
      tools: [],
      tokenLimit: null,
      costLimitMicros: null,
      designReview: false,
    });
    for (const target of [
      '.claude/settings.local.json',
      '.codex/hooks.json',
      '.kyncode/runtime.json',
      'CLAUDE.md',
    ])
      expect(decide(policy, { kind: 'write', target, args: [] })).toBe('deny');
  });
  it('accepts only explicit literal command grammar', () => {
    expect(parseLiteralCommand('npm run test:run')).toEqual({
      kind: 'command',
      target: 'npm',
      args: ['run', 'test:run'],
    });
    for (const command of [
      'npm test && curl example.com',
      'npm test > log',
      'npm $(whoami)',
      'npm test\nls',
      'bash -i',
      'npm "test"',
      'npm test;ls',
    ])
      expect(() => parseLiteralCommand(command)).toThrow();
  });
  it('maps Claude file actions without persisting content', () => {
    const raw = event('Write', {
      file_path: '/repo/src/a.ts',
      content: 'secret-containing file body',
    });
    expect(proposedActions('claude', parseHook(raw), root, resolve)).toEqual([
      { kind: 'write', target: 'src/a.ts', args: [] },
    ]);
    expect(() =>
      proposedActions(
        'claude',
        parseHook(event('Read', { file_path: '/etc/passwd' })),
        root,
        resolve
      )
    ).toThrow();
    expect(() =>
      proposedActions('claude', parseHook(event('Glob', { pattern: '**' })), root, resolve)
    ).toThrow();
  });
  it('rejects remote, child agent, background and ambiguous Codex command cwd', () => {
    expect(() =>
      proposedActions('codex', parseHook(event('Bash', { command: 'npm test' })), root, resolve)
    ).toThrow();
    expect(() =>
      proposedActions(
        'codex',
        parseHook(
          event('Bash', { command: 'npm test' }, { tool_cwd: root, tool_target_is_remote: true })
        ),
        root,
        resolve
      )
    ).toThrow();
    expect(() =>
      proposedActions(
        'claude',
        parseHook(event('Bash', { command: 'npm test', run_in_background: true })),
        root,
        resolve
      )
    ).toThrow();
    expect(() =>
      proposedActions(
        'codex',
        parseHook(
          event('Bash', { command: 'npm test' }, { tool_cwd: root, subagent: { id: 'x' } })
        ),
        root,
        resolve
      )
    ).toThrow();
  });
  it('extracts every file in an explicit Codex patch, including rename destinations', () => {
    const patch =
      '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** Move to: src/b.ts\n*** Add File: src/c.ts\n+hello\n*** End Patch\n';
    expect(
      proposedActions(
        'codex',
        parseHook(event('apply_patch', { command: patch }, { tool_cwd: root })),
        root,
        resolve
      ).map((a) => a.target)
    ).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(() =>
      proposedActions(
        'codex',
        parseHook(
          event(
            'apply_patch',
            { command: patch.replace('src/c.ts', '/outside/c.ts') },
            { tool_cwd: root }
          )
        ),
        root,
        resolve
      )
    ).toThrow();
  });
});
