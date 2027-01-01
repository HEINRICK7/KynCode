import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'kyn-integrations-e2e-'));
const project = join(root, 'project');
const fakeHome = join(root, 'home');
const outside = join(root, 'outside');

function run(args, expected = 0, extraEnv = {}) {
  const res = spawnSync(process.execPath, [cli, ...args, '--project', project], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, HOME: fakeHome, PATH: '', ...extraEnv },
  });
  assert.equal(res.status, expected, res.stderr || res.stdout || res.error?.message);
  return res;
}

function json(args, expected = 0, extraEnv = {}) {
  return JSON.parse(run(args, expected, extraEnv).stdout);
}

try {
  mkdirSync(project, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(outside, { recursive: true });

  const gitInit = spawnSync('git', ['-C', project, 'init', '-b', 'main'], { encoding: 'utf8' });
  assert.equal(gitInit.status, 0, gitInit.stderr);

  // Pre-populate custom instructions and hooks that must remain untouched.
  const customHook = '{"hook":"preserve-me"}\n';
  for (const rel of [
    '.codex/hooks.json',
    '.claude/settings.json',
    '.kiro/hooks/orca-agent-status.json',
    '.gemini/config/hooks.json',
  ]) {
    const full = join(fakeHome, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, customHook);
  }
  writeFileSync(join(project, 'AGENTS.md'), '# Project AGENTS\nCustom line.\n');

  // Unmanaged skill conflict in user scope.
  const unmanaged = join(fakeHome, '.agents', 'skills', 'kyncode');
  mkdirSync(unmanaged, { recursive: true });
  writeFileSync(join(unmanaged, 'SKILL.md'), '# Existing unmanaged skill\n');

  // 1. Setup all 4 agents across project + user without adopting unmanaged skill.
  const setup1 = json(['setup', '--scope', 'all']);
  assert.equal(setup1.agents.length, 4);
  assert.ok(setup1.warnings.some((w) => w.includes('unmanaged')));
  assert.equal(readFileSync(join(unmanaged, 'SKILL.md'), 'utf8'), '# Existing unmanaged skill\n');
  assert.ok(readFileSync(join(project, 'AGENTS.md'), 'utf8').startsWith('# Project AGENTS\nCustom line.\n'));
  assert.ok(readFileSync(join(project, '.kiro', 'steering', 'kyncode.md'), 'utf8').includes('inclusion: always'));

  // 2. Doctor detects the unmanaged conflict in --scope all, while --scope project is ready.
  const docProject = json(['doctor', '--scope', 'project']);
  assert.equal(docProject.ready, true);
  const docAllFail = json(['doctor', '--scope', 'all'], 1);
  assert.equal(docAllFail.ready, false);

  // 3. Adopt unmanaged skill cleanly and confirm full idempotency.
  const setup2 = json(['setup', '--scope', 'all', '--adopt-skills']);
  assert.equal(setup2.warnings.length, 0);
  const docAllOk = json(['doctor', '--scope', 'all']);
  assert.equal(docAllOk.ready, true);

  for (const agent of ['codex', 'claude', 'kiro', 'antigravity']) {
    assert.equal(docAllOk.integrations[agent].hooks.status, 'present_preserved');
    assert.equal(docAllOk.integrations[agent].hooks.modifiedByKyncode, false);
    assert.equal(docAllOk.integrations[agent].cli.installed, false);
  }
  for (const rel of [
    '.codex/hooks.json',
    '.claude/settings.json',
    '.kiro/hooks/orca-agent-status.json',
    '.gemini/config/hooks.json',
  ]) {
    assert.equal(readFileSync(join(fakeHome, rel), 'utf8'), customHook);
  }

  // 4. Drift detection on locally edited managed skill.
  writeFileSync(join(project, '.kiro', 'skills', 'kyncode-explorer', 'SKILL.md'), '# Edited\n');
  const docDrift = json(['doctor', '--agents', 'kiro', '--scope', 'project'], 1);
  assert.equal(docDrift.ready, false);
  const setupDrift = json(['setup', '--agents', 'kiro', '--scope', 'project']);
  assert.ok(setupDrift.warnings.some((w) => w.includes('locally modified')));
  assert.equal(
    readFileSync(join(project, '.kiro', 'skills', 'kyncode-explorer', 'SKILL.md'), 'utf8'),
    '# Edited\n'
  );

  // 5. Selective context works with new profiles kiro and antigravity (needs git on PATH).
  for (const profile of ['kiro', 'antigravity']) {
    const packet = json(
      ['prepare', '--task', 'governance policy', '--agent', profile, '--json'],
      0,
      { PATH: process.env.PATH }
    );
    assert.equal(packet.agent, profile);
  }

  // 6. Symlink refusal in a clean second project.
  const symlinkProject = join(root, 'sym');
  mkdirSync(join(symlinkProject, '.agents', 'skills'), { recursive: true });
  symlinkSync(outside, join(symlinkProject, '.agents', 'skills', 'kyncode'), 'dir');
  const symRes = spawnSync(
    process.execPath,
    [cli, 'setup', '--agents', 'antigravity', '--scope', 'project', '--project', symlinkProject],
    { encoding: 'utf8', env: { ...process.env, HOME: fakeHome, PATH: '' } }
  );
  assert.equal(symRes.status, 1);
  assert.match(symRes.stderr, /symlink/i);

  console.log(
    'PASS: official integrations (codex, claude, kiro, antigravity), central skill distribution, hook/custom preservation, drift detection, profiles and symlink refusal.'
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
