import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  validateArchGraph,
  validateArchLayout,
  validateArchProposal,
  validateSafeRepoPath,
  validateWorkflow,
} from '../src/domain/explorer/model.js';
import {
  computeImpact,
  mergeLayoutPreservingPinned,
  verifyArchGraph,
  verifyWorkflows,
} from '../src/domain/explorer/verify.js';
import { ElkLayoutEngine } from '../src/infrastructure/explorer/elk-layout.js';
import { startExplorerLiveServer } from '../src/infrastructure/explorer/live-server.js';
import { LocalProjectScanner } from '../src/infrastructure/explorer/scanner.js';
import { renderExplorerDashboard } from '../src/presentation/control/dashboard.js';
import type { ExplorerSnapshot } from '../src/domain/explorer/model.js';

const temps: string[] = [];
const now = '2026-12-28T21:00:00.000Z';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(join(tmpdir(), 'kyn-explorer-test-'));
  temps.push(dir);
  execFileSync('git', ['-C', dir, 'init', '-b', 'main']);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    fs.rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Project Explorer domain validation (v0.12.0)', () => {
  it('rejects traversal, sensitive paths, credentials and invalid edge endpoints', () => {
    for (const bad of [
      '../secret.ts',
      '/etc/passwd',
      '.env',
      'src/.env.local',
      'keys/server.pem',
      'src/credentials.json',
    ]) {
      expect(() => validateSafeRepoPath(bad)).toThrow();
    }
    expect(validateSafeRepoPath('src/domain/payment.ts')).toBe('src/domain/payment.ts');

    expect(() =>
      validateArchGraph({
        schemaVersion: 1,
        project: 'demo',
        updatedAt: now,
        domains: [{ id: 'pix', label: 'Pix', description: 'Pix domain' }],
        nodes: [
          {
            id: 'svc:pix',
            label: 'Pix Service',
            kind: 'service',
            layer: 'application',
            domain: 'pix',
            responsibility: 'Handles Pix',
            files: ['src/app/pix.ts'],
            symbols: [],
            tests: [],
            specIds: [],
            knowledgeRefs: [],
            verificationState: 'verified_code',
            evidence: [],
          },
        ],
        edges: [
          {
            id: 'e1',
            from: 'svc:pix',
            to: 'missing:node',
            relation: 'import',
            label: 'calls',
            reason: 'broken ref',
            evidenceLevel: 'verified_code',
            evidence: [],
          },
        ],
      })
    ).toThrow(/unknown node endpoint/i);

    // Proposals force verificationState = 'planned' and evidenceLevel = 'planned'.
    const prop = validateArchProposal({
      schemaVersion: 1,
      id: 'recovery-queue',
      title: 'Recovery Queue',
      objective: 'Recover missed notifications',
      createdAt: now,
      author: 'human:lead',
      status: 'planned',
      summary: { business: 'Recover missed payments', technical: 'Add queue + worker' },
      addNodes: [
        {
          id: 'queue:recovery',
          label: 'Recovery Queue',
          kind: 'queue',
          layer: 'queue',
          domain: 'pix',
          responsibility: 'Buffers missed notifications',
          files: ['src/queues/recovery.ts'],
          symbols: [],
          tests: [],
          specIds: [],
          knowledgeRefs: [],
          // Even if caller claims verified_code, validator enforces planned.
          verificationState: 'verified_code',
          evidence: [],
        },
      ],
      modifyNodes: [],
      removeNodeIds: [],
      addEdges: [],
    });
    expect(prop.addNodes[0].verificationState).toBe('planned');
  });

  it('validates workflows and preserves pinned coordinates on merge', () => {
    const wf = validateWorkflow({
      id: 'pix-receive',
      name: 'Recebimento Pix',
      category: 'business',
      status: 'implemented',
      summary: { business: 'Recebe e confirma Pix', technical: 'Listener -> Parser -> DB' },
      entryPoint: 'listen',
      specIds: [],
      knowledgeRefs: [],
      steps: [
        {
          id: 'listen',
          label: 'Notification Listener',
          kind: 'trigger',
          responsibility: 'Reads notification',
          businessExplanation: 'Escuta alerta bancário',
          technicalExplanation: 'Android NotificationListenerService',
          inputs: ['notification'],
          outputs: ['rawEvent'],
          businessRules: ['Ignore empty notifications'],
          files: ['src/listener.ts'],
          symbols: ['onNotification'],
          tests: [],
          evidenceLevel: 'verified_code',
          evidence: [{ source: 'ast', file: 'src/listener.ts' }],
        },
        {
          id: 'save',
          label: 'Persist',
          kind: 'persistence',
          responsibility: 'Stores transaction',
          businessExplanation: 'Salva pagamento',
          technicalExplanation: 'Inserts into DB',
          inputs: ['rawEvent'],
          outputs: ['tx'],
          businessRules: ['Deduplicate by endToEndId'],
          files: ['src/repo.ts'],
          symbols: ['saveTx'],
          tests: [],
          evidenceLevel: 'verified_code',
          evidence: [],
        },
      ],
      transitions: [
        {
          id: 't1',
          from: 'listen',
          to: 'save',
          outcome: 'success',
          label: 'normalized',
          evidenceLevel: 'verified_code',
          evidence: [],
        },
      ],
    });
    expect(wf.steps).toHaveLength(2);

    const existing = validateArchLayout({
      schemaVersion: 1,
      updatedAt: now,
      views: {
        architecture: {
          nodes: {
            a: { x: 420, y: 180, pinned: true },
            b: { x: 10, y: 10, pinned: false },
          },
        },
      },
    });
    const merged = mergeLayoutPreservingPinned(
      existing,
      'architecture',
      { a: { x: 0, y: 0 }, b: { x: 300, y: 120 }, c: { x: 600, y: 120 } },
      ['a', 'b', 'c']
    );
    expect(merged.a).toEqual({ x: 420, y: 180, pinned: true });
    expect(merged.b).toEqual({ x: 300, y: 120, pinned: false });
    expect(merged.c).toEqual({ x: 600, y: 120, pinned: false });
  });
});

describe('AST Scanner, ELK determinism, divergence verification and 3-way impact', () => {
  it('scans TS/JS imports, HTTP, DB, Queue, SDK, tests and Android/Python manifests safely', async () => {
    const repo = makeTempRepo();
    fs.mkdirSync(join(repo, 'src', 'domain'), { recursive: true });
    fs.mkdirSync(join(repo, 'src', 'application'), { recursive: true });
    fs.mkdirSync(join(repo, 'tests'), { recursive: true });
    fs.writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'naconta-demo' }));
    fs.writeFileSync(join(repo, 'build.gradle.kts'), '// android');
    fs.writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname = "ml"\n');
    fs.writeFileSync(join(repo, '.env'), 'SECRET=NEVER_SCAN');
    const domCode = `export const PIX_VERSION = 1;\nexport function deduplicatePix(id: string) { return id.trim(); }\n`;
    const appCode = [
      `import { deduplicatePix } from '../domain/pix.js';`,
      `import { prisma } from '@prisma/client';`,
      `import OpenAI from 'openai';`,
      `export async function handlePix(id: string) {`,
      `  const clean = deduplicatePix(id);`,
      `  await fetch('https://api.bank.invalid/check');`,
      `  await prisma.tx.create({ data: { id: clean } });`,
      `  return Boolean(OpenAI);`,
      `}`,
    ].join('\n');
    const testCode = `import { handlePix } from '../src/application/pix-service.js';\nconsole.log(handlePix);\n`;
    fs.writeFileSync(join(repo, 'src', 'domain', 'pix.ts'), domCode);
    fs.writeFileSync(join(repo, 'src', 'application', 'pix-service.ts'), appCode);
    fs.writeFileSync(join(repo, 'tests', 'pix.test.ts'), testCode);
    execFileSync('git', [
      '-C',
      repo,
      'add',
      'package.json',
      'build.gradle.kts',
      'pyproject.toml',
      'src',
      'tests',
    ]);

    const scanner = new LocalProjectScanner(repo, 'naconta-demo', () => now);
    const result = await scanner.scan();
    expect(result.authority).toBe('none');
    expect(result.scannerIsProposal).toBe(true);
    expect(result.manifests).toEqual(['build.gradle.kts', 'package.json', 'pyproject.toml']);
    expect(result.modules.some((m) => m.path === '.env')).toBe(false);
    expect(result.relations.some((r) => r.relation === 'service_domain')).toBe(true);
    expect(result.relations.some((r) => r.relation === 'http_call')).toBe(true);
    expect(result.relations.some((r) => r.relation === 'db_access')).toBe(true);
    expect(result.relations.some((r) => r.relation === 'external_sdk')).toBe(true);
    expect(result.relations.some((r) => r.relation === 'test_covers')).toBe(true);

    // Verify graph catches missing symbol & missing file; clean graph passes.
    const graph = validateArchGraph({
      schemaVersion: 1,
      project: 'naconta-demo',
      updatedAt: now,
      domains: [{ id: 'pix', label: 'Pix', description: 'Pix domain' }],
      nodes: [
        {
          id: 'dom:pix',
          label: 'Pix Domain',
          kind: 'module',
          layer: 'domain',
          domain: 'pix',
          responsibility: 'Deduplication',
          files: ['src/domain/pix.ts'],
          symbols: ['deduplicatePix', 'ghostSymbol'],
          tests: [],
          specIds: ['spec-1'],
          knowledgeRefs: ['decisoes/pix-adr.md'],
          verificationState: 'verified_code',
          evidence: [{ source: 'ast', file: 'src/domain/pix.ts', digest: sha('stale') }],
        },
      ],
      edges: [],
    });
    const digests = await scanner.fileDigests(['src/domain/pix.ts']);
    const symbols = await scanner.fileSymbols(['src/domain/pix.ts']);
    expect(symbols.get('src/domain/pix.ts')?.has('PIX_VERSION')).toBe(true);
    const report = verifyArchGraph({
      graph,
      scan: result,
      fileDigests: digests,
      fileSymbols: symbols,
      knowledgeNotes: [
        {
          path: 'decisoes/pix-adr.md',
          noteId: 'pix-adr',
          title: 'Pix ADR',
          type: 'decision',
          reviewStatus: 'stale',
          visibility: 'project',
          sha256: sha('note'),
        },
        {
          path: 'licoes/private.md',
          noteId: 'priv',
          title: 'CONFIDENTIAL_TITLE',
          type: 'lesson',
          reviewStatus: 'approved',
          visibility: 'private',
          sha256: sha('priv'),
        },
      ],
      now,
    });
    expect(report.ok).toBe(false);
    expect(report.divergences.some((d) => d.code === 'missing_symbol')).toBe(true);
    expect(report.warnings.some((w) => w.code === 'changed_file_digest')).toBe(true);
    expect(report.warnings.some((w) => w.code === 'stale_knowledge_ref')).toBe(true);
    expect(JSON.stringify(report)).not.toContain('CONFIDENTIAL_TITLE');

    const wfCheck = verifyWorkflows({
      workflows: [
        validateWorkflow({
          id: 'wf-1',
          name: 'WF 1',
          category: 'business',
          status: 'implemented',
          summary: { business: 'b', technical: 't' },
          entryPoint: 's1',
          specIds: [],
          knowledgeRefs: [],
          steps: [
            {
              id: 's1',
              label: 'S1',
              kind: 'trigger',
              responsibility: 'Start',
              businessExplanation: 'b',
              technicalExplanation: 't',
              inputs: [],
              outputs: [],
              businessRules: [],
              nodeId: 'missing:node',
              files: ['src/missing.ts'],
              symbols: [],
              tests: [],
              evidenceLevel: 'verified_code',
              evidence: [],
            },
          ],
          transitions: [],
        }),
      ],
      graph,
      fileDigests: digests,
      fileSymbols: symbols,
      now,
    });
    expect(wfCheck.ok).toBe(false);
    expect(wfCheck.divergences.map((d) => d.code).sort()).toEqual([
      'missing_file',
      'missing_node_ref',
    ]);

    // 3-way impact derives failed quality status strictly from real Quality runs.
    const impact = computeImpact({
      graph,
      workflows: [],
      proposal: validateArchProposal({
        schemaVersion: 1,
        id: 'add-recovery',
        title: 'Add recovery',
        objective: 'Add worker',
        createdAt: now,
        author: 'human:lead',
        status: 'planned',
        summary: { business: 'b', technical: 't' },
        addNodes: [
          {
            id: 'worker:recovery',
            label: 'Worker',
            kind: 'worker',
            layer: 'worker',
            domain: 'pix',
            responsibility: 'Retry',
            files: ['src/worker.ts'],
            symbols: [],
            tests: [],
            specIds: [],
            knowledgeRefs: [],
            verificationState: 'planned',
            evidence: [],
          },
        ],
        modifyNodes: [{ id: 'dom:pix', reason: 'Add retry hook' }],
        removeNodeIds: [],
        addEdges: [],
      }),
      git: {
        branch: 'main',
        headCommit: 'abc1234',
        baselineCommit: 'def5678',
        dirtyFiles: ['src/extra.ts'],
        addedFiles: ['src/extra.ts'],
        modifiedFiles: [],
        deletedFiles: [],
      },
      runs: [
        {
          schemaVersion: 1,
          id: '11111111-1111-4111-8111-111111111111',
          specId: 'spec-1',
          projectId: 'a'.repeat(64),
          worktreeId: 'b'.repeat(64),
          specDigest: 'c'.repeat(64),
          configDigest: 'd'.repeat(64),
          before: 'e'.repeat(64),
          after: 'e'.repeat(64),
          gateIds: ['tests'],
          results: [
            {
              gateId: 'tests',
              status: 'failed',
              exitCode: 1,
              durationMs: 10,
              stdoutDigest: 'f'.repeat(64),
              stderrDigest: 'f'.repeat(64),
              outputBytes: 12,
              diagnostics: [],
            },
          ],
          invalidReason: null,
          finishedAt: now,
        },
      ],
      contracts: [],
      archVerify: report,
      knowledgeNotes: [],
      now,
    });
    expect(impact.nodeStatuses['dom:pix'].qualityStatus).toBe('failed');
    expect(impact.plannedMissing).toContain('worker:recovery');
    expect(impact.unplannedAdditions).toContain('src/extra.ts');
  });

  it('produces deterministic ELK layout coordinates and enforces offline HTML/server security', async () => {
    const elk = new ElkLayoutEngine();
    const nodes = [{ id: 'b' }, { id: 'a' }, { id: 'c' }];
    const edges = [
      { id: 'e2', from: 'b', to: 'c' },
      { id: 'e1', from: 'a', to: 'b' },
    ];
    const run1 = await elk.layoutGraph(nodes, edges, 'RIGHT');
    const run2 = await elk.layoutGraph([...nodes].reverse(), [...edges].reverse(), 'RIGHT');
    expect(run1).toEqual(run2);
    expect(run1.a.x).toBeLessThan(run1.b.x);
    expect(run1.b.x).toBeLessThan(run1.c.x);

    const mockSnapshot: ExplorerSnapshot = {
      schemaVersion: 1,
      generatedAt: now,
      project: 'xss</script><script>alert(1)</script>',
      liveMode: false,
      graphSource: 'committed',
      authority: 'none',
      graph: {
        schemaVersion: 1,
        project: 'demo',
        updatedAt: now,
        domains: [],
        nodes: [],
        edges: [],
      },
      workflows: [],
      proposals: [],
      layout: { schemaVersion: 1, updatedAt: now, views: {} },
      elkLayouts: {},
      effectiveLayouts: {},
      impact: {
        schemaVersion: 1,
        generatedAt: now,
        branch: 'main',
        headCommit: 'abc',
        baselineCommit: 'abc',
        proposalId: null,
        dirtyFiles: [],
        addedFiles: [],
        modifiedFiles: [],
        deletedFiles: [],
        plannedImplemented: [],
        plannedMissing: [],
        plannedModified: [],
        unplannedAdditions: [],
        unplannedModifications: [],
        brokenReferences: [],
        impactedWorkflowIds: [],
        nodeStatuses: {},
      },
      archVerify: {
        schemaVersion: 1,
        ok: true,
        checkedAt: now,
        divergences: [],
        warnings: [],
        summary: { nodesChecked: 0, edgesChecked: 0, divergencesCount: 0, warningsCount: 0 },
      },
      workflowVerify: {
        schemaVersion: 1,
        ok: true,
        checkedAt: now,
        divergences: [],
        warnings: [],
        workflows: [],
        summary: { workflowsChecked: 0, divergencesCount: 0, warningsCount: 0 },
      },
      stacks: ['TypeScript'],
      manifests: ['package.json'],
      control: { generatedAt: now, total: 0, contracts: [] },
      runtime: { bindings: [] },
      quality: { specs: 0, runs: 0, passed: 0, failed: 0, invalidated: 0, recentRuns: [] },
      harness: [],
      knowledge: { vaultInitialized: false, privateNotesOmitted: 0, notes: [] },
      intelligence: { patterns: [], metrics: null },
    };

    const html = renderExplorerDashboard(mockSnapshot);
    expect(html).toContain('Agent control');
    expect(html).toContain('Native runtime');
    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).not.toMatch(/https?:\/\/(?:cdn|unpkg|jsdelivr|fonts\.googleapis)/i);

    const { server, url } = await startExplorerLiveServer({
      port: 0,
      getSnapshot: async () => mockSnapshot,
      renderHtml: (s) => renderExplorerDashboard(s),
    });
    try {
      expect(url.startsWith('http://127.0.0.1:')).toBe(true);
      const getRes = await fetch(`${url}/api/snapshot`);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('cache-control')).toBe('no-store');
      const postRes = await fetch(`${url}/api/snapshot`, { method: 'POST' });
      expect(postRes.status).toBe(405);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
