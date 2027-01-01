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
  projectProposalGraph,
  verifyArchGraph,
  verifyWorkflows,
} from '../src/domain/explorer/verify.js';
import { ExplorerService } from '../src/application/explorer/service.js';
import { LocalGitImpact } from '../src/infrastructure/explorer/git-impact.js';
import { LocalExplorerStore } from '../src/infrastructure/explorer/store.js';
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
        baselineValid: true,
        dirtyFiles: ['src/extra.ts'],
        addedFiles: ['src/extra.ts'],
        modifiedFiles: [],
        deletedFiles: [],
        renamedFiles: [],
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
      selectedProposalId: null,
      layout: { schemaVersion: 1, updatedAt: now, views: {} },
      elkLayouts: {},
      effectiveLayouts: {},
      impact: {
        schemaVersion: 1,
        generatedAt: now,
        branch: 'main',
        headCommit: 'abc',
        baselineCommit: 'abc',
        baselineValid: true,
        proposalId: null,
        dirtyFiles: [],
        addedFiles: [],
        modifiedFiles: [],
        deletedFiles: [],
        renamedFiles: [],
        plannedImplemented: [],
        plannedPartial: [],
        plannedMissing: [],
        plannedModified: [],
        plannedRemoved: [],
        unplannedAdditions: [],
        unplannedModifications: [],
        brokenReferences: [],
        impactedWorkflowIds: [],
        nodeStatuses: {},
      },
      proposalImpacts: {},
      scanCoverage: {
        totalSourceFiles: 0,
        scannedFiles: 0,
        truncatedFiles: 0,
        skippedSymlinks: 0,
        skippedUnreadable: 0,
        truncatedSuggestedNodes: 0,
        truncatedSuggestedEdges: 0,
        truncatedNodeFiles: 0,
        astSupportedStacks: ['JavaScript', 'TypeScript'],
        nonAstFilesCount: 0,
        warnings: [],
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

describe('Explorer v0.12.1 audit remediation regressions', () => {
  it('#9 blocks writes and reads when .kyncode ancestor is a symlink escaping repo root', async () => {
    const repo = makeTempRepo();
    const outside = fs.mkdtempSync(join(tmpdir(), 'kyn-explorer-outside-'));
    temps.push(outside);
    fs.symlinkSync(outside, join(repo, '.kyncode'));
    const store = new LocalExplorerStore(repo);
    const prop = validateArchProposal({
      schemaVersion: 1,
      id: 'escape-test',
      title: 'Escape Test',
      objective: 'Should be blocked',
      createdAt: now,
      author: 'human:tester',
      status: 'planned',
      summary: { business: 'Block symlink write', technical: 'Ancestor symlink check' },
      addNodes: [],
      modifyNodes: [],
      removeNodeIds: [],
      addEdges: [],
    });
    await expect(store.saveProposal(prop)).rejects.toThrow(/symlink/i);
    await expect(store.listProposals()).rejects.toThrow(/symlink/i);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('#10 & #16 scanner emits schema-valid suggestedGraph IDs and skips symlinks without aborting', async () => {
    const repo = makeTempRepo();
    const outside = fs.mkdtempSync(join(tmpdir(), 'kyn-explorer-sym-'));
    temps.push(outside);
    fs.writeFileSync(join(outside, 'secret.ts'), 'export const SECRET = 1;\n');
    fs.mkdirSync(join(repo, 'src', 'application', 'very-long-domain-name-alpha-beta-gamma'), {
      recursive: true,
    });
    fs.mkdirSync(join(repo, 'src', 'domain', 'very-long-domain-name-alpha-beta-gamma'), {
      recursive: true,
    });
    const domFile = 'src/domain/very-long-domain-name-alpha-beta-gamma/entity.ts';
    const appFile = 'src/application/very-long-domain-name-alpha-beta-gamma/service.ts';
    const exports90 = Array.from(
      { length: 90 },
      (_, i) => `export function fn${String(i).padStart(3, '0')}() { return ${i}; }`
    ).join('\n');
    fs.writeFileSync(join(repo, domFile), exports90 + '\n');
    fs.writeFileSync(
      join(repo, appFile),
      `import { fn080 } from '../../domain/very-long-domain-name-alpha-beta-gamma/entity.js';\nexport const run = () => fn080();\n`
    );
    fs.symlinkSync(join(outside, 'secret.ts'), join(repo, 'src', 'link.ts'));
    fs.symlinkSync(join(outside, 'missing.ts'), join(repo, 'src', 'broken.ts'));
    execFileSync('git', ['-C', repo, 'add', 'src']);

    const scanner = new LocalProjectScanner(repo, 'audit-demo', () => now);
    const scan = await scanner.scan();
    expect(scan.coverage.skippedSymlinks).toBe(2);
    expect(() => validateArchGraph(scan.suggestedGraph)).not.toThrow();
    expect(scan.suggestedGraph.edges.every((e) => !e.id.includes('>') && e.id.length <= 128)).toBe(
      true
    );

    // #8 symbol past index 80 (fn080) must be found during verification.
    const syms = await scanner.fileSymbols([domFile]);
    expect(syms.get(domFile)?.has('fn080')).toBe(true);
  });

  it('#6 git impact parses staged/committed renames and flags invalid baseline honestly (#21)', async () => {
    const repo = makeTempRepo();
    fs.writeFileSync(join(repo, 'original.ts'), 'export const a = 1;\n');
    execFileSync('git', ['-C', repo, 'add', 'original.ts']);
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-m',
      'init',
    ]);
    const baseSha = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    execFileSync('git', ['-C', repo, 'mv', 'original.ts', 'renamed with space.ts']);
    const gitImpact = new LocalGitImpact(repo);
    const staged = await gitImpact.inspect(baseSha);
    expect(staged.renamedFiles).toEqual([{ from: 'original.ts', to: 'renamed with space.ts' }]);
    expect(staged.dirtyFiles).toContain('original.ts');
    expect(staged.dirtyFiles).toContain('renamed with space.ts');
    expect(staged.dirtyFiles).not.toContain('ginal.ts');
    expect(staged.deletedFiles).toContain('original.ts');
    expect(staged.addedFiles).toContain('renamed with space.ts');

    const bad = await gitImpact.inspect('deadbeefdeadbeef');
    expect(bad.baselineValid).toBe(false);
    expect(bad.baselineWarning).toMatch(/not found/i);
  });

  it('#7 rejects incompatible edge relation and #8 catches missing symbols even when analyzed file exports 0 symbols', async () => {
    const graph = validateArchGraph({
      schemaVersion: 1,
      project: 'demo',
      updatedAt: now,
      domains: [{ id: 'core', label: 'Core', description: 'Core' }],
      nodes: [
        {
          id: 'n1',
          label: 'N1',
          kind: 'service',
          layer: 'application',
          domain: 'core',
          responsibility: 'Uses N2',
          files: ['src/application/n1.ts'],
          symbols: ['ghost'],
          tests: [],
          specIds: [],
          knowledgeRefs: [],
          verificationState: 'verified_code',
          evidence: [],
        },
        {
          id: 'n2',
          label: 'N2',
          kind: 'module',
          layer: 'domain',
          domain: 'core',
          responsibility: 'Domain',
          files: ['src/domain/n2.ts'],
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
          id: 'e-db',
          from: 'n1',
          to: 'n2',
          relation: 'db_access',
          label: 'fake db',
          reason: 'Declared db_access but code only imports',
          evidenceLevel: 'verified_code',
          evidence: [],
        },
      ],
    });
    const report = verifyArchGraph({
      graph,
      scan: {
        schemaVersion: 1,
        scannedAt: now,
        authority: 'none',
        scannerIsProposal: true,
        stacks: ['TypeScript'],
        manifests: [],
        fileCount: 2,
        skippedCount: 0,
        coverage: {
          totalSourceFiles: 2,
          scannedFiles: 2,
          truncatedFiles: 0,
          skippedSymlinks: 0,
          skippedUnreadable: 0,
          truncatedSuggestedNodes: 0,
          truncatedSuggestedEdges: 0,
          truncatedNodeFiles: 0,
          astSupportedStacks: ['JavaScript', 'TypeScript'],
          nonAstFilesCount: 0,
          warnings: [],
        },
        modules: [],
        relations: [
          {
            fromFile: 'src/application/n1.ts',
            toTarget: 'src/domain/n2.ts',
            relation: 'import',
            line: 1,
            label: './n2.js',
            evidenceLevel: 'verified_code',
          },
        ],
        suggestedGraph: graph,
      },
      fileDigests: new Map([
        ['src/application/n1.ts', sha('1')],
        ['src/domain/n2.ts', sha('2')],
      ]),
      fileSymbols: new Map([
        ['src/application/n1.ts', new Set<string>()],
        ['src/domain/n2.ts', new Set<string>()],
      ]),
      knowledgeNotes: [],
      now,
    });
    expect(report.ok).toBe(false);
    expect(report.divergences.some((d) => d.code === 'missing_symbol' && d.targetId === 'n1')).toBe(
      true
    );
    expect(
      report.warnings.some((w) => w.code === 'unverified_edge' && /incompatible/i.test(w.message))
    ).toBe(true);
  });

  it('#4 projects proposal removal/modification in "after", #5 detects partial implementation, #17 ignores completed contracts, #24 marks stale quality', () => {
    const graph = validateArchGraph({
      schemaVersion: 1,
      project: 'demo',
      updatedAt: now,
      domains: [{ id: 'pix', label: 'Pix', description: 'Pix' }],
      nodes: [
        {
          id: 'dom:pix',
          label: 'Pix',
          kind: 'module',
          layer: 'domain',
          domain: 'pix',
          responsibility: 'Old',
          files: ['src/a.ts'],
          symbols: [],
          tests: [],
          specIds: ['spec-1'],
          knowledgeRefs: [],
          verificationState: 'verified_code',
          evidence: [],
        },
        {
          id: 'app:pix',
          label: 'App',
          kind: 'service',
          layer: 'application',
          domain: 'pix',
          responsibility: 'Calls dom:pix',
          files: ['src/app.ts'],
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
          from: 'app:pix',
          to: 'dom:pix',
          relation: 'service_domain',
          label: 'uses',
          reason: 'import',
          evidenceLevel: 'verified_code',
          evidence: [],
        },
      ],
    });
    const proposal = validateArchProposal({
      schemaVersion: 1,
      id: 'prop-1',
      title: 'Replace Pix',
      objective: 'Test after projection',
      createdAt: now,
      author: 'human:dev',
      status: 'planned',
      summary: { business: 'b', technical: 't' },
      addNodes: [
        {
          id: 'new:pix',
          label: 'New Pix',
          kind: 'module',
          layer: 'domain',
          domain: 'pix',
          responsibility: 'Two files',
          files: ['src/new1.ts', 'src/new2.ts'],
          symbols: [],
          tests: [],
          specIds: [],
          knowledgeRefs: [],
          verificationState: 'planned',
          evidence: [],
        },
      ],
      modifyNodes: [{ id: 'app:pix', reason: 'Updated', responsibility: 'New app responsibility' }],
      removeNodeIds: ['dom:pix'],
      addEdges: [],
    });

    const after = projectProposalGraph(graph, proposal, 'after');
    expect(after.nodes.map((n) => n.id).sort()).toEqual(['app:pix', 'new:pix']);
    expect(after.nodes.find((n) => n.id === 'app:pix')?.responsibility).toBe(
      'New app responsibility'
    );
    expect(after.edges).toEqual([]);

    const impact = computeImpact({
      graph,
      workflows: [],
      proposal,
      git: {
        branch: 'main',
        headCommit: 'aaa',
        baselineCommit: 'aaa',
        baselineValid: true,
        dirtyFiles: ['src/new1.ts'],
        addedFiles: ['src/new1.ts'],
        modifiedFiles: [],
        deletedFiles: [],
        renamedFiles: [],
      },
      runs: [],
      contracts: [],
      activeContracts: [
        { id: 'c-done', worktreeId: 'wt-1', status: 'completed', writes: ['src/a.ts'] },
      ],
      currentWorktreeId: 'wt-1',
      currentQualityStates: new Map([['spec-1', { state: 'stale', runId: 'r-1' }]]),
      existingFiles: new Set(['src/a.ts', 'src/app.ts', 'src/new1.ts']),
      archVerify: {
        schemaVersion: 1,
        ok: true,
        checkedAt: now,
        divergences: [],
        warnings: [],
        summary: { nodesChecked: 2, edgesChecked: 1, divergencesCount: 0, warningsCount: 0 },
      },
      knowledgeNotes: [],
      now,
    });
    expect(impact.plannedPartial).toEqual(['new:pix']);
    expect(impact.plannedImplemented).toEqual([]);
    expect(impact.nodeStatuses['dom:pix'].inActiveContractScope).toBe(false);
    expect(impact.nodeStatuses['dom:pix'].qualityStatus).toBe('stale');
  });

  it('#11 requires --from-scan for full scan output, #18 surfaces errors, #23 avoids partial graph write on layout failure', async () => {
    let savedGraph = false;
    const service = new ExplorerService(
      'demo',
      {
        scan: async () => {
          throw new Error('unused');
        },
        fileDigests: async () => new Map(),
        fileSymbols: async () => new Map(),
      },
      {
        loadGraph: async () => null,
        saveGraph: async () => {
          savedGraph = true;
        },
        loadWorkflows: async () => null,
        saveWorkflows: async () => {},
        loadLayout: async () => null,
        saveLayout: async () => {},
        listProposals: async () => [],
        loadProposal: async () => null,
        saveProposal: async () => {},
      },
      {
        inspect: async () => ({
          branch: 'main',
          headCommit: 'aaa',
          baselineCommit: 'aaa',
          baselineValid: true,
          dirtyFiles: [],
          addedFiles: [],
          modifiedFiles: [],
          deletedFiles: [],
          renamedFiles: [],
        }),
      },
      {
        layoutGraph: async () => {
          throw new Error('ELK boom');
        },
      },
      {
        control: {
          report: async () => ({
            generatedAt: now,
            projectId: 'a'.repeat(64),
            worktreeId: 'b'.repeat(64),
            total: 0,
            harnessRuns: 0,
            qualityHistory: { specifications: 0, runs: 0, completions: 0 },
            contracts: [],
          }),
          auditHistory: async () => ({ contracts: [], evidence: [] }),
        },
        runtime: {
          report: async () =>
            ({ generatedAt: now, bindings: [], requests: 0, unmatched: 0 }) as never,
        },
        quality: { auditHistory: async () => ({ specs: [], runs: [], completions: [] }) },
        harness: { list: async () => [] },
        knowledge: {
          snapshotForIntelligence: async () => {
            throw new Error('vault corrupted');
          },
        },
        intelligence: {
          correlate: async () => {
            throw new Error('intel failed');
          },
        },
      },
      () => now
    );

    const fullScanPayload = {
      schemaVersion: 1,
      scannerIsProposal: true,
      suggestedGraph: {
        schemaVersion: 1,
        project: 'demo',
        updatedAt: now,
        domains: [{ id: 'core', label: 'Core', description: 'Core' }],
        nodes: [],
        edges: [],
      },
    };
    await expect(service.applyGraph(fullScanPayload)).rejects.toThrow(/--from-scan/);
    await expect(service.applyGraph(fullScanPayload, { fromScan: true })).rejects.toThrow(
      /ELK boom/
    );
    expect(savedGraph).toBe(false);
  });
});
