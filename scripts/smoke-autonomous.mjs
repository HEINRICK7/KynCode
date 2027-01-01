import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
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
const root = mkdtempSync(join(tmpdir(), 'kyn-autonomous-e2e-'));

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

function git(...args) {
  return run('git', ['-C', root, ...args]).stdout.trim();
}

function kyn(args, input, expected = 0) {
  return run(
    process.execPath,
    [cli, ...args, '--project', root],
    input === undefined ? {} : { input: JSON.stringify(input) },
    expected
  );
}

function write(rel, content) {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

try {
  // 1. Initialize multi-package monorepo fixture
  git('init', '-b', 'main');
  git('config', 'user.name', 'Smoke Test');
  git('config', 'user.email', 'smoke@example.invalid');

  write('package.json', JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'] }, null, 2));
  write('packages/backend/package.json', JSON.stringify({ name: '@mono/backend', version: '1.0.0' }, null, 2));
  write(
    'packages/web/package.json',
    JSON.stringify({ name: '@mono/web', version: '1.0.0', dependencies: { '@mono/backend': 'workspace:*' } }, null, 2)
  );
  write('packages/backend/src/domain/order.ts', 'export const createOrder = (id: string) => ({ id });\n');
  write('packages/backend/src/adapters/http.ts', 'export const getOrder = () => ({ id: "1" });\n');
  write('packages/backend/src/contexts/billing/service.ts', 'import { getUser } from "../users/public-api.js";\nexport const bill = () => getUser();\n');
  write('packages/backend/src/contexts/users/public-api.ts', 'export const getUser = () => ({ id: "u1" });\n');
  write('packages/backend/src/contexts/users/internal.ts', 'export const secret = "internal";\n');
  write('packages/web/src/domain/model/order.ts', 'export interface OrderModel { id: string; }\n');
  write('packages/web/src/api/generated/client.ts', '// generated\nexport const apiVersion = "1.0";\n');
  write(
    'scripts/gen-contracts.mjs',
    `import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
mkdirSync('packages/web/src/api/generated', { recursive: true });
const http = readFileSync('packages/backend/src/adapters/http.ts', 'utf8');
const hash = String(http.length);
writeFileSync('packages/web/src/api/generated/client.ts', '// generated\\nexport const apiVersion = "len-' + hash + '";\\n');
`
  );
  write('scripts/verify-pkg.mjs', 'console.log("ok", process.argv[2]);\n');
  write(
    'docs/domain/orders.md',
    '# Orders\n\n## Glossário\n- **Pedido**: Solicitação registrada pelo cliente.\n\n## Regras\n1. Pedido possui ID único.\n'
  );
  write(
    'coverage/lcov.info',
    [
      `SF:${join(root, 'packages/backend/src/domain/order.ts')}`,
      'LF:10',
      'LH:9',
      'end_of_record',
      `SF:${join(root, 'packages/backend/src/adapters/http.ts')}`,
      'LF:100',
      'LH:5',
      'end_of_record',
    ].join('\n')
  );

  // 2. Config init, show & router plan
  const initOut = JSON.parse(kyn(['config', 'init', '--preset', 'hexagonal', '--autonomous']).stdout);
  assert.equal(initOut.written, true);
  assert.equal(initOut.config.execution.requireHumanMergeReview, true);

  const cfgPath = join(root, '.kyncode/config.json');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  cfg.architecture.sourceRoot = 'packages/backend/src';
  cfg.architecture.frontendGeneratedPaths = ['packages/web/src/api/generated/**'];
  cfg.architecture.frontendModelPaths = ['packages/web/src/domain/model/**'];
  cfg.gates.domainCoverage = {
    enabled: true,
    format: 'lcov',
    reportPath: 'coverage/lcov.info',
    domainGlobs: ['packages/backend/src/domain/**'],
    minLinePct: 80,
  };
  cfg.contracts = {
    triggerPaths: ['packages/backend/src/adapters/**'],
    protectedPaths: ['packages/web/src/api/generated/**'],
    specGenerator: {
      id: 'gen-contracts',
      program: 'node',
      args: ['scripts/gen-contracts.mjs'],
      timeoutMs: 10000,
    },
    clientGenerator: null,
  };
  cfg.monorepo.workspaces = [
    {
      id: 'backend',
      path: 'packages/backend',
      dependsOn: [],
      verifyCommands: [{ id: 'verify-backend', program: 'node', args: ['../../scripts/verify-pkg.mjs', 'backend'], timeoutMs: 5000 }],
    },
    {
      id: 'web',
      path: 'packages/web',
      dependsOn: ['backend'],
      verifyCommands: [{ id: 'verify-web', program: 'node', args: ['../../scripts/verify-pkg.mjs', 'web'], timeoutMs: 5000 }],
    },
  ];
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

  const routePlan = JSON.parse(kyn(['router', 'plan']).stdout);
  assert.equal(routePlan.stages.length, 4);
  assert.equal(routePlan.stages.find((s) => s.stage === 'domain_core').modelTier, 'reasoning');

  // 3. Memory remember, passive hook, BM25 recall & credential rejection
  const rem = JSON.parse(
    kyn([
      'memory',
      'remember',
      '--category',
      'decision',
      '--title',
      'Isolamento do domínio de pedidos',
      '--summary',
      'Entidades de pedidos não importam adapters HTTP.',
      '--rationale',
      'Testabilidade e troca de transporte.',
      '--context',
      'orders',
      '--tags',
      'hexagonal,orders',
    ]).stdout
  );
  assert.equal(rem.deduplicated, false);
  kyn(
    ['memory', 'hook', 'onSessionCompact', '--input', '-'],
    { title: 'Compactação inicial', summary: 'Base pronta para contratos OpenAPI.' }
  );
  const recall = JSON.parse(kyn(['memory', 'recall', 'domínio pedidos']).stdout);
  assert.equal(recall.authority, 'none');
  assert.ok(recall.results.length >= 1);
  kyn(
    [
      'memory',
      'remember',
      '--category',
      'decision',
      '--title',
      'Segredo inválido',
      '--summary',
      'ghp_123456789012345678901234567890123456',
    ],
    undefined,
    1
  );

  // 4. Architecture guard: hexagonal violation, modular-monolith cross-context leak & cycle
  write('packages/backend/src/domain/order.ts', 'import { getOrder } from "../adapters/http.js";\nexport const createOrder = (id: string) => ({ id, x: getOrder() });\n');
  const hexFail = JSON.parse(kyn(['arch', 'guard', '--preset', 'hexagonal'], undefined, 1).stdout);
  assert.equal(hexFail.ok, false);
  assert.ok(hexFail.violations.some((v) => v.rule === 'hexagonal-domain-purity'));

  write('packages/backend/src/domain/order.ts', 'export const createOrder = (id: string) => ({ id });\n');
  write('packages/backend/src/contexts/billing/service.ts', 'import { secret } from "../users/internal.js";\nexport const bill = () => secret;\n');
  const monoFail = JSON.parse(kyn(['arch', 'guard', '--preset', 'modular-monolith'], undefined, 1).stdout);
  assert.equal(monoFail.ok, false);
  assert.ok(monoFail.violations.some((v) => v.rule === 'modular-monolith-cross-context'));

  write('packages/backend/src/contexts/billing/service.ts', 'import { getUser } from "../users/public-api.js";\nexport const bill = () => getUser();\n');
  write('packages/backend/src/cycle-a.ts', 'import { b } from "./cycle-b.js";\nexport const a = () => b();\n');
  write('packages/backend/src/cycle-b.ts', 'import { a } from "./cycle-a.js";\nexport const b = () => a();\n');
  const cycleFail = JSON.parse(kyn(['arch', 'guard', '--preset', 'hexagonal'], undefined, 1).stdout);
  assert.equal(cycleFail.ok, false);
  assert.ok(cycleFail.cycles.length >= 1);

  rmSync(join(root, 'packages/backend/src/cycle-a.ts'));
  rmSync(join(root, 'packages/backend/src/cycle-b.ts'));
  const archPass = JSON.parse(kyn(['arch', 'guard', '--preset', 'hexagonal']).stdout);
  assert.equal(archPass.ok, true);

  // 5. Domain docs consistency check
  write('docs/domain/billing.md', '# Billing\n\n## Glossário\n- **Pedido**: Fatura de cobrança.\n');
  const docsFail = JSON.parse(kyn(['domain-check', '--touched', 'orders,payments'], undefined, 1).stdout);
  assert.equal(docsFail.ok, false);
  assert.ok(docsFail.duplicates.some((d) => d.term === 'Pedido'));
  assert.deepEqual(docsFail.missingContexts, ['payments']);

  rmSync(join(root, 'docs/domain/billing.md'));
  const docsPass = JSON.parse(kyn(['domain-check', '--touched', 'orders']).stdout);
  assert.equal(docsPass.ok, true);

  // 6. Contracts sync & manual-edit rejection
  const synced = JSON.parse(kyn(['contracts', 'sync']).stdout);
  assert.equal(synced.synced, true);
  assert.equal(JSON.parse(kyn(['contracts', 'check']).stdout).ok, true);
  write('packages/web/src/api/generated/client.ts', '// tampered by AI\n');
  const tamperFail = JSON.parse(kyn(['contracts', 'check'], undefined, 1).stdout);
  assert.equal(tamperFail.ok, false);
  assert.deepEqual(tamperFail.manualEditViolations, ['packages/web/src/api/generated/client.ts']);
  kyn(['contracts', 'sync']);

  // 7. Tiered gates (domain-only coverage)
  const plan = JSON.parse(kyn(['gates', 'plan', '--tier', 'all']).stdout);
  assert.ok(plan.planned.some((p) => p.id === 'domain-coverage'));
  assert.equal(JSON.parse(kyn(['gates', 'run', '--tier', '1']).stdout).passed, true);
  // Adapter coverage is 5% while domain coverage is 90% (>= 80%) -> Tier 2 passes!
  const t2Pass = JSON.parse(kyn(['gates', 'run', '--tier', '2']).stdout);
  assert.equal(t2Pass.passed, true);
  assert.equal(t2Pass.domainCoverage.linePct, 90);
  // Lower domain coverage below 80% -> Tier 2 fails!
  write(
    'coverage/lcov.info',
    `SF:${join(root, 'packages/backend/src/domain/order.ts')}\nLF:10\nLH:5\nend_of_record\n`
  );
  const t2Fail = JSON.parse(kyn(['gates', 'run', '--tier', '2'], undefined, 1).stdout);
  assert.equal(t2Fail.passed, false);
  write(
    'coverage/lcov.info',
    `SF:${join(root, 'packages/backend/src/domain/order.ts')}\nLF:10\nLH:9\nend_of_record\n`
  );
  assert.equal(JSON.parse(kyn(['gates', 'run', '--tier', '3']).stdout).passed, true);

  // Commit clean baseline so runner & pipeline operate on a real Git history
  git('add', '-A');
  git('commit', '-m', 'clean baseline');

  // 8. Monorepo affected detection & verify (transitive backend -> web)
  write('packages/backend/src/domain/order.ts', 'export const createOrder = (id: string) => ({ id, v: 2 });\n');
  const affected = JSON.parse(kyn(['runner', 'affected']).stdout);
  assert.deepEqual(affected.directlyAffected, ['backend']);
  assert.deepEqual(affected.order, ['backend', 'web']);
  const verified = JSON.parse(kyn(['runner', 'verify']).stdout);
  assert.equal(verified.passed, true);
  assert.equal(verified.results.length, 2);

  git('checkout', '--', 'packages/backend/src/domain/order.ts');

  // 9. Autonomous staged pipeline: 3 failed attempts -> automatic rollback preserving reports/memory -> pass all 4 stages
  const started = JSON.parse(
    kyn([
      'pipeline',
      'start',
      '--name',
      'orders-feature',
      '--objective',
      'Validar pipeline autônomo',
      '--autonomous',
      '--tasks',
      'order-domain',
    ]).stdout
  );
  const pid = started.pipelineId;
  // Stage 1: spec_domain_docs passes
  const adv1 = JSON.parse(kyn(['pipeline', 'advance', pid]).stdout);
  assert.equal(adv1.outcome, 'advanced');
  assert.equal(adv1.nextStage, 'domain_core');

  // Break domain_core with forbidden adapter import -> fail 3 times
  const brokenContent =
    'import { getOrder } from "../adapters/http.js";\nexport const createOrder = (id: string) => ({ id, bad: getOrder() });\n';
  write('packages/backend/src/domain/order.ts', brokenContent);
  const fail1 = JSON.parse(kyn(['pipeline', 'advance', pid], undefined, 1).stdout);
  assert.equal(fail1.outcome, 'retry_required');
  const fail2 = JSON.parse(kyn(['pipeline', 'advance', pid], undefined, 1).stdout);
  assert.equal(fail2.outcome, 'retry_required');
  const fail3 = JSON.parse(kyn(['pipeline', 'advance', pid], undefined, 1).stdout);
  assert.equal(fail3.outcome, 'rolled_back');

  // Verify broken file was rolled back AND reports/memory were preserved!
  const restoredOrder = readFileSync(join(root, 'packages/backend/src/domain/order.ts'), 'utf8');
  assert.equal(restoredOrder.includes('adapters/http'), false);
  assert.equal(existsSync(join(root, '.kyncode/reports/pending-review.md')), true);
  assert.equal(existsSync(join(root, '.kyncode/memory/gate-failures.md')), true);

  // Now fix & advance through domain_core, adapters_contracts, client_frontend_e2e
  const adv2 = JSON.parse(kyn(['pipeline', 'advance', pid]).stdout);
  assert.equal(adv2.outcome, 'advanced');
  const adv3 = JSON.parse(kyn(['pipeline', 'advance', pid]).stdout);
  assert.equal(adv3.outcome, 'advanced');
  const adv4 = JSON.parse(kyn(['pipeline', 'advance', pid]).stdout);
  assert.equal(adv4.outcome, 'completed');
  assert.equal(adv4.state.readyForHumanMergeReview, true);

  const summaryPath = join(root, '.kyncode/reports/summary.md');
  assert.equal(existsSync(summaryPath), true);
  const summaryMd = readFileSync(summaryPath, 'utf8');
  assert.ok(summaryMd.includes('orders-feature'));
  assert.ok(summaryMd.includes('revisão humana'));

  // 10. Verify offline Explorer HTML dashboard includes autonomous panel and stays < 750KB
  const htmlOut = join(root, 'dashboard.html');
  kyn(['control', 'dashboard', '--out', htmlOut]);
  const htmlSize = statSync(htmlOut).size;
  assert.ok(htmlSize < 750 * 1024, `Dashboard HTML too large: ${htmlSize} bytes`);
  const html = readFileSync(htmlOut, 'utf8');
  assert.ok(html.includes('Harness Autônomo') || html.includes('orders-feature'));

  console.log(
    JSON.stringify({
      ok: true,
      pipelineId: pid,
      dashboardBytes: htmlSize,
      checks: [
        'config-router',
        'memory-journal-hooks-bm25',
        'arch-guard-hex-mono-cycle',
        'domain-check',
        'contracts-sync-tamper',
        'tiered-gates-domain-lcov',
        'runner-affected-transitive',
        'pipeline-auto-rollback-and-summary',
        'explorer-dashboard-autonomous-panel',
      ],
    })
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
