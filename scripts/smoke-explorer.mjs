import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'kyn-explorer-cli-'));
const project = join(root, 'project');
const vault = join(root, 'vault');

function run(command, args, options = {}, expected = 0) {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
  assert.equal(res.status, expected, res.stderr || res.error?.message || res.stdout);
  return res;
}
function git(...args) {
  return run('git', ['-C', project, ...args]).stdout.trim();
}
function kyn(args, input, expected = 0) {
  return run(
    process.execPath,
    [cli, ...args, '--project', project],
    input === undefined ? {} : { input: JSON.stringify(input) },
    expected
  );
}
function json(args, input, expected = 0) {
  return JSON.parse(kyn(args, input, expected).stdout);
}

try {
  mkdirSync(join(project, 'src', 'domain'), { recursive: true });
  mkdirSync(join(project, 'src', 'application'), { recursive: true });
  mkdirSync(join(project, 'tests'), { recursive: true });
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '.obsidian', 'app.json'), '{}');

  git('init', '-b', 'main');
  kyn(['setup']);
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'naconta-smoke' }));
  writeFileSync(
    join(project, 'src', 'domain', 'pix.ts'),
    `export function normalizePix(raw: string) { return raw.trim().toUpperCase(); }\nexport function isDuplicate(seen: Set<string>, id: string) { return seen.has(id); }\n`
  );
  writeFileSync(
    join(project, 'src', 'application', 'receive-pix.ts'),
    `import { normalizePix, isDuplicate } from '../domain/pix.js';\nexport function receivePix(raw: string, seen: Set<string>) { const id = normalizePix(raw); if (isDuplicate(seen, id)) return 'dup'; seen.add(id); return 'ok'; }\n`
  );
  writeFileSync(
    join(project, 'tests', 'pix.test.ts'),
    `import { receivePix } from '../src/application/receive-pix.js';\nconsole.log(receivePix);\n`
  );
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'init');

  // Knowledge vault with one public note and one private note (must stay opaque).
  const initV = json(['knowledge', 'init', '--vault', vault, '--namespace', 'naconta-smoke']);
  writeFileSync(
    join(initV.corpusRoot, 'decisoes', 'pix-dedup.md'),
    '---\nstatus: proposed\nvisibility: project\n---\n# Pix Dedup Decision\nUse idempotency keys.\n'
  );
  writeFileSync(
    join(initV.corpusRoot, 'licoes', 'private-key-note.md'),
    '---\nstatus: accepted\nvisibility: private\n---\n# CONFIDENTIAL_EXPLORER_SECRET\nDo not leak.\n'
  );

  // 1. Read-only scan (does not write arch.graph.json).
  const scan = json(['arch', 'scan']);
  assert.equal(scan.authority, 'none');
  assert.equal(scan.scannerIsProposal, true);
  assert.ok(scan.relations.some((r) => r.relation === 'service_domain'));

  // 2. Apply validated semantic architecture graph.
  const graph = {
    schemaVersion: 1,
    project: 'naconta-smoke',
    updatedAt: '2026-12-28T21:00:00.000Z',
    domains: [{ id: 'pix', label: 'Pix', description: 'Recebimento e validação Pix' }],
    nodes: [
      {
        id: 'domain:pix',
        label: 'Domínio Pix',
        kind: 'module',
        layer: 'domain',
        domain: 'pix',
        responsibility: 'Normalização e deduplicação',
        files: ['src/domain/pix.ts'],
        symbols: ['normalizePix', 'isDuplicate'],
        tests: [],
        specIds: [],
        knowledgeRefs: ['decisoes/pix-dedup.md'],
        verificationState: 'verified_code',
        evidence: [{ source: 'ast-scanner', file: 'src/domain/pix.ts' }],
      },
      {
        id: 'app:receive-pix',
        label: 'Recebimento Pix',
        kind: 'service',
        layer: 'application',
        domain: 'pix',
        responsibility: 'Orquestra recebimento de pagamento',
        files: ['src/application/receive-pix.ts'],
        symbols: ['receivePix'],
        tests: ['tests/pix.test.ts'],
        specIds: [],
        knowledgeRefs: [],
        verificationState: 'verified_code',
        evidence: [{ source: 'ast-scanner', file: 'src/application/receive-pix.ts' }],
      },
    ],
    edges: [
      {
        id: 'e-app-dom',
        from: 'app:receive-pix',
        to: 'domain:pix',
        relation: 'service_domain',
        label: 'usa regras Pix',
        reason: 'Import direto ../domain/pix.js',
        evidenceLevel: 'verified_code',
        evidence: [{ source: 'ast-scanner', file: 'src/application/receive-pix.ts', line: 1 }],
      },
    ],
  };
  const applied = json(['arch', 'apply', '--input', '-'], graph);
  assert.equal(applied.applied, true);
  assert.equal(json(['arch', 'verify']).ok, true);

  // 2b. Full scan output requires --from-scan and applies cleanly once reviewed (#10 & #11).
  kyn(['arch', 'apply', '--input', '-'], scan, 1);
  assert.equal(json(['arch', 'apply', '--input', '-', '--from-scan'], scan).applied, true);
  // Restore curated graph for subsequent workflow/pin checks.
  assert.equal(json(['arch', 'apply', '--input', '-'], graph).applied, true);

  // 3. Pin manual layout coordinate, then re-apply graph with new node and confirm pin preserved.
  json(['arch', 'layout', '--input', '-'], {
    schemaVersion: 1,
    updatedAt: '2026-12-28T21:00:00.000Z',
    views: { architecture: { nodes: { 'domain:pix': { x: 777, y: 333, pinned: true } } } },
  });
  const reapplied = json(['arch', 'apply', '--input', '-'], graph);
  assert.equal(reapplied.pinnedPreserved, 1);
  const layoutRaw = JSON.parse(readFileSync(join(project, '.kyncode', 'arch.layout.json'), 'utf8'));
  assert.deepEqual(layoutRaw.views.architecture.nodes['domain:pix'], {
    x: 777,
    y: 333,
    pinned: true,
  });

  // 4. Apply 3 workflows and verify business & technical explanations.
  for (const wf of [
    {
      id: 'pix-receive',
      name: 'Recebimento Pix',
      category: 'business',
      status: 'implemented',
      summary: { business: 'Confirma Pix', technical: 'receivePix -> normalizePix' },
      entryPoint: 's1',
      specIds: [],
      knowledgeRefs: ['decisoes/pix-dedup.md'],
      steps: [
        {
          id: 's1',
          label: 'Receber evento',
          kind: 'trigger',
          responsibility: 'Entrada Pix',
          businessExplanation: 'Recebe pagamento',
          technicalExplanation: 'receivePix(raw, seen)',
          inputs: ['raw'],
          outputs: ['status'],
          businessRules: ['Ignorar duplicados'],
          nodeId: 'app:receive-pix',
          files: ['src/application/receive-pix.ts'],
          symbols: ['receivePix'],
          tests: ['tests/pix.test.ts'],
          evidenceLevel: 'verified_code',
          evidence: [],
        },
      ],
      transitions: [],
    },
    {
      id: 'pix-dedup',
      name: 'Deduplicação Pix',
      category: 'business',
      status: 'implemented',
      summary: { business: 'Evita duplicidade', technical: 'isDuplicate check' },
      entryPoint: 'd1',
      specIds: [],
      knowledgeRefs: [],
      steps: [
        {
          id: 'd1',
          label: 'Validar duplicidade',
          kind: 'decision',
          responsibility: 'Checar chave',
          businessExplanation: 'Evita cobrar duas vezes',
          technicalExplanation: 'isDuplicate(seen, id)',
          inputs: ['id'],
          outputs: ['boolean'],
          businessRules: ['Idempotente'],
          nodeId: 'domain:pix',
          files: ['src/domain/pix.ts'],
          symbols: ['isDuplicate'],
          tests: [],
          evidenceLevel: 'verified_code',
          evidence: [],
        },
      ],
      transitions: [],
    },
    {
      id: 'pix-recovery',
      name: 'Recuperação de notificações',
      category: 'async_worker',
      status: 'planned',
      summary: { business: 'Recupera alertas perdidos', technical: 'Fila planejada' },
      entryPoint: 'r1',
      specIds: [],
      knowledgeRefs: [],
      steps: [
        {
          id: 'r1',
          label: 'Reprocessar fila',
          kind: 'async',
          responsibility: 'Reenfileirar perdidos',
          businessExplanation: 'Garante recebimento',
          technicalExplanation: 'Planejado em proposta',
          inputs: ['missed'],
          outputs: ['retried'],
          businessRules: ['Sem perda'],
          files: ['src/worker/recovery.ts'],
          symbols: [],
          tests: [],
          evidenceLevel: 'planned',
          evidence: [],
        },
      ],
      transitions: [],
    },
  ]) {
    json(['workflow', 'apply', '--input', '-'], wf);
  }
  assert.equal(json(['workflow', 'list']).workflows.length, 3);
  assert.equal(json(['workflow', 'verify']).ok, true);
  assert.ok(json(['workflow', 'show', 'pix-receive', '--mode', 'business']).summary.includes('Confirma'));

  // 5. Save planned proposal without mutating arch.graph.json.
  const prop = json(['arch', 'propose', '--input', '-'], {
    schemaVersion: 1,
    id: 'recovery-queue',
    title: 'Recuperação de notificações',
    objective: 'Reprocessar notificações perdidas',
    workflowId: 'pix-recovery',
    author: 'human:lead',
    status: 'planned',
    summary: { business: 'Recupera alertas', technical: 'Adiciona fila e worker' },
    addNodes: [
      {
        id: 'worker:recovery',
        label: 'Worker de recuperação',
        kind: 'worker',
        layer: 'worker',
        domain: 'pix',
        responsibility: 'Reprocessa perdidos',
        files: ['src/worker/recovery.ts'],
        symbols: [],
        tests: [],
        specIds: [],
        knowledgeRefs: [],
        verificationState: 'planned',
        evidence: [],
      },
    ],
    modifyNodes: [{ id: 'app:receive-pix', reason: 'Enfileira perdidos' }],
    removeNodeIds: [],
    addEdges: [],
  });
  assert.equal(prop.status, 'planned');
  assert.equal(json(['arch', 'proposals']).length, 1);

  // 6. Offline HTML dashboard: < 900KB, zero CDN, zero private note leakage, keeps legacy markers.
  const html = kyn(['control', 'dashboard']).stdout;
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  assert.ok(htmlBytes < 900_000, `Expected offline HTML < 900KB, got ${htmlBytes} bytes`);
  assert.ok(html.includes('Agent control'));
  assert.ok(html.includes('Native runtime'));
  assert.ok(!html.includes('CONFIDENTIAL_EXPLORER_SECRET'));
  assert.ok(!/https?:\/\/(?:cdn|unpkg|jsdelivr|fonts\.googleapis)/i.test(html));
  assert.ok(
    !/\bReact\.createElement\s*\(/.test(html),
    'Explorer bundle must use React automatic JSX runtime (bare React.createElement causes ReferenceError)'
  );

  // 7. Divergence detection exits 1 when a referenced file is removed.
  rmSync(join(project, 'src', 'domain', 'pix.ts'));
  assert.equal(json(['arch', 'verify'], undefined, 1).ok, false);
  assert.equal(json(['workflow', 'verify', 'pix-dedup'], undefined, 1).ok, false);

  console.log(
    `PASS: explorer v0.12.0 scan/apply/verify/propose/layout, 3 workflows, pinned layout preservation, divergence exit 1, private opacity, and offline React Flow HTML (${Math.round(htmlBytes / 1024)}KB).`
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
