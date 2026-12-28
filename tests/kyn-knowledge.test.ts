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
