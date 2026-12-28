import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'kyn-intelligence-cli-'));
const projectA = join(root, 'project-a');
const workerA = join(root, 'worker-a');
const projectB = join(root, 'project-b');
const vault = join(root, 'vault');

function run(command, args, options = {}, expected = 0) {
  const res = spawnSync(command, args, { encoding: 'utf8', timeout: 30000, ...options });
  assert.equal(res.status, expected, res.stderr || res.error?.message || res.stdout);
  return res;
}
function git(dir, ...args) {
  return run('git', ['-C', dir, ...args]).stdout.trim();
}
function kyn(dir, args, input, expected = 0) {
  return run(
    process.execPath,
    [cli, ...args, '--project', dir],
    input === undefined ? {} : { input: JSON.stringify(input) },
    expected
  );
}
function json(dir, args, input, expected = 0) {
  return JSON.parse(kyn(dir, args, input, expected).stdout);
}
function runGate(dir, specId, expected) {
  const plan = json(dir, ['quality', 'plan', specId]);
  return json(dir, ['quality', 'run', specId, '--approve', plan.approvalDigest], undefined, expected);
}

try {
  mkdirSync(projectA);
  mkdirSync(projectB);
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '.obsidian', 'app.json'), '{}');

  for (const dir of [projectA, projectB]) {
    git(dir, 'init', '-b', 'main');
    kyn(dir, ['setup']);
    writeFileSync(join(dir, 'state.txt'), 'bad');
    writeFileSync(
      join(dir, 'gate.mjs'),
      'import {readFileSync} from "node:fs"; console.log("PRIVATE_LOG_CANARY"); process.exit(readFileSync("state.txt","utf8")==="good"?0:7);'
    );
    writeFileSync(
      join(dir, '.kyncode', 'quality.json'),
      JSON.stringify({
        schemaVersion: 1,
        gates: [{ id: 'tests', kind: 'command', program: 'node', args: ['gate.mjs'], timeoutMs: 3000 }],
      })
    );
    git(dir, 'add', '.');
    git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'init');
  }
  git(projectA, 'worktree', 'add', '-b', 'worker-a', workerA);
  const policyBefore = readFileSync(join(projectA, '.kyncode', 'governance.md'), 'utf8');

  // Initialize isolated project namespaces in the shared Obsidian vault.
  const initA = json(projectA, ['knowledge', 'init', '--vault', vault, '--namespace', 'intel-a']);
  const initB = json(projectB, ['knowledge', 'init', '--vault', vault, '--namespace', 'intel-b']);

  // Seed private note in project A to verify it never leaks into correlation, audit, metrics, or advice.
  writeFileSync(
    join(initA.corpusRoot, 'licoes', 'private-secret.md'),
    '---\nvisibility: private\nstatus: accepted\n---\n# CONFIDENTIAL_PRIVATE_NOTE\npix retry secret.\n'
  );
  // Seed manual accepted note without receipt using a numeric-only SHA-256 digest (000...000).
  writeFileSync(
    join(initA.corpusRoot, 'decisoes', 'manual-accepted.md'),
    '---\nstatus: accepted\nprovenance:\n  - kind: git\n    path: state.txt\n    digest: ' +
      '0'.repeat(64) +
      '\n---\n# Manual accepted without receipt\npix retry.\n'
  );

  // Initialize shared project trust authority and enroll reviewers for BOTH Knowledge and Learning.
  const authority = generateKeyPairSync('ed25519');
  const rogueAuthority = generateKeyPairSync('ed25519');
  const reviewer = generateKeyPairSync('ed25519');
  const authPubFile = join(root, 'authority.pub.pem');
  const authSigFile = join(root, 'enroll.sig');
  const anchorFile = join(root, 'head-anchor.json');
  const anchorSigFile = join(root, 'head-anchor.sig');
  const pubFile = join(root, 'reviewer.pub.pem');
  const sigFile = join(root, 'review.sig');
  writeFileSync(authPubFile, authority.publicKey.export({ format: 'pem', type: 'spki' }));
  writeFileSync(pubFile, reviewer.publicKey.export({ format: 'pem', type: 'spki' }));
  json(projectA, ['knowledge', 'authority', 'init', '--public-key', authPubFile, '--write-policy']);

  const kEnrollCh = json(projectA, [
    'knowledge',
    'reviewer',
    'challenge',
    '--reviewer',
    'human:lead',
    '--public-key',
    pubFile,
    '--json',
  ]);
  writeFileSync(authSigFile, sign(null, Buffer.from(kEnrollCh.challenge, 'utf8'), authority.privateKey));
  json(projectA, [
    'knowledge',
    'reviewer',
    'add',
    '--reviewer',
    'human:lead',
    '--public-key',
    pubFile,
    '--authority-signature',
    authSigFile,
  ]);

  // Verify Learning Engine reuses the exact same trust authority and refuses rogue signatures.
  const lEnrollCh = json(projectA, [
    'learning',
    'reviewer',
    'challenge',
    '--reviewer',
    'human:lead',
    '--public-key',
    pubFile,
    '--json',
  ]);
  writeFileSync(
    authSigFile,
    sign(null, Buffer.from(lEnrollCh.challenge, 'utf8'), rogueAuthority.privateKey)
  );
  assert.match(
    kyn(
      projectA,
      [
        'learning',
        'reviewer',
        'add',
        '--reviewer',
        'human:lead',
        '--public-key',
        pubFile,
        '--authority-signature',
        authSigFile,
      ],
      undefined,
      1
    ).stderr,
    /invalid project trust authority/i
  );
  writeFileSync(authSigFile, sign(null, Buffer.from(lEnrollCh.challenge, 'utf8'), authority.privateKey));
  json(projectA, [
    'learning',
    'reviewer',
    'add',
    '--reviewer',
    'human:lead',
    '--public-key',
    pubFile,
    '--authority-signature',
    authSigFile,
  ]);

  // Delivery 1 in projectA: failing gate + harness failure + checkpoint resume.
  const spec1 = json(projectA, ['spec', 'create', '--input', '-'], {
    workflow: 'pix-retry',
    title: 'Pix Retry D1',
    objective: 'Fix recurring retry bug (delivery 1)',
    criteria: [{ id: 'tests', description: 'Pass gate', gates: ['tests'] }],
  });
  const h1 = json(projectA, [
    'harness',
    'start',
    '--spec',
    spec1.id,
    '--agent',
    'codex',
    '--session',
    'sess-d1',
    '--max-attempts',
    '3',
  ]);
  const f1 = runGate(projectA, spec1.id, 1);
  json(projectA, ['harness', 'fail', h1.runId, '--reason', 'PRIVATE_HARNESS_REASON']);
  const cp1 = json(projectA, ['checkpoint', '--input', '-'], {
    workflow: 'pix-retry',
    agent: 'codex',
    session: 'sess-d1',
    objective: 'Retry check',
    status: 'ready',
    decisions: [],
    completed: [],
    filesChanged: [],
    checks: [],
    blockers: [],
    nextAction: 'Fix retry',
  });
  json(projectA, [
    'harness',
    'resume',
    h1.runId,
    '--session',
    'sess-d1-b',
    '--checkpoint',
    cp1.id,
    '--confirm-stopped',
  ]);

  // Delivery 2 in workerA: second failing gate across a separate delivery and worktree.
  const spec2 = json(workerA, ['spec', 'create', '--input', '-'], {
    workflow: 'pix-retry',
    title: 'Pix Retry D2',
    objective: 'Fix recurring retry bug (delivery 2)',
    criteria: [{ id: 'tests', description: 'Pass gate', gates: ['tests'] }],
  });
  const h2 = json(workerA, [
    'harness',
    'start',
    '--spec',
    spec2.id,
    '--agent',
    'codex',
    '--session',
    'sess-d2',
    '--max-attempts',
    '3',
  ]);
  const f2 = runGate(workerA, spec2.id, 1);

  // Correlate & metrics across workerA spanning both deliveries and worktrees.
  const corr = json(workerA, ['learning', 'correlate', '--workflow', 'pix-retry']);
  assert.ok(!JSON.stringify(corr).includes('PRIVATE_'));
  assert.ok(!JSON.stringify(corr).includes('CONFIDENTIAL_PRIVATE_NOTE'));
  const gatePattern = corr.patterns.find((p) => p.kind === 'recurring_gate_failure');
  assert.ok(gatePattern);
  assert.deepEqual(gatePattern.evidenceIds, [f1.id, f2.id].sort());
  assert.equal(gatePattern.correlated.specIds.length, 2);
  assert.equal(gatePattern.correlated.worktreeIds.length, 2);
  assert.equal(corr.metrics.coverage.privateNotesOmitted, 1);
  assert.equal(corr.policyChanged, false);

  // Promote pattern to unreviewed Obsidian proposal; repeat promote deduplicates.
  const promoted = json(workerA, ['learning', 'promote', gatePattern.patternId, '--workflow', 'pix-retry']);
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.deduplicated, false);
  assert.equal(promoted.reviewStatus, 'unreviewed');
  assert.equal(promoted.policyChanged, false);
  const noteFile = join(initA.corpusRoot, promoted.proposal.path);
  const initialNote = readFileSync(noteFile, 'utf8');
  assert.ok(initialNote.includes('status: proposed'));

  const dedup = json(projectA, ['learning', 'promote', gatePattern.patternId, '--workflow', 'pix-retry']);
  assert.equal(dedup.promoted, false);
  assert.equal(dedup.deduplicated, true);
  assert.equal(dedup.reviewStatus, 'unreviewed');

  // Agent cannot self-approve promoted proposal; independent Ed25519 v2 human approval succeeds.
  assert.match(
    kyn(
      projectA,
      [
        'knowledge',
        'review-challenge',
        promoted.proposal.path,
        '--decision',
        'approve',
        '--digest',
        promoted.proposal.contentDigest,
        '--reviewer',
        'agent:kyncode-intelligence',
        '--note',
        'Self approval attempt',
      ],
      undefined,
      1
    ).stderr,
    /self-approval|agent/i
  );

  const ch = json(projectA, [
    'knowledge',
    'review-challenge',
    promoted.proposal.path,
    '--decision',
    'approve',
    '--digest',
    promoted.proposal.contentDigest,
    '--reviewer',
    'human:lead',
    '--note',
    'Verified against gate receipts',
    '--json',
  ]);
  writeFileSync(sigFile, sign(null, Buffer.from(ch.challenge, 'utf8'), reviewer.privateKey));
  json(projectA, [
    'knowledge',
    'review',
    promoted.proposal.path,
    '--decision',
    'approve',
    '--digest',
    promoted.proposal.contentDigest,
    '--reviewer',
    'human:lead',
    '--signature',
    sigFile,
    '--note',
    ch.note,
    '--recorded-at',
    ch.recordedAt,
  ]);

  // Authority-signed chain-head anchor verifies cleanly.
  const headCh = json(projectA, ['knowledge', 'head', 'challenge', '--json']);
  writeFileSync(
    anchorSigFile,
    sign(null, Buffer.from(headCh.challenge, 'utf8'), authority.privateKey)
  );
  json(projectA, [
    'knowledge',
    'head',
    'anchor',
    '--signature',
    anchorSigFile,
    '--anchored-at',
    headCh.anchoredAt,
    '--out',
    anchorFile,
    '--pin',
  ]);
  assert.equal(
    json(projectA, ['knowledge', 'head', 'verify', '--anchor', anchorFile]).verified,
    true
  );

  // Repeating promote after approval still deduplicates and reports current reviewStatus.
  const dedupApproved = json(projectA, [
    'learning',
    'promote',
    gatePattern.patternId,
    '--workflow',
    'pix-retry',
  ]);
  assert.equal(dedupApproved.promoted, false);
  assert.equal(dedupApproved.deduplicated, true);
  assert.equal(dedupApproved.reviewStatus, 'approved');

  // Delivery 2 in workerA: preventive advise + opt-in prepare include approved guidance, never private notes.
  const advice = json(workerA, [
    'learning',
    'advise',
    '--task',
    'fix pix retry recurring gate failure',
    '--workflow',
    'pix-retry',
    '--max-chars',
    '8000',
  ]);
  assert.ok(advice.approvedGuidance.some((g) => g.path === promoted.proposal.path));
  assert.ok(!JSON.stringify(advice).includes('CONFIDENTIAL_PRIVATE_NOTE'));
  assert.ok(advice.budget.responseChars <= 8000);
  assert.equal(advice.budget.budgetScope, 'full-json-response');
  assert.equal(advice.policyChanged, false);

  const prep = json(workerA, [
    'prepare',
    '--task',
    'pix retry recurring gate',
    '--include-knowledge',
    '--json',
  ]);
  assert.equal(prep.knowledge.enabled, true);
  assert.ok(prep.knowledge.included >= 1);
  assert.ok(prep.prompt.includes(promoted.proposal.noteId));

  // Complete both deliveries across projectA and workerA after fix.
  writeFileSync(join(projectA, 'state.txt'), 'good');
  const pass1 = runGate(projectA, spec1.id, 0);
  json(projectA, ['spec', 'finish', spec1.id, '--run', pass1.id]);
  json(projectA, ['harness', 'finish', h1.runId, '--run', pass1.id]);

  writeFileSync(join(workerA, 'state.txt'), 'good');
  const pass2 = runGate(workerA, spec2.id, 0);
  json(workerA, ['spec', 'finish', spec2.id, '--run', pass2.id]);
  json(workerA, ['harness', 'finish', h2.runId, '--run', pass2.id]);

  // Project B remains completely isolated from Project A's knowledge and promotions.
  const corrB = json(projectB, ['learning', 'correlate']);
  assert.equal(corrB.patterns.length, 0);
  assert.equal(corrB.metrics.coverage.approvedNotes, 0);
  assert.ok(!JSON.stringify(corrB).includes(promoted.proposal.noteId));

  // External Obsidian edit triggers stale status and audit catches stale + declared-accepted + drifted digest.
  writeFileSync(noteFile, initialNote + '\nExternal Obsidian edit.\n');
  const audit = json(projectA, ['knowledge', 'audit']);
  assert.equal(audit.notesMutated, false);
  assert.equal(audit.policyChanged, false);
  assert.ok(audit.staleNotes.includes(promoted.proposal.path));
  assert.ok(audit.declaredAcceptedWithoutReceipt.includes('decisoes/manual-accepted.md'));
  assert.ok(audit.invalidEvidence.some((e) => e.reason === 'changed_provenance_digest'));
  assert.ok(!JSON.stringify(audit).includes('CONFIDENTIAL_PRIVATE_NOTE'));

  const metricsAfter = json(projectA, ['learning', 'metrics']);
  assert.equal(metricsAfter.metrics.obsolescence.staleNotes, 1);
  assert.ok(metricsAfter.metrics.obsolescence.notesWithInvalidEvidence >= 1);
  assert.equal(metricsAfter.metrics.recurrence.totalPromotions, 1);
  assert.equal(metricsAfter.metrics.recurrence.approvedPromotions, 0);

  // Governance policy remains byte-identical; vault .obsidian untouched; project B isolated.
  assert.equal(readFileSync(join(projectA, '.kyncode', 'governance.md'), 'utf8'), policyBefore);
  assert.ok(readFileSync(join(vault, '.obsidian', 'app.json'), 'utf8') === '{}');
  assert.ok(initB.corpusRoot !== initA.corpusRoot);

  console.log(
    'PASS: intelligence v0.11.0 correlate, metrics, promote+dedup, Ed25519 human review, preventive advise, opt-in prepare, multi-worktree isolation, knowledge audit and untouched governance policy.'
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
