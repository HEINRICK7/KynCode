import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KnowledgeService } from '../src/application/knowledge/service.js';
import {
  KNOWLEDGE_CATEGORIES,
  KNOWLEDGE_LIMITS,
  indexKnowledgeCorpus,
  parseKnowledgeNote,
  searchKnowledgeCorpus,
  validateKnowledgeRelativePath,
  type KnowledgeConfig,
} from '../src/domain/knowledge/model.js';
import { connectKnowledge } from '../src/infrastructure/knowledge/workspace.js';

const scope = { projectId: 'a'.repeat(64), namespace: 'proj-alpha' };
const sha = (fill: string) => fill.repeat(64);
const temps: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Knowledge Engine domain', () => {
  it('parses safe frontmatter while keeping reviewStatus unreviewed even if status is accepted', () => {
    const content = [
      '---',
      'schemaVersion: 1',
      'id: adr-001',
      'projectId: proj-alpha',
      'type: decision',
      'status: accepted',
      'visibility: project',
      'title: "Persistência local em arquivos"',
      'tags:',
      '  - arquitetura',
      '  - storage',
      'provenance:',
      '  - kind: git',
      '    ref: abc1234',
      '    path: docs/architecture.md',
      '    digest: ' + sha('b'),
      '---',
      '# Persistência local',
      '',
      'Decidimos usar arquivos imutáveis com deduplicação por hash.',
      '',
    ].join('\n');

    const note = parseKnowledgeNote(
      { path: 'decisoes/adr-001.md', content, sha256: sha('c'), bytes: Buffer.byteLength(content) },
      scope
    );

    expect(note).toMatchObject({
      path: 'decisoes/adr-001.md',
      noteId: 'adr-001',
      title: 'Persistência local em arquivos',
      type: 'decision',
      declaredStatus: 'accepted',
      reviewStatus: 'unreviewed',
      visibility: 'project',
      isProposal: false,
      frontmatter: true,
      tags: ['arquitetura', 'storage'],
      provenance: [{ kind: 'git', ref: 'abc1234', path: 'docs/architecture.md', digest: sha('b') }],
    });
  });

  it('infers metadata for plain Markdown without frontmatter', () => {
    const content = '# Runbook de recuperação\nPassos para retomar uma sessão pausada.\n';
    const note = parseKnowledgeNote(
      {
        path: 'runbooks/recovery.md',
        content,
        sha256: sha('d'),
        bytes: Buffer.byteLength(content),
      },
      scope
    );
    expect(note).toMatchObject({
      noteId: 'runbooks/recovery.md',
      title: 'Runbook de recuperação',
      type: 'runbook',
      declaredStatus: 'unverified',
      reviewStatus: 'unreviewed',
      visibility: 'project',
      isProposal: false,
      frontmatter: false,
    });
  });

  it('rejects dangerous YAML, foreign project notes, unsafe paths and credential patterns without echoing secrets', () => {
    const invalidFrontmatters = [
      '---\nschemaVersion: 2\n---\n# Bad version\n',
      '---\ntitle: !!js/function "function(){return 1}"\n---\n# Tag\n',
      '---\na: &anchor valor\nb: *anchor\n---\n# Anchor\n',
      '---\n<<: *base\n---\n# Merge\n',
      '---\n\ttitle: tabbed\n---\n# Tab\n',
      '---\ntitle: A\ntitle: B\n---\n# Dup\n',
      '---\ntitle: unclosed\n# No end\n',
    ];
    for (const content of invalidFrontmatters) {
      expect(() =>
        parseKnowledgeNote(
          { path: 'decisoes/bad.md', content, sha256: sha('e'), bytes: Buffer.byteLength(content) },
          scope
        )
      ).toThrow();
    }

    expect(() =>
      parseKnowledgeNote(
        {
          path: 'decisoes/foreign.md',
          content: '---\nprojectId: other-project\n---\n# Foreign\n',
          sha256: sha('f'),
          bytes: 50,
        },
        scope
      )
    ).toThrow(/foreign/i);

    const leaked = 'sk-example-secret-never-print-12345';
    expect(() =>
      parseKnowledgeNote(
        {
          path: 'licoes/note-body-leak.md',
          content: '# Note\n' + leaked + '\n',
          sha256: sha('1'),
          bytes: 40,
        },
        scope
      )
    ).toThrow(/credential/i);
    try {
      parseKnowledgeNote(
        {
          path: 'licoes/note-body-leak.md',
          content: '# Note\n' + leaked + '\n',
          sha256: sha('1'),
          bytes: 40,
        },
        scope
      );
    } catch (error) {
      expect((error as Error).message).not.toContain(leaked);
    }

    for (const badPath of [
      '../outside.md',
      '/abs/path.md',
      '.obsidian/plugins/plugin.md',
      'decisoes/.hidden.md',
      'decisoes/credentials.md',
      'decisoes/api_key.md',
      'decisoes/note.txt',
      'decisoes\\win.md',
    ]) {
      expect(() => validateKnowledgeRelativePath(badPath)).toThrow();
    }
  });

  it('ranks deterministically via reused Context Engine BM25 and isolates proposals/private notes by default', () => {
    const notes = [
      {
        path: 'decisoes/adr-dedup.md',
        content:
          '---\nid: adr-dedup\nstatus: accepted\n---\n# Deduplicação Pix\nPreservar ordem.\n',
        sha256: sha('2'),
        bytes: 80,
      },
      {
        path: 'propostas/prop-dedup.md',
        content: '# Proposta Pix\nDeduplicação ainda em discussão.\n',
        sha256: sha('3'),
        bytes: 52,
      },
      {
        path: 'licoes/priv-dedup.md',
        content: '---\nvisibility: private\n---\n# Pix privado\nDeduplicação interna.\n',
        sha256: sha('4'),
        bytes: 70,
      },
      {
        path: 'arquitetura/ui.md',
        content: '# Interface\nLayout e componentes visuais.\n',
        sha256: sha('5'),
        bytes: 44,
      },
      {
        path: 'licoes/bad-foreign.md',
        content: '---\nprojectId: outro-projeto\n---\n# Pix vazado\nNão pode aparecer.\n',
        sha256: sha('6'),
        bytes: 66,
      },
    ];

    const indexed = indexKnowledgeCorpus(notes, scope);
    expect(indexed.notes.map((n) => n.path)).toEqual([
      'arquitetura/ui.md',
      'decisoes/adr-dedup.md',
      'propostas/prop-dedup.md',
    ]);
    expect(indexed.omitted).toEqual({ private: 1 });
    expect(indexed.rejected).toEqual([
      { path: 'licoes/bad-foreign.md', reason: 'foreign_project_note' },
    ]);
    const indexedAll = indexKnowledgeCorpus(notes, scope, { includePrivate: true });
    expect(indexedAll.notes.map((n) => n.path)).toEqual([
      'arquitetura/ui.md',
      'decisoes/adr-dedup.md',
      'licoes/priv-dedup.md',
      'propostas/prop-dedup.md',
    ]);

    const defaultSearch = searchKnowledgeCorpus({
      notes,
      projectScope: scope,
      query: 'deduplicação Pix',
    });
    expect(defaultSearch).toMatchObject({
      schemaVersion: 1,
      mode: 'read-only',
      authority: 'none',
      untrustedData: true,
    });
    expect(defaultSearch.results.map((r) => r.path)).toEqual(['decisoes/adr-dedup.md']);
    expect(defaultSearch.results[0]).toMatchObject({
      noteId: 'adr-dedup',
      declaredStatus: 'accepted',
      reviewStatus: 'unreviewed',
      sha256: sha('2'),
      startLine: 1,
      endLine: 6,
    });
    expect(defaultSearch.omitted).toMatchObject({
      proposals: 1,
      private: 1,
      irrelevant: 1,
    });

    const withAll = searchKnowledgeCorpus({
      notes,
      projectScope: scope,
      query: 'deduplicação Pix',
      includeProposals: true,
      includePrivate: true,
      limit: 2,
    });
    expect(withAll.results).toHaveLength(2);
    expect(withAll.omitted.limit).toBe(1);
    expect(withAll.omitted.proposals).toBe(0);
    expect(withAll.omitted.private).toBe(0);
  });
});

describe('Knowledge Engine service and filesystem adapter', () => {
  it('initializes without overwriting existing notes, isolates two projects in one vault, rejects unsafe files and refreshes digest on edit', async () => {
    const base = tempDir('kyn-knowledge-int-');
    const vault = join(base, 'vault');
    const projectA = join(base, 'project-a');
    const projectB = join(base, 'project-b');
    const stateHome = join(base, 'state');
    const outside = join(base, 'outside.md');
    mkdirSync(vault);
    mkdirSync(projectA);
    mkdirSync(projectB);
    mkdirSync(stateHome);
    writeFileSync(outside, '# Secret outside vault\nPix segredo externo.\n');

    const svcA = new KnowledgeService(
      ...(await (async () => {
        const ctx = await connectKnowledge(projectA, stateHome);
        return [ctx.configStore, ctx.vaultGateway, ctx.projectId, ctx.now] as const;
      })())
    );
    const svcB = new KnowledgeService(
      ...(await (async () => {
        const ctx = await connectKnowledge(projectB, stateHome);
        return [ctx.configStore, ctx.vaultGateway, ctx.projectId, ctx.now] as const;
      })())
    );

    const initA = await svcA.init({ vaultPath: vault, namespace: 'alpha' });
    const initB = await svcB.init({ vaultPath: vault, namespace: 'beta' });
    for (const cat of KNOWLEDGE_CATEGORIES) {
      expect(readFileSync).toBeDefined();
      expect(initA.createdDirectories.some((d) => d.endsWith(cat))).toBe(true);
    }
    expect(initA.corpusRoot).not.toBe(initB.corpusRoot);

    const existingNote = join(initA.corpusRoot, 'decisoes', 'adr-1.md');
    const originalBody = '# Decisão Alpha\nEstratégia de fila resiliente.\n';
    writeFileSync(existingNote, originalBody);
    // Re-init is idempotent and preserves existing note content.
    await svcA.init({ vaultPath: vault, namespace: 'alpha' });
    expect(readFileSync(existingNote, 'utf8')).toBe(originalBody);

    // Refuses silent switch to a different vault without update: true.
    const otherVault = join(base, 'vault-2');
    mkdirSync(otherVault);
    await expect(svcA.init({ vaultPath: otherVault, namespace: 'alpha' })).rejects.toThrow(
      /already/i
    );

    // Cross-project note in beta must never appear in alpha.
    writeFileSync(
      join(initB.corpusRoot, 'decisoes', 'adr-beta.md'),
      '# Decisão Beta\nEstratégia de fila exclusiva do projeto beta.\n'
    );

    // Hidden .obsidian, symlink, binary disguised as .md, oversized file, and secret note.
    mkdirSync(join(initA.corpusRoot, '.obsidian', 'plugins'), { recursive: true });
    writeFileSync(join(initA.corpusRoot, '.obsidian', 'plugins', 'evil.md'), '# Fila maliciosa\n');
    symlinkSync(outside, join(initA.corpusRoot, 'referencias', 'escape.md'));
    writeFileSync(
      join(initA.corpusRoot, 'referencias', 'binary.md'),
      Buffer.from([0xff, 0xfe, 0x00, 0x01])
    );
    writeFileSync(
      join(initA.corpusRoot, 'referencias', 'huge.md'),
      'a'.repeat(KNOWLEDGE_LIMITS.maxNoteBytes + 10)
    );
    writeFileSync(
      join(initA.corpusRoot, 'licoes', 'leak.md'),
      '# Cred\napi_key=abcdefghijklmnopqrstuvwxyz\n'
    );

    const idxA1 = await svcA.index();
    expect(idxA1.notes.map((n) => n.path)).toEqual(['decisoes/adr-1.md']);
    expect(JSON.stringify(idxA1)).not.toContain('resiliente');
    expect(JSON.stringify(idxA1)).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(idxA1.skipped.some((s) => s.path === '.obsidian')).toBe(true);
    expect(idxA1.rejected.map((r) => r.path).sort()).toEqual([
      'licoes/leak.md',
      'referencias/binary.md',
      'referencias/escape.md',
      'referencias/huge.md',
    ]);

    const resA = await svcA.search({ query: 'fila' });
    expect(resA.results.map((r) => r.path)).toEqual(['decisoes/adr-1.md']);
    expect(JSON.stringify(resA)).not.toContain('beta');

    // Editing note invalidates previous digest immediately on next index/search.
    const shaBefore = idxA1.notes[0].sha256;
    writeFileSync(existingNote, '# Decisão Alpha\nEstratégia de fila resiliente revisada.\n');
    const idxA2 = await svcA.index();
    expect(idxA2.notes[0].sha256).not.toBe(shaBefore);

    // Ensure KnowledgeConfig type stays strictly read-only.
    const cfg: KnowledgeConfig | null = await (
      await connectKnowledge(projectA, stateHome)
    ).configStore.load();
    expect(cfg?.readOnly).toBe(true);
  });

  it('prevents two projects from sharing the same namespace and rejects missing or tampered owner markers', async () => {
    const base = tempDir('kyn-knowledge-owner-');
    const vault = join(base, 'vault');
    const projectA = join(base, 'project-a');
    const projectB = join(base, 'project-b');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(projectA);
    mkdirSync(projectB);
    mkdirSync(stateHome);

    const ctxA = await connectKnowledge(projectA, stateHome);
    const ctxB = await connectKnowledge(projectB, stateHome);
    const svcA = new KnowledgeService(
      ctxA.configStore,
      ctxA.vaultGateway,
      ctxA.projectId,
      ctxA.now
    );
    const svcB = new KnowledgeService(
      ctxB.configStore,
      ctxB.vaultGateway,
      ctxB.projectId,
      ctxB.now
    );

    const initA = await svcA.init({ vaultPath: vault, namespace: 'shared-ns' });
    await expect(svcB.init({ vaultPath: vault, namespace: 'shared-ns' })).rejects.toThrow(
      /already owned/i
    );

    const ownerFile = join(initA.corpusRoot, '.kyncode-owner.json');
    writeFileSync(
      ownerFile,
      JSON.stringify({
        schemaVersion: 1,
        projectId: 'f'.repeat(64),
        namespace: 'shared-ns',
        claimedAt: '2026-12-28T00:00:00.000Z',
      })
    );
    await expect(svcA.index()).rejects.toThrow(/owner/i);
    await expect(svcA.search({ query: 'fila' })).rejects.toThrow(/owner/i);

    rmSync(ownerFile);
    await expect(svcA.index()).rejects.toThrow(/owner/i);
  });

  it('hides private note metadata completely from default index output', async () => {
    const base = tempDir('kyn-knowledge-priv-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const ctx = await connectKnowledge(project, stateHome);
    const svc = new KnowledgeService(ctx.configStore, ctx.vaultGateway, ctx.projectId, ctx.now);
    const init = await svc.init({ vaultPath: vault, namespace: 'priv-proj' });
    writeFileSync(
      join(init.corpusRoot, 'decisoes', 'publica.md'),
      '# Decisão Pública\nArquitetura aberta.\n'
    );
    writeFileSync(
      join(init.corpusRoot, 'licoes', 'ultra-secreta-path.md'),
      [
        '---',
        'id: nota-ultra-privada',
        'visibility: private',
        'title: "Titulo Confidencial X9"',
        '---',
        '# Conteúdo confidencial',
        'Detalhes internos.',
      ].join('\n')
    );

    const hidden = await svc.index();
    const raw = JSON.stringify(hidden);
    expect(hidden.notes.map((n) => n.path)).toEqual(['decisoes/publica.md']);
    expect(hidden.omitted).toEqual({ private: 1 });
    expect(hidden.passages).toBe(1);
    expect(raw).not.toContain('ultra-secreta-path');
    expect(raw).not.toContain('nota-ultra-privada');
    expect(raw).not.toContain('Titulo Confidencial X9');

    const shown = await svc.index({ includePrivate: true });
    expect(shown.notes.map((n) => n.path)).toEqual([
      'decisoes/publica.md',
      'licoes/ultra-secreta-path.md',
    ]);
    expect(shown.omitted).toEqual({ private: 0 });
  });

  it('enforces global directory scan limits for depth, visited directories, visited entries and reported issues', async () => {
    const base = tempDir('kyn-knowledge-scan-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const ctx = await connectKnowledge(project, stateHome, {
      maxScanDepth: 2,
      maxVisitedDirs: 4,
      maxVisitedEntries: 8,
      maxReportedIssues: 2,
    });
    const svc = new KnowledgeService(ctx.configStore, ctx.vaultGateway, ctx.projectId, ctx.now);
    const init = await svc.init({ vaultPath: vault, namespace: 'scan-proj' });
    mkdirSync(join(init.corpusRoot, 'arquitetura', 'd1', 'd2', 'd3'), { recursive: true });
    writeFileSync(
      join(init.corpusRoot, 'arquitetura', 'd1', 'd2', 'd3', 'deep.md'),
      '# Profundo demais\n'
    );
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(init.corpusRoot, 'referencias', `skip-${i}.bin`), 'raw');
    }

    const idx = await svc.index();
    expect(idx.scan.truncated).toBe(true);
    expect(idx.scan.limitReached).not.toBeNull();
    expect(idx.skipped.length).toBeLessThanOrEqual(2);
    expect(idx.rejected.length).toBeLessThanOrEqual(2);
    expect(idx.scan.visitedEntries).toBeLessThanOrEqual(8);
  });

  it('enforces output budget over the entire formatted JSON response including metadata', async () => {
    const notes = [
      {
        path: 'decisoes/one.md',
        content: '# Deduplicação Um\n' + 'deduplicação '.repeat(35),
        sha256: sha('7'),
        bytes: 500,
      },
      {
        path: 'decisoes/two.md',
        content: '# Deduplicação Dois\n' + 'deduplicação '.repeat(35),
        sha256: sha('8'),
        bytes: 500,
      },
    ];

    expect(() =>
      searchKnowledgeCorpus({
        notes,
        projectScope: scope,
        query: 'deduplicação',
        maxChars: 200,
      })
    ).toThrow(/mandatory/i);

    const single = searchKnowledgeCorpus({
      notes: [notes[0]],
      projectScope: scope,
      query: 'deduplicação',
      maxChars: 12_000,
    });
    const budgetForOne = JSON.stringify(single, null, 2).length + 60;
    const bounded = searchKnowledgeCorpus({
      notes,
      projectScope: scope,
      query: 'deduplicação',
      maxChars: budgetForOne,
    });
    const serialized = JSON.stringify(bounded, null, 2);
    expect(serialized.length).toBeLessThanOrEqual(budgetForOne);
    expect(bounded.results.length).toBe(1);
    expect(bounded.omitted.budget).toBe(1);
    expect(bounded.coverage.budgetScope).toBe('full-json-response');
    expect(bounded.coverage.responseChars).toBe(serialized.length);
  });
});

describe('Knowledge Engine governance v0.10.0 (propose, review, export, context)', () => {
  it('supports proposals, human review with anti-self-approval, external edit invalidation, revocation, export and selective context', async () => {
    const base = tempDir('kyn-knowledge-gov-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const ctx = await connectKnowledge(project, stateHome);
    const svc = new KnowledgeService(
      ctx.configStore,
      ctx.vaultGateway,
      ctx.projectId,
      ctx.now,
      ctx.proposalStore,
      ctx.reviewStore,
      ctx.newId,
      ctx.worktreeId
    );
    const init = await svc.init({ vaultPath: vault, namespace: 'gov-proj' });

    // Missing provenance rejected.
    await expect(
      svc.propose({
        id: 'adr-no-prov',
        type: 'decision',
        title: 'Sem proveniência',
        visibility: 'project',
        author: 'agent:codex',
        authorRole: 'agent',
        summary: 'Tentativa sem evidência',
        body: 'Corpo.',
        provenance: [],
      })
    ).rejects.toThrow(/provenance/i);

    // Credential rejected without leaking secret.
    const leaked = 'sk-example-proposal-secret-99999';
    await expect(
      svc.propose({
        id: 'adr-secret',
        type: 'decision',
        title: 'Com segredo',
        visibility: 'project',
        author: 'agent:codex',
        authorRole: 'agent',
        summary: 'Resumo',
        body: 'Token ' + leaked,
        provenance: [{ kind: 'git', ref: 'HEAD', path: 'docs/architecture.md' }],
      })
    ).rejects.toThrow(/credential/i);

    // Valid proposal creates propostas/<id>.md with status: proposed and unreviewed status.
    const proposal = await svc.propose({
      id: 'adr-fila-idempotente',
      type: 'decision',
      title: 'Fila idempotente',
      visibility: 'project',
      author: 'human:alice',
      authorRole: 'human',
      summary: 'Deduplicar mensagens na fila antes de processar pagamentos.',
      body: '# Fila idempotente\n\nUsar chave única para deduplicação de eventos Pix.\n',
      tags: ['fila', 'pix'],
      provenance: [{ kind: 'git', ref: 'abc1234', path: 'docs/architecture.md' }],
    });
    expect(proposal.path).toBe('propostas/adr-fila-idempotente.md');
    expect(proposal.reviewStatus).toBe('unreviewed');
    const noteFile = join(init.corpusRoot, proposal.path);
    const noteText = readFileSync(noteFile, 'utf8');
    expect(noteText).toContain('status: proposed');
    expect(noteText).not.toContain('status: accepted');

    // Duplicate proposal fails.
    await expect(
      svc.propose({
        id: 'adr-fila-idempotente',
        type: 'decision',
        title: 'Fila idempotente duplicada',
        visibility: 'project',
        author: 'human:alice',
        authorRole: 'human',
        summary: 'Duplicada',
        body: 'Duplicada.',
        provenance: [{ kind: 'git', ref: 'abc1234' }],
      })
    ).rejects.toThrow(/already exists|duplicate/i);

    // Agent self-approval and author self-approval MUST fail.
    for (const badReviewer of [
      'agent:codex',
      'codex',
      'claude',
      'antigravity',
      'gemini',
      'copilot',
      'assistant',
      'human:alice',
    ]) {
      await expect(
        svc.review({
          path: proposal.path,
          decision: 'approve',
          digest: proposal.contentDigest,
          reviewer: badReviewer,
          note: 'Tentativa indevida',
        })
      ).rejects.toThrow(/self-approval|agent/i);
    }

    // Stale digest rejected.
    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: sha('0'),
        reviewer: 'human:bob',
        note: 'Digest errado',
      })
    ).rejects.toThrow(/digest/i);

    // Export refuses unreviewed note.
    await expect(svc.export({ paths: [proposal.path] })).rejects.toThrow(/approved/i);

    // Independent human review approves exact digest.
    const approved = await svc.review({
      path: proposal.path,
      decision: 'approve',
      digest: proposal.contentDigest,
      reviewer: 'human:bob',
      note: 'Revisado contra evidência Git',
    });
    expect(approved.reviewStatus).toBe('approved');

    // Index and default search reflect approved status while keeping authority: none.
    const idxApproved = await svc.index();
    const indexedProposal = idxApproved.notes.find((n) => n.path === proposal.path);
    expect(indexedProposal?.reviewStatus).toBe('approved');
    expect(indexedProposal?.reviewReceiptId).toBe(approved.receipt.id);
    expect(idxApproved.authority).toBe('none');
    const searchApproved = await svc.search({ query: 'deduplicação Pix' });
    const searchedProposal = searchApproved.results.find((r) => r.path === proposal.path);
    expect(searchedProposal?.reviewStatus).toBe('approved');
    expect(searchedProposal?.reviewReceiptId).toBe(approved.receipt.id);
    expect(searchApproved.authority).toBe('none');

    // Context selection includes ONLY approved project notes.
    const privProposal = await svc.propose({
      id: 'nota-privada-pix',
      type: 'lesson',
      title: 'Privada Pix',
      visibility: 'private',
      author: 'human:alice',
      authorRole: 'human',
      summary: 'Lição privada sobre Pix',
      body: '# Privada Pix\nDeduplicação interna secreta.\n',
      provenance: [{ kind: 'handoff', ref: 'cp-1' }],
    });
    await svc.review({
      path: privProposal.path,
      decision: 'approve',
      digest: privProposal.contentDigest,
      reviewer: 'human:bob',
      note: 'Aprovada mas continua privada',
    });
    // Export strictly refuses private notes even when approved and deduplicates repeated paths.
    await expect(svc.export({ paths: [privProposal.path] })).rejects.toThrow(/private/i);
    const exported = await svc.export({ paths: [proposal.path, proposal.path] });
    expect(exported.notes.map((n) => n.path)).toEqual([proposal.path]);
    expect(exported.budgetScope).toBe('full-json-response');
    expect(JSON.stringify(exported, null, 2).length).toBeLessThanOrEqual(exported.maxChars);

    const ctxSelect = await svc.selectForContext({ task: 'deduplicação Pix fila' });
    expect(ctxSelect.passages.map((p) => p.path)).toEqual([proposal.path]);
    expect(ctxSelect.omitted.private).toBe(1);

    // External Obsidian edit immediately invalidates prior approval -> stale.
    writeFileSync(noteFile, noteText + '\nEdição externa sem nova revisão.\n');
    const idxStale = await svc.index();
    expect(idxStale.notes.find((n) => n.path === proposal.path)?.reviewStatus).toBe('stale');
    const searchStale = await svc.search({ query: 'deduplicação Pix' });
    expect(searchStale.results.some((r) => r.path === proposal.path)).toBe(false);
    await expect(svc.export({ paths: [proposal.path] })).rejects.toThrow(/stale|approved/i);
    const ctxStale = await svc.selectForContext({ task: 'deduplicação Pix fila' });
    expect(ctxStale.passages).toHaveLength(0);
    expect(ctxStale.omitted.stale).toBe(1);

    // Revocation transitions latest status to revoked and removes from default search.
    const newSha = idxStale.notes.find((n) => n.path === proposal.path)!.sha256;
    const revoked = await svc.review({
      path: proposal.path,
      decision: 'revoke',
      digest: newSha,
      reviewer: 'human:bob',
      note: 'Revogada após alteração externa',
    });
    expect(revoked.reviewStatus).toBe('revoked');
    expect(revoked.receipt.sequence).toBe(2);
    const idxRevoked = await svc.index();
    expect(idxRevoked.notes.find((n) => n.path === proposal.path)?.reviewStatus).toBe('revoked');
    const searchRevoked = await svc.search({ query: 'deduplicação Pix' });
    expect(searchRevoked.results.some((r) => r.path === proposal.path)).toBe(false);
  });

  it('orders same-millisecond approve and revoke receipts deterministically by sequence', async () => {
    const base = tempDir('kyn-knowledge-seq-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const fixedNow = () => '2026-12-28T12:00:00.000Z';
    const ctx = await connectKnowledge(project, stateHome);
    const svc = new KnowledgeService(
      ctx.configStore,
      ctx.vaultGateway,
      ctx.projectId,
      fixedNow,
      ctx.proposalStore,
      ctx.reviewStore,
      ctx.newId,
      ctx.worktreeId
    );
    await svc.init({ vaultPath: vault, namespace: 'seq-proj' });
    const prop = await svc.propose({
      id: 'adr-seq-order',
      type: 'decision',
      title: 'Ordem monotônica',
      visibility: 'project',
      author: 'human:alice',
      authorRole: 'human',
      summary: 'Testar desempate no mesmo milissegundo.',
      body: '# Ordem monotônica\nGarantir sequência determinística.\n',
      provenance: [{ kind: 'git', ref: 'HEAD' }],
    });

    const approved = await svc.review({
      path: prop.path,
      decision: 'approve',
      digest: prop.contentDigest,
      reviewer: 'human:bob',
      note: 'Primeira revisão',
    });
    const revoked = await svc.review({
      path: prop.path,
      decision: 'revoke',
      digest: prop.contentDigest,
      reviewer: 'human:bob',
      note: 'Revogação no mesmo instante',
    });

    expect(approved.receipt.sequence).toBe(1);
    expect(revoked.receipt.sequence).toBe(2);
    expect(approved.receipt.recordedAt).toBe(revoked.receipt.recordedAt);
    const idx = await svc.index();
    expect(idx.notes.find((n) => n.path === prop.path)?.reviewStatus).toBe('revoked');
  });
});
