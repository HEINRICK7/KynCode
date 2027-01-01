import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'kyn-platform-e2e-'));

function run(command, args, options = {}, expected = 0) {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
  assert.equal(
    res.status,
    expected,
    `Expected exit ${expected}, got ${res.status} for ${command} ${args.join(' ')}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
  );
  return res;
}

function kyn(args, expected = 0) {
  return run(process.execPath, [cli, ...args, '--project', root], {}, expected);
}

function write(rel, content) {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

try {
  // 1. Setup repo with Node/TS manifest, OpenAPI spec, Stryker report, and Java cycle fixture
  run('git', ['-C', root, 'init', '-b', 'main']);
  run('git', ['-C', root, 'config', 'user.name', 'Platform Smoke']);
  run('git', ['-C', root, 'config', 'user.email', 'platform@example.invalid']);

  write(
    'package.json',
    JSON.stringify(
      {
        name: 'platform-demo',
        scripts: { build: 'echo ok' },
        devDependencies: { typescript: '^6.0.0', '@stryker-mutator/core': '^8.0.0' },
      },
      null,
      2
    )
  );
  write('openapi.json', JSON.stringify({
    openapi: '3.1.0',
    paths: {
      '/orders': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { id: { type: 'string' }, total: { type: 'number' } },
                  },
                },
              },
            },
          },
        },
      },
    },
  }, null, 2));
  write('reports/mutation/mutation.json', JSON.stringify({
    files: {
      [join(root, 'src/domain/order.ts')]: {
        mutants: [{ status: 'Killed' }, { status: 'Killed' }, { status: 'Killed' }, { status: 'Survived' }],
      },
      [join(root, 'src/adapters/http.ts')]: {
        mutants: [{ status: 'Survived' }, { status: 'Survived' }],
      },
    },
  }));
  write('src/domain/order.ts', 'export const order = () => ({ id: "1" });\n');
  write('docs/domain/orders.md', '# Orders\n\n## Glossário\n- **Pedido**: Ordem de compra.\n');

  // 2. Onboarding: --detect & config validate
  const detected = JSON.parse(kyn(['config', 'init', '--detect']).stdout);
  assert.equal(detected.written, true);
  assert.equal(detected.config.contracts.openApiSpecPath, 'openapi.json');
  assert.equal(detected.config.gates.mutation.tool, 'stryker-json');
  // Enable mutation gate for Tier 3 test & clear external commands so smoke stays fast/self-contained
  const cfgPath = join(root, '.kyncode/config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.gates.tier1 = [];
  cfg.gates.tier2 = [];
  cfg.gates.tier3 = [];
  cfg.gates.mutation.enabled = true;
  cfg.gates.mutation.minScorePct = 70;
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  assert.equal(JSON.parse(kyn(['config', 'validate']).stdout).valid, true);

  // 3. Contracts baseline sync + OpenAPI semantic breaking vs non-breaking diff
  assert.equal(JSON.parse(kyn(['contracts', 'sync']).stdout).synced, true);
  write('openapi.json', JSON.stringify({
    openapi: '3.1.0',
    paths: {
      '/orders': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { id: { type: 'string' }, total: { type: 'number' }, status: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      },
    },
  }, null, 2));
  assert.equal(JSON.parse(kyn(['contracts', 'diff']).stdout).ok, true);

  write('openapi.json', JSON.stringify({ openapi: '3.1.0', paths: {} }, null, 2));
  const breaking = JSON.parse(kyn(['contracts', 'diff'], 1).stdout);
  assert.equal(breaking.ok, false);
  assert.ok(breaking.breakingCount >= 1);

  // 4. Tier 3 Stryker domain-only mutation testing (pass at 75% despite adapter 0%, fail at 80%)
  const t3Pass = JSON.parse(kyn(['gates', 'run', '--tier', '3']).stdout);
  assert.equal(t3Pass.domainMutation.mutationScorePct, 75);
  assert.equal(t3Pass.domainMutation.passed, true);
  cfg.gates.mutation.minScorePct = 80;
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  const t3Fail = JSON.parse(kyn(['gates', 'run', '--tier', '3'], 1).stdout);
  assert.equal(t3Fail.domainMutation.passed, false);

  // 5. Multi-language comment-safe Java cycle detection
  write('java-src/com/acme/A.java', '// import com.acme.Ignored;\nimport com.acme.B;\nclass A {}\n');
  write('java-src/com/acme/B.java', 'import com.acme.A;\nclass B {}\n');
  const javaFail = JSON.parse(
    kyn(['arch', 'guard', '--preset', 'hexagonal', '--source-root', 'java-src'], 1).stdout
  );
  assert.equal(javaFail.ok, false);
  assert.equal(javaFail.cycles.length, 1);

  // 6. MCP stdio server --read-only JSON-RPC round-trip
  const mcpFrames = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'kyn_status', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'kyn_memory_remember', arguments: {} } }),
  ].join('\n') + '\n';
  const mcpOut = run(
    process.execPath,
    [cli, 'mcp', 'serve', '--read-only', '--project', root],
    { input: mcpFrames }
  ).stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
  assert.equal(mcpOut.length, 4);
  assert.equal(mcpOut[0].result.serverInfo.name, 'kyncode');
  assert.equal(mcpOut[1].result.tools.some((t) => t.name === 'kyn_memory_remember'), false);
  assert.equal(mcpOut[2].result.isError, undefined);
  assert.equal(mcpOut[3].result.isError, true);

  // 7. OS signer status + OpenSSH ssh-keygen sign/verify
  const signerStatus = JSON.parse(run(process.execPath, [cli, 'signer', 'status']).stdout);
  assert.ok(Array.isArray(signerStatus.backends));
  const keyDir = join(root, 'keys-tmp');
  mkdirSync(keyDir, { recursive: true });
  const sshKey = join(keyDir, 'id_ed25519');
  run('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', sshKey, '-q']);
  const chFile = join(keyDir, 'challenge.txt');
  const sigFile = join(keyDir, 'challenge.sig');
  writeFileSync(chFile, 'kyncode-smoke-challenge');
  run(process.execPath, [cli, 'signer', 'sign', '--input', chFile, '--key', sshKey, '--out', sigFile]);
  assert.equal(
    JSON.parse(
      run(process.execPath, [
        cli,
        'signer',
        'verify',
        '--input',
        chFile,
        '--public-key',
        `${sshKey}.pub`,
        '--signature',
        sigFile,
      ]).stdout
    ).valid,
    true
  );

  // 8. Managed pre-push hook installation & foreign hook protection
  const installed = JSON.parse(kyn(['hooks', 'install', '--pre-push']).stdout);
  assert.equal(installed.installed, true);
  assert.equal(JSON.parse(kyn(['hooks', 'status']).stdout).managedByKyncode, true);

  // 9. ROI metrics report & data-driven router plan
  const roiMd = kyn(['metrics', 'report', '--markdown']).stdout;
  assert.ok(roiMd.includes('Relatório de ROI Local'));
  const router = JSON.parse(kyn(['router', 'plan', '--data-driven']).stdout);
  assert.equal(router.source, 'heuristic_default');

  // 10. Commit fixture baseline so control dashboard Git impact has HEAD, then verify static HTML < 750KB (no CSRF token!)
  run('git', ['-C', root, 'add', '-A']);
  run('git', ['-C', root, 'commit', '-m', 'platform smoke baseline']);
  const staticHtmlPath = join(root, 'static.html');
  kyn(['control', 'dashboard', '--out', staticHtmlPath]);
  const staticSize = statSync(staticHtmlPath).size;
  assert.ok(staticSize < 750 * 1024, `Static HTML too large: ${staticSize} bytes`);
  assert.equal(/__KYNCODE_REVIEW_TOKEN__\s*=/.test(readFileSync(staticHtmlPath, 'utf8')), false);

  // 11. Live --serve --review-actions CSRF enforcement + feedback -> memory recall
  const child = spawn(
    process.execPath,
    [cli, 'control', 'dashboard', '--serve', '--review-actions', '--port', '0', '--project', root],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  try {
    const url = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('Live server timed out')), 10000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.includes('"url"')) {
          clearTimeout(timer);
          resolve(JSON.parse(buf).url);
        }
      });
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early: ${code}`));
      });
    });

    const html = await (await fetch(url)).text();
    const tokenMatch = /window\.__KYNCODE_REVIEW_TOKEN__\s*=\s*"([a-f0-9]+)"/.exec(html);
    assert.ok(tokenMatch, 'Expected live CSRF token in --review-actions HTML');
    const token = tokenMatch[1];

    const denied = await fetch(`${url}/api/review/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'No CSRF', summary: 'Should fail' }),
    });
    assert.equal(denied.status, 403);

    const okFb = await fetch(`${url}/api/review/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KynCode-CSRF': token },
      body: JSON.stringify({
        title: 'Revisão dashboard OK',
        summary: 'Separar adapter de cobrança do domínio',
        boundedContext: 'billing',
      }),
    });
    assert.equal(okFb.status, 200);

    const recalled = JSON.parse(kyn(['memory', 'recall', 'cobrança']).stdout);
    assert.ok(recalled.results.some((r) => r.entry.title.includes('Revisão dashboard')));
  } finally {
    child.kill('SIGTERM');
  }

  console.log(
    JSON.stringify({
      ok: true,
      staticDashboardBytes: staticSize,
      checks: [
        'detect-validate',
        'contracts-diff',
        'tier3-stryker-domain-mutation',
        'java-comment-safe-cycle',
        'mcp-stdio-read-only',
        'signer-sshsig-verify',
        'pre-push-hook',
        'roi-metrics-and-router',
        'live-csrf-review-feedback',
      ],
    })
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
