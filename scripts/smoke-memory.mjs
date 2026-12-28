import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const testRoot = mkdtempSync(join(tmpdir(), 'kyn-memory-cli-'));
const project = join(testRoot, 'project');
const worker = join(testRoot, 'worker');

function run(command, args, options = {}, expected = 0) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 15000, ...options });
  assert.equal(result.status, expected, result.stderr || result.error?.message);
  return result;
}
function git(...args) {
  return run('git', ['-C', project, ...args]).stdout.trim();
}
function kyn(dir, args, input, expected = 0) {
  return run(process.execPath, [cli, ...args, '--project', dir], {
    ...(input === undefined ? {} : { input: JSON.stringify(input) }),
  }, expected);
}

try {
  mkdirSync(project);
  git('init', '-b', 'main');
  kyn(project, ['setup']);
  git('add', '.kyncode/governance.md', 'AGENTS.md', 'CLAUDE.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'governance');
  git('worktree', 'add', '-b', 'worker', worker);
  const draft = {
    workflow: 'pix', agent: 'codex', session: 'first', objective: 'Deduplicar eventos',
    status: 'ready', decisions: ['Preservar contrato'], completed: ['Reproduzir falha'],
    filesChanged: ['src/domain/pix.ts'], checks: [{ name: 'unit tests', status: 'not_run', evidence: 'Pendente' }],
    blockers: [], nextAction: 'Escrever teste RED',
  };
  const first = JSON.parse(kyn(project, ['handoff', '--input', '-'], draft).stdout);
  const packet = JSON.parse(kyn(worker, ['resume', 'pix']).stdout);
  assert.equal(packet.checkpoint.id, first.id);
  assert.equal(packet.checkpoint.nextAction, draft.nextAction);
  assert.notEqual(packet.destination.worktreeId, packet.checkpoint.scope.worktreeId);
  assert.equal(packet.destination.projectId, packet.checkpoint.scope.projectId);
  assert.ok(packet.warnings.some(warning => warning.includes('different worktrees')));
  assert.equal(packet.context.documents[0].path, '.kyncode/governance.md');
  const continuation = { ...draft, agent: 'claude', session: 'second', parentId: first.id, nextAction: 'Implementar o caso de uso' };
  const second = JSON.parse(kyn(worker, ['handoff', '--input', '-'], continuation).stdout);
  const heads = JSON.parse(kyn(project, ['memory', 'list', '--workflow', 'pix']).stdout);
  assert.deepEqual(heads.filter(item => item.head).map(item => item.id), [second.id]);
  assert.equal(JSON.parse(kyn(project, ['memory', 'show', first.id]).stdout).id, first.id);
  const third = JSON.parse(kyn(project, ['handoff', '--input', '-'], { ...continuation, agent: 'opencode', session: 'third' }).stdout);
  assert.notEqual(second.id, third.id);
  const ambiguous = kyn(worker, ['resume', 'pix'], undefined, 1);
  assert.match(ambiguous.stderr, /multiple heads/);
  assert.equal(JSON.parse(kyn(worker, ['resume', 'pix', '--checkpoint', second.id]).stdout).checkpoint.id, second.id);
  const tooSmall = kyn(worker, ['resume', 'pix', '--checkpoint', second.id, '--max-chars', '1'], undefined, 1);
  assert.match(tooSmall.stderr, /budget/i);
  const rejected = kyn(project, ['checkpoint', '--input', '-'], { ...draft, workflow: 'secret-test', objective: 'API_KEY=sk-example-secret-long-value' }, 1);
  assert.match(rejected.stderr, /credential/i);
  assert.ok(!rejected.stderr.includes('sk-example-secret-long-value'));
  assert.equal(git('status', '--porcelain'), '');
  console.log('PASS: independent CLI processes, 2 Git worktrees, handoff, resume, lineage conflict, budget, credentials and clean Git status.');
} finally {
  rmSync(testRoot, { recursive: true, force: true });
}
