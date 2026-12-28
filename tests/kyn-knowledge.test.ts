import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
  type KnowledgeProposalRecord,
} from '../src/domain/knowledge/model.js';
import { connectKnowledge } from '../src/infrastructure/knowledge/workspace.js';
import { reviewerPublicKey } from '../src/infrastructure/runtime/workspace.js';

function makeEd25519Keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyDerBase64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    signChallenge: (challenge: string) =>
      sign(null, Buffer.from(challenge, 'utf8'), privateKey).toString('base64'),
  };
}

async function createService(project: string, stateHome?: string, now?: () => string) {
  const ctx = await connectKnowledge(project, stateHome);
  return {
    ctx,
    svc: new KnowledgeService(
      ctx.configStore,
      ctx.vaultGateway,
      ctx.projectId,
      now ?? ctx.now,
      ctx.proposalStore,
      ctx.reviewStore,
      ctx.newId,
      ctx.worktreeId,
      ctx.reviewerStore,
      ctx.signatures,
      ctx.hash,
      ctx.stableId,
      ctx.authorityStore,
      ctx.headStore,
      ctx.anchorGateway,
      ctx.legacyV1Inspector
    ),
  };
}

async function enrollReviewer(
  svc: KnowledgeService,
  authority: ReturnType<typeof makeEd25519Keypair>,
  reviewer: string,
  keypair: ReturnType<typeof makeEd25519Keypair>
) {
  const ch = await svc.reviewerEnrollmentChallenge({
    reviewer,
    publicKey: keypair.publicKeyDerBase64,
  });
  return svc.registerReviewer({
    reviewer,
    publicKey: keypair.publicKeyDerBase64,
    authoritySignature: authority.signChallenge(ch.challenge),
  });
}

async function signReview(
  svc: KnowledgeService,
  keypair: ReturnType<typeof makeEd25519Keypair>,
  input: {
    path: string;
    decision: 'approve' | 'reject' | 'revoke';
    digest: string;
    reviewer: string;
    note: string;
    recordedAt?: string;
    headAnchorPath?: string;
  }
) {
  const challenge = await svc.reviewChallenge({
    path: input.path,
    decision: input.decision,
    digest: input.digest,
    reviewer: input.reviewer,
    note: input.note,
    recordedAt: input.recordedAt,
    headAnchorPath: input.headAnchorPath,
  });
  const signature = keypair.signChallenge(challenge.challenge);
  return {
    challenge,
    signature,
    result: await svc.review({
      ...input,
      note: challenge.note,
      recordedAt: challenge.recordedAt,
      signature,
    }),
  };
}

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

describe('Knowledge Engine governance v0.10.1 (authority, full metadata signing, rollback protection)', () => {
  it('enforces authority-signed reviewer enrollment, full metadata Ed25519 signatures, replay/tamper guards and layered rollback protection', async () => {
    const base = tempDir('kyn-knowledge-gov-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    const anchorFile = join(base, 'external-head-anchor.json');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const authority = makeEd25519Keypair();
    const rogueAuthority = makeEd25519Keypair();
    const alice = makeEd25519Keypair();
    const bob = makeEd25519Keypair();
    const attacker = makeEd25519Keypair();

    // Refuse private PEM in reviewerPublicKey loader.
    const privatePemPath = join(base, 'priv.pem');
    writeFileSync(privatePemPath, bob.privateKeyPem);
    await expect(reviewerPublicKey(privatePemPath)).rejects.toThrow(/public PEM/i);

    const { ctx, svc } = await createService(project, stateHome);
    const init = await svc.init({ vaultPath: vault, namespace: 'gov-proj' });

    // Reviewer enrollment fails before authority is configured.
    await expect(
      svc.reviewerEnrollmentChallenge({ reviewer: 'human:bob', publicKey: bob.publicKeyDerBase64 })
    ).rejects.toThrow(/authority/i);

    const auth = await svc.initAuthority({
      publicKey: authority.publicKeyDerBase64,
      writeRepoPin: true,
    });
    expect(auth.pinnedInRepo).toBe(true);
    // Authority is immutable and pinned in repo.
    await expect(
      svc.initAuthority({ publicKey: rogueAuthority.publicKeyDerBase64 })
    ).rejects.toThrow(/does not match pinned/i);
    await expect(svc.initAuthority({ publicKey: authority.publicKeyDerBase64 })).rejects.toThrow(
      /already configured/i
    );

    // Agent identities rejected when creating enrollment challenge.
    for (const badReviewer of [
      'agent:codex',
      'codex',
      'claude',
      'antigravity',
      'gemini',
      'copilot',
      'assistant',
    ]) {
      await expect(
        svc.reviewerEnrollmentChallenge({
          reviewer: badReviewer,
          publicKey: bob.publicKeyDerBase64,
        })
      ).rejects.toThrow(/self-approval|agent/i);
    }

    // Rogue self-signed/wrong-authority enrollment rejected.
    const bobEnrollCh = await svc.reviewerEnrollmentChallenge({
      reviewer: 'human:bob',
      publicKey: bob.publicKeyDerBase64,
    });
    await expect(
      svc.registerReviewer({
        reviewer: 'human:bob',
        publicKey: bob.publicKeyDerBase64,
        authoritySignature: rogueAuthority.signChallenge(bobEnrollCh.challenge),
      })
    ).rejects.toThrow(/authority/i);

    await enrollReviewer(svc, authority, 'human:alice', alice);
    await enrollReviewer(svc, authority, 'human:bob', bob);
    // Reviewer keys are immutable.
    await expect(enrollReviewer(svc, authority, 'human:bob', attacker)).rejects.toThrow(
      /already registered/i
    );
    expect((await svc.listReviewers()).map((r) => r.reviewer).sort()).toEqual([
      'human:alice',
      'human:bob',
    ]);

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

    // Valid proposal creates propostas/<id>.md with status: proposed, author metadata, and unreviewed status.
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
    expect(proposal.vaultId).toBe(init.vaultId);
    expect(proposal.reviewStatus).toBe('unreviewed');
    const noteFile = join(init.corpusRoot, proposal.path);
    const noteText = readFileSync(noteFile, 'utf8');
    expect(noteText).toContain('status: proposed');
    expect(noteText).toContain('author: "human:alice"');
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

    // Proposal author cannot self-approve even if enrolled by authority.
    await expect(
      svc.reviewChallenge({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:alice',
        note: 'Tentativa autoaprovação',
      })
    ).rejects.toThrow(/self-approval/i);

    // Unregistered human reviewer rejected.
    await expect(
      svc.reviewChallenge({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:ghost',
        note: 'Fantasma',
      })
    ).rejects.toThrow(/not registered/i);

    // Stale digest rejected.
    await expect(
      svc.reviewChallenge({
        path: proposal.path,
        decision: 'approve',
        digest: sha('0'),
        reviewer: 'human:bob',
        note: 'Digest errado',
      })
    ).rejects.toThrow(/digest/i);

    // Full metadata signing checks: wrong key, runtime domain replay, malformed sig, note/recordedAt swap, decision replay.
    const approveChallenge = await svc.reviewChallenge({
      path: proposal.path,
      decision: 'approve',
      digest: proposal.contentDigest,
      reviewer: 'human:bob',
      note: 'Revisado contra evidência Git',
    });
    const wrongSig = attacker.signChallenge(approveChallenge.challenge);
    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:bob',
        signature: wrongSig,
        note: approveChallenge.note,
        recordedAt: approveChallenge.recordedAt,
      })
    ).rejects.toThrow(/invalid Ed25519 signature/i);

    const approveSig = bob.signChallenge(approveChallenge.challenge);
    // Swapping note (justificativa) invalidates signature!
    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:bob',
        signature: approveSig,
        note: 'Justificativa alterada após assinatura',
        recordedAt: approveChallenge.recordedAt,
      })
    ).rejects.toThrow(/invalid Ed25519 signature/i);

    // Swapping recordedAt invalidates signature!
    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:bob',
        signature: approveSig,
        note: approveChallenge.note,
        recordedAt: '2026-12-28T23:59:59.000Z',
      })
    ).rejects.toThrow(/invalid Ed25519 signature/i);

    const runtimeDomainChallenge = ctx.hash([
      'kyncode:runtime-signature:v1',
      approveChallenge.projectId,
      approveChallenge.vaultId,
      approveChallenge.path,
    ]);
    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:bob',
        signature: bob.signChallenge(runtimeDomainChallenge),
        note: approveChallenge.note,
        recordedAt: approveChallenge.recordedAt,
      })
    ).rejects.toThrow(/invalid Ed25519 signature/i);

    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:bob',
        signature: 'not-a-valid-signature',
        note: approveChallenge.note,
        recordedAt: approveChallenge.recordedAt,
      })
    ).rejects.toThrow(/signature/i);

    const rejectChallenge = await svc.reviewChallenge({
      path: proposal.path,
      decision: 'reject',
      digest: proposal.contentDigest,
      reviewer: 'human:bob',
      note: 'Rejeitada',
    });
    await expect(
      svc.review({
        path: proposal.path,
        decision: 'approve',
        digest: proposal.contentDigest,
        reviewer: 'human:bob',
        signature: bob.signChallenge(rejectChallenge.challenge),
        note: rejectChallenge.note,
        recordedAt: rejectChallenge.recordedAt,
      })
    ).rejects.toThrow(/invalid Ed25519 signature/i);

    // Export refuses unreviewed note.
    await expect(svc.export({ paths: [proposal.path] })).rejects.toThrow(/approved/i);

    // Valid Ed25519 approval succeeds.
    const approved = await svc.review({
      path: proposal.path,
      decision: 'approve',
      digest: proposal.contentDigest,
      reviewer: 'human:bob',
      signature: approveSig,
      note: approveChallenge.note,
      recordedAt: approveChallenge.recordedAt,
    });
    expect(approved.reviewStatus).toBe('approved');
    expect(approved.receipt.sequence).toBe(1);

    const idxApproved = await svc.index();
    expect(idxApproved.notes.find((n) => n.path === proposal.path)?.reviewStatus).toBe('approved');
    expect(idxApproved.authority).toBe('none');
    expect(
      (await svc.search({ query: 'deduplicação Pix' })).results.find(
        (r) => r.path === proposal.path
      )?.reviewStatus
    ).toBe('approved');

    // Approved private proposal stays forbidden from export and context selection.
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
    await signReview(svc, bob, {
      path: privProposal.path,
      decision: 'approve',
      digest: privProposal.contentDigest,
      reviewer: 'human:bob',
      note: 'Aprovada mas continua privada',
    });
    await expect(svc.export({ paths: [privProposal.path] })).rejects.toThrow(/private/i);
    const exported = await svc.export({ paths: [proposal.path, proposal.path] });
    expect(exported.notes.map((n) => n.path)).toEqual([proposal.path]);
    expect(exported.budgetScope).toBe('full-json-response');
    expect(JSON.stringify(exported, null, 2).length).toBeLessThanOrEqual(exported.maxChars);

    // External Obsidian edit turns note stale -> revoke as sequence 2.
    writeFileSync(noteFile, noteText + '\nEdição externa sem nova revisão.\n');
    const idxStale = await svc.index();
    const newSha = idxStale.notes.find((n) => n.path === proposal.path)!.sha256;
    expect(idxStale.notes.find((n) => n.path === proposal.path)?.reviewStatus).toBe('stale');
    const { result: revoked } = await signReview(svc, bob, {
      path: proposal.path,
      decision: 'revoke',
      digest: newSha,
      reviewer: 'human:bob',
      note: 'Revogada após alteração externa',
    });
    expect(revoked.reviewStatus).toBe('revoked');
    expect(revoked.receipt.sequence).toBe(2);

    // Anchor current verified chain head externally with authority key and pin it.
    const headCh = await svc.headAnchorChallenge();
    await expect(
      svc.anchorHead({
        anchoredAt: headCh.anchoredAt,
        signature: rogueAuthority.signChallenge(headCh.challenge),
        outPath: anchorFile,
        pin: true,
      })
    ).rejects.toThrow(/authority/i);
    await svc.anchorHead({
      anchoredAt: headCh.anchoredAt,
      signature: authority.signChallenge(headCh.challenge),
      outPath: anchorFile,
      pin: true,
    });
    expect((await svc.verifyHeadAnchor(anchorFile)).verified).toBe(true);

    // Tampering note (justificativa), recordedAt, or worktreeId on stored receipt fails closed!
    const storageRoot = join(
      ctx.workspace.storage.base,
      ...ctx.workspace.storage.prefix,
      'knowledge',
      'v2'
    );
    const reviewsDir = join(storageRoot, 'reviews');
    const headsDir = join(storageRoot, 'heads');
    const mirrorPath = join(init.corpusRoot, '.kyncode-chain-head.json');
    const receipt1Path = join(reviewsDir, `${approved.receipt.id}.json`);
    const receipt2Path = join(reviewsDir, `${revoked.receipt.id}.json`);
    const receipt1Orig = readFileSync(receipt1Path, 'utf8');
    const receipt2Orig = readFileSync(receipt2Path, 'utf8');
    const mirrorOrig = readFileSync(mirrorPath, 'utf8');

    for (const patch of [
      { note: 'Justificativa adulterada' },
      { recordedAt: '2026-12-28T00:00:00.000Z' },
      { worktreeId: sha('9') },
    ]) {
      const tampered = { ...JSON.parse(receipt1Orig), ...patch };
      writeFileSync(receipt1Path, JSON.stringify(tampered) + '\n', { mode: 0o600 });
      await expect(svc.index()).rejects.toThrow(/tampered|challenge|signature/i);
    }
    writeFileSync(receipt1Path, receipt1Orig, { mode: 0o600 });

    // Tail truncation: delete latest revoke receipt (sequence 2).
    // Layer 1: caught by local high-water heads/.
    rmSync(receipt2Path);
    await expect(svc.index()).rejects.toThrow(/rollback/i);

    // Layer 2: wipe local heads/ -> still caught by vault .kyncode-chain-head.json!
    const headBackup = new Map(
      readdirSync(headsDir).map((f) => [f, readFileSync(join(headsDir, f), 'utf8')])
    );
    rmSync(headsDir, { recursive: true, force: true });
    await expect(svc.index()).rejects.toThrow(/rollback/i);

    // Layer 3: wipe vault mirror too -> still caught by external authority-signed head anchor!
    rmSync(mirrorPath);
    await expect(svc.index()).rejects.toThrow(/rollback/i);
    await expect(svc.export()).rejects.toThrow(/rollback/i);

    // Restore receipt 2, mirror, and heads/.
    writeFileSync(receipt2Path, receipt2Orig, { mode: 0o600 });
    writeFileSync(mirrorPath, mirrorOrig, { mode: 0o600 });
    mkdirSync(headsDir, { recursive: true, mode: 0o700 });
    for (const [f, content] of headBackup) {
      writeFileSync(join(headsDir, f), content, { mode: 0o600 });
    }
    expect((await svc.index()).notes.find((n) => n.path === proposal.path)?.reviewStatus).toBe(
      'revoked'
    );

    // Tampering Git-tracked .kyncode/knowledge-trust.json to a different authority fails closed.
    const repoPinPath = join(project, '.kyncode', 'knowledge-trust.json');
    const repoPinOrig = readFileSync(repoPinPath, 'utf8');
    writeFileSync(
      repoPinPath,
      JSON.stringify({ schemaVersion: 1, authorityPublicKey: rogueAuthority.publicKeyDerBase64 })
    );
    await expect(svc.index()).rejects.toThrow(/mismatch/i);
    writeFileSync(repoPinPath, repoPinOrig);
  });

  it('orders same-millisecond approve and revoke receipts deterministically by sequence', async () => {
    const base = tempDir('kyn-knowledge-seq-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const authority = makeEd25519Keypair();
    const bob = makeEd25519Keypair();
    const fixedNow = () => '2026-12-28T12:00:00.000Z';
    const { svc } = await createService(project, stateHome, fixedNow);
    await svc.init({ vaultPath: vault, namespace: 'seq-proj' });
    await svc.initAuthority({ publicKey: authority.publicKeyDerBase64 });
    await enrollReviewer(svc, authority, 'human:bob', bob);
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

    const { result: approved } = await signReview(svc, bob, {
      path: prop.path,
      decision: 'approve',
      digest: prop.contentDigest,
      reviewer: 'human:bob',
      note: 'Primeira revisão',
    });
    const { result: revoked } = await signReview(svc, bob, {
      path: prop.path,
      decision: 'revoke',
      digest: prop.contentDigest,
      reviewer: 'human:bob',
      note: 'Revogação no mesmo instante',
    });

    expect(approved.receipt.sequence).toBe(1);
    expect(revoked.receipt.sequence).toBe(2);
    expect(revoked.receipt.previousReceiptId).toBe(approved.receipt.id);
    expect(approved.receipt.recordedAt).toBe(revoked.receipt.recordedAt);
    expect((await svc.index()).notes.find((n) => n.path === prop.path)?.reviewStatus).toBe(
      'revoked'
    );
  });

  it('invalidates approvals on vault switch and rejects replaying vault 1 signatures in vault 2', async () => {
    const base = tempDir('kyn-knowledge-vault-switch-');
    const vault1 = join(base, 'vault-1');
    const vault2 = join(base, 'vault-2');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault1);
    mkdirSync(vault2);
    mkdirSync(project);
    mkdirSync(stateHome);

    const authority = makeEd25519Keypair();
    const bob = makeEd25519Keypair();
    const { svc } = await createService(project, stateHome);
    const init1 = await svc.init({ vaultPath: vault1, namespace: 'switch-proj' });
    await svc.initAuthority({ publicKey: authority.publicKeyDerBase64 });
    await enrollReviewer(svc, authority, 'human:bob', bob);

    const prop = await svc.propose({
      id: 'adr-vault-bound',
      type: 'decision',
      title: 'Vinculada ao vault',
      visibility: 'project',
      author: 'human:alice',
      authorRole: 'human',
      summary: 'Aprovação vale somente no vault 1.',
      body: '# Vinculada ao vault\nConteúdo idêntico em dois vaults.\n',
      provenance: [{ kind: 'git', ref: 'HEAD' }],
    });
    const { challenge: v1Ch, signature: v1Sig } = await signReview(svc, bob, {
      path: prop.path,
      decision: 'approve',
      digest: prop.contentDigest,
      reviewer: 'human:bob',
      note: 'Aprovada no vault 1',
    });
    expect((await svc.index()).notes.find((n) => n.path === prop.path)?.reviewStatus).toBe(
      'approved'
    );

    const init2 = await svc.init({ vaultPath: vault2, namespace: 'switch-proj', update: true });
    expect(init2.vaultId).not.toBe(init1.vaultId);
    writeFileSync(
      join(init2.corpusRoot, prop.path),
      readFileSync(join(init1.corpusRoot, prop.path), 'utf8')
    );

    expect((await svc.index()).notes.find((n) => n.path === prop.path)?.reviewStatus).toBe(
      'unreviewed'
    );
    await expect(svc.export({ paths: [prop.path] })).rejects.toThrow(/approved/i);
    expect((await svc.selectForContext({ task: 'vinculada vault' })).passages).toHaveLength(0);

    expect((await svc.recoverOrphanProposals()).recovered.map((r) => r.path)).toEqual([prop.path]);

    await expect(
      svc.review({
        path: prop.path,
        decision: 'approve',
        digest: prop.contentDigest,
        reviewer: 'human:bob',
        signature: v1Sig,
        note: v1Ch.note,
        recordedAt: v1Ch.recordedAt,
      })
    ).rejects.toThrow(/invalid Ed25519 signature/i);
  });

  it('serializes concurrent reviews across two Git worktrees atomically via deterministic sequence slot', async () => {
    const base = tempDir('kyn-knowledge-race-');
    const vault = join(base, 'vault');
    const repo = join(base, 'repo');
    const workerB = join(base, 'worker-b');
    mkdirSync(vault);
    mkdirSync(repo);

    execFileSync('git', ['-C', repo, 'init', '-b', 'main']);
    writeFileSync(join(repo, 'README.md'), '# Race test\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-m',
      'init',
    ]);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-b', 'worker-b', workerB]);

    const authority = makeEd25519Keypair();
    const bob = makeEd25519Keypair();
    const carol = makeEd25519Keypair();
    const { svc: svcA } = await createService(repo);
    const { svc: svcB } = await createService(workerB);

    await svcA.init({ vaultPath: vault, namespace: 'race-proj' });
    await svcA.initAuthority({ publicKey: authority.publicKeyDerBase64 });
    await enrollReviewer(svcA, authority, 'human:bob', bob);
    await enrollReviewer(svcA, authority, 'human:carol', carol);

    const prop = await svcA.propose({
      id: 'adr-concorrencia',
      type: 'decision',
      title: 'Concorrência de revisão',
      visibility: 'project',
      author: 'human:alice',
      authorRole: 'human',
      summary: 'Garantir atomicidade entre worktrees.',
      body: '# Concorrência\nSem colisão de sequência.\n',
      provenance: [{ kind: 'git', ref: 'HEAD' }],
    });

    const chBob = await svcA.reviewChallenge({
      path: prop.path,
      decision: 'approve',
      digest: prop.contentDigest,
      reviewer: 'human:bob',
      note: 'Bob concorrente',
    });
    const chCarol = await svcB.reviewChallenge({
      path: prop.path,
      decision: 'reject',
      digest: prop.contentDigest,
      reviewer: 'human:carol',
      note: 'Carol concorrente',
    });
    expect(chBob.sequence).toBe(1);
    expect(chCarol.sequence).toBe(1);

    const outcomes = await Promise.allSettled([
      svcA.review({
        path: prop.path,
        decision: 'approve',
        digest: prop.contentDigest,
        reviewer: 'human:bob',
        signature: bob.signChallenge(chBob.challenge),
        note: chBob.note,
        recordedAt: chBob.recordedAt,
      }),
      svcB.review({
        path: prop.path,
        decision: 'reject',
        digest: prop.contentDigest,
        reviewer: 'human:carol',
        signature: carol.signChallenge(chCarol.challenge),
        note: chCarol.note,
        recordedAt: chCarol.recordedAt,
      }),
    ]);

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toMatch(/concurrent|conflict/i);

    const winner = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof svcA.review>>>)
      .value;
    const loserReviewer = winner.receipt.reviewer === 'human:bob' ? 'human:carol' : 'human:bob';
    const loserKey = loserReviewer === 'human:bob' ? bob : carol;
    const loserSvc = loserReviewer === 'human:bob' ? svcA : svcB;
    const loserDecision = loserReviewer === 'human:bob' ? 'approve' : 'reject';

    const { result: second } = await signReview(loserSvc, loserKey, {
      path: prop.path,
      decision: loserDecision,
      digest: prop.contentDigest,
      reviewer: loserReviewer,
      note: 'Retry após conflito',
    });
    expect(second.receipt.sequence).toBe(2);
    expect(second.receipt.previousReceiptId).toBe(winner.receipt.id);
  });

  it('rolls back failed proposal writes and safely recovers orphan proposals without overwriting', async () => {
    const base = tempDir('kyn-knowledge-orphan-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);

    const authority = makeEd25519Keypair();
    const bob = makeEd25519Keypair();
    const { ctx, svc } = await createService(project, stateHome);
    const init = await svc.init({ vaultPath: vault, namespace: 'orphan-proj' });
    await svc.initAuthority({ publicKey: authority.publicKeyDerBase64 });
    await enrollReviewer(svc, authority, 'human:bob', bob);

    const failingStore = {
      list: () => ctx.proposalStore.list(),
      append: async (_record: KnowledgeProposalRecord) => {
        throw new Error('simulated_store_failure');
      },
    };
    const failingSvc = new KnowledgeService(
      ctx.configStore,
      ctx.vaultGateway,
      ctx.projectId,
      ctx.now,
      failingStore,
      ctx.reviewStore,
      ctx.newId,
      ctx.worktreeId,
      ctx.reviewerStore,
      ctx.signatures,
      ctx.hash,
      ctx.stableId,
      ctx.authorityStore,
      ctx.headStore,
      ctx.anchorGateway
    );
    await expect(
      failingSvc.propose({
        id: 'adr-rollback',
        type: 'decision',
        title: 'Rollback automático',
        visibility: 'project',
        author: 'human:alice',
        authorRole: 'human',
        summary: 'Deve remover arquivo se recibo falhar.',
        body: '# Rollback\nLimpar nota sem recibo.\n',
        provenance: [{ kind: 'git', ref: 'HEAD' }],
      })
    ).rejects.toThrow(/simulated_store_failure/);
    expect(existsSync(join(init.corpusRoot, 'propostas', 'adr-rollback.md'))).toBe(false);

    const orphanDraft = {
      id: 'adr-orphan-crash',
      type: 'decision' as const,
      title: 'Órfã por crash',
      visibility: 'project' as const,
      author: 'human:alice',
      authorRole: 'human' as const,
      summary: 'Gravada antes de queda do processo.',
      body: '# Órfã\nRecuperar com segurança.\n',
      tags: ['resiliencia'],
      provenance: [{ kind: 'git', ref: 'HEAD' }],
    };
    const orphanMd = [
      '---',
      'schemaVersion: 1',
      'id: adr-orphan-crash',
      'projectId: orphan-proj',
      'type: decision',
      'status: proposed',
      'visibility: project',
      'title: "Órfã por crash"',
      'author: "human:alice"',
      'authorRole: human',
      'tags:',
      '  - "resiliencia"',
      'provenance:',
      '  - kind: git',
      '    ref: "HEAD"',
      '---',
      '',
      'Gravada antes de queda do processo.',
      '',
      '# Órfã',
      'Recuperar com segurança.',
      '',
    ].join('\n');
    const written = await ctx.vaultGateway.writeProposalNote(
      init,
      'propostas/adr-orphan-crash.md',
      orphanMd
    );

    await expect(
      svc.reviewChallenge({
        path: 'propostas/adr-orphan-crash.md',
        decision: 'approve',
        digest: written.sha256,
        reviewer: 'human:bob',
        note: 'Órfã',
      })
    ).rejects.toThrow(/orphan/i);

    await expect(svc.propose({ ...orphanDraft, body: '# Conteúdo diferente\n' })).rejects.toThrow(
      /different content/i
    );
    expect(readFileSync(join(init.corpusRoot, 'propostas/adr-orphan-crash.md'), 'utf8')).toBe(
      orphanMd
    );

    const retried = await svc.propose(orphanDraft);
    expect(retried.recoveredOrphan).toBe(true);
    expect(retried.reviewStatus).toBe('unreviewed');

    const orphan2Path = 'propostas/adr-orphan-cmd.md';
    await ctx.vaultGateway.writeProposalNote(
      init,
      orphan2Path,
      orphanMd.replaceAll('adr-orphan-crash', 'adr-orphan-cmd')
    );
    const dry = await svc.recoverOrphanProposals({ dryRun: true });
    expect(dry.orphans.map((o) => o.path)).toEqual([orphan2Path]);
    expect(dry.recovered).toHaveLength(0);
    expect(readdirSync(join(init.corpusRoot, 'propostas')).sort()).toEqual([
      'adr-orphan-cmd.md',
      'adr-orphan-crash.md',
    ]);

    const applied = await svc.recoverOrphanProposals();
    expect(applied.recovered.map((r) => r.path)).toEqual([orphan2Path]);
    expect((await svc.recoverOrphanProposals()).recovered).toHaveLength(0);

    const orphan2Sha = applied.recovered[0].contentDigest;
    const { result: approved } = await signReview(svc, bob, {
      path: orphan2Path,
      decision: 'approve',
      digest: orphan2Sha,
      reviewer: 'human:bob',
      note: 'Aprovada após recuperação segura',
    });
    expect(approved.reviewStatus).toBe('approved');
  });

  it('preserves legacy v0.10.0 knowledge/v1 reviewer and review records without auto-trusting them', async () => {
    const base = tempDir('kyn-knowledge-mig-v010-');
    const vault = join(base, 'vault');
    const project = join(base, 'project');
    const stateHome = join(base, 'state');
    mkdirSync(vault);
    mkdirSync(project);
    mkdirSync(stateHome);
    execFileSync('git', ['-C', project, 'init', '-b', 'main']);

    const { ctx, svc } = await createService(project, stateHome);
    const init = await svc.init({ vaultPath: vault, namespace: 'legacy-proj' });
    const noteRel = 'decisoes/adr-legacy.md';
    const noteBody = '# ADR legado v0.10.0\n\nDecisao registrada antes da v0.10.1.\n';
    writeFileSync(join(init.corpusRoot, noteRel), noteBody);
    const noteSha = createHash('sha256').update(Buffer.from(noteBody, 'utf8')).digest('hex');

    const bob = makeEd25519Keypair();
    const authority = makeEd25519Keypair();

    // Seed real v0.10.0 records under knowledge/v1/{reviewers,reviews}/ (schemaVersion: 1).
    const legacyBase = join(
      ctx.workspace.storage.base,
      ...ctx.workspace.storage.prefix,
      'knowledge',
      'v1'
    );
    const legacyReviewersDir = join(legacyBase, 'reviewers');
    const legacyReviewsDir = join(legacyBase, 'reviews');
    mkdirSync(legacyReviewersDir, { recursive: true, mode: 0o700 });
    mkdirSync(legacyReviewsDir, { recursive: true, mode: 0o700 });

    const legacyReviewerId = ctx.stableId('knowledge-reviewer', [ctx.projectId, 'human:bob']);
    const legacyReviewerJson =
      JSON.stringify(
        {
          schemaVersion: 1,
          id: legacyReviewerId,
          projectId: ctx.projectId,
          reviewer: 'human:bob',
          publicKey: bob.publicKeyDerBase64,
          keyFingerprint: ctx.hash(['ed25519-spki', bob.publicKeyDerBase64]),
          registeredAt: '2026-12-28T10:00:00.000Z',
        },
        null,
        2
      ) + '\n';
    const legacyReviewerPath = join(legacyReviewersDir, `${legacyReviewerId}.json`);
    writeFileSync(legacyReviewerPath, legacyReviewerJson, { mode: 0o600 });

    const legacyReceiptId = ctx.stableId('knowledge-review', [
      ctx.projectId,
      init.vaultId,
      noteRel,
      1,
    ]);
    const legacyChallenge = ctx.hash([
      'kyncode:knowledge-review-signature:v1',
      ctx.projectId,
      init.vaultId,
      noteRel,
      noteRel,
      noteSha,
      'approve',
      'human:bob',
      bob.publicKeyDerBase64,
      1,
      null,
    ]);
    const legacyReviewJson =
      JSON.stringify(
        {
          schemaVersion: 1,
          id: legacyReceiptId,
          projectId: ctx.projectId,
          vaultId: init.vaultId,
          worktreeId: ctx.worktreeId,
          sequence: 1,
          previousReceiptId: null,
          recordedAt: '2026-12-28T10:01:00.000Z',
          path: noteRel,
          noteId: noteRel,
          contentDigest: noteSha,
          decision: 'approve',
          reviewer: 'human:bob',
          reviewerPublicKey: bob.publicKeyDerBase64,
          challenge: legacyChallenge,
          signature: bob.signChallenge(legacyChallenge),
          note: 'Legacy v0.10.0 approval',
        },
        null,
        2
      ) + '\n';
    const legacyReviewPath = join(legacyReviewsDir, `${legacyReceiptId}.json`);
    writeFileSync(legacyReviewPath, legacyReviewJson, { mode: 0o600 });

    // Legacy v1 approval MUST NOT be treated as valid or auto-trusted.
    const idx = await svc.index();
    expect(idx.notes.find((n) => n.path === noteRel)?.reviewStatus).toBe('unreviewed');
    await expect(svc.export({ paths: [noteRel] })).rejects.toThrow(/approved/i);
    const authStatus = await svc.showAuthority();
    expect(authStatus.legacyV1).toEqual({ reviewers: 1, reviews: 1, autoTrusted: false });

    // Copying a legacy schemaVersion: 1 record into knowledge/v2/ fails closed.
    const v2ReviewersDir = join(
      ctx.workspace.storage.base,
      ...ctx.workspace.storage.prefix,
      'knowledge',
      'v2',
      'reviewers'
    );
    mkdirSync(v2ReviewersDir, { recursive: true, mode: 0o700 });
    const rogueCopy = join(v2ReviewersDir, `${legacyReviewerId}.json`);
    writeFileSync(rogueCopy, legacyReviewerJson, { mode: 0o600 });
    await expect(svc.listReviewers()).rejects.toThrow(/invalid/i);
    rmSync(rogueCopy);

    // Re-enrolling under v0.10.1 trust authority + signing v2 approval succeeds and preserves v1 files byte-for-byte.
    await svc.initAuthority({ publicKey: authority.publicKeyDerBase64, writeRepoPin: true });
    await enrollReviewer(svc, authority, 'human:bob', bob);
    const { result: approved } = await signReview(svc, bob, {
      path: noteRel,
      decision: 'approve',
      digest: noteSha,
      reviewer: 'human:bob',
      note: 'Re-approved under v0.10.1 trust authority',
    });
    expect(approved.receipt.schemaVersion).toBe(2);
    expect(approved.reviewStatus).toBe('approved');
    expect(readFileSync(legacyReviewerPath, 'utf8')).toBe(legacyReviewerJson);
    expect(readFileSync(legacyReviewPath, 'utf8')).toBe(legacyReviewJson);
  });

  it('preserves numeric-only digests, IDs and refs in frontmatter while keeping schemaVersion integer-validated', () => {
    const zerosDigest = '0'.repeat(64);
    const decimalDigest = '1234567890123456789012345678901234567890123456789012345678901234';
    const content = [
      '---',
      'schemaVersion: 1',
      'id: 00123',
      'type: decision',
      'status: proposed',
      'provenance:',
      '  - kind: git',
      '    ref: 12345678901234567890',
      '    path: src/a.ts',
      `    digest: ${zerosDigest}`,
      '  - kind: git',
      '    ref: 00042',
      '    path: src/b.ts',
      `    digest: ${decimalDigest}`,
      '---',
      '# Numeric digests test',
      '',
    ].join('\n');

    const parsed = parseKnowledgeNote(
      { path: 'decisoes/numeric-digest.md', content, sha256: sha('a'), bytes: content.length },
      scope
    );
    expect(parsed.noteId).toBe('00123');
    expect(parsed.provenance).toEqual([
      { kind: 'git', ref: '12345678901234567890', path: 'src/a.ts', digest: zerosDigest },
      { kind: 'git', ref: '00042', path: 'src/b.ts', digest: decimalDigest },
    ]);

    expect(() =>
      parseKnowledgeNote(
        {
          path: 'decisoes/bad-schema.md',
          content: '---\nschemaVersion: 2\n---\n# Bad schema\n',
          sha256: sha('b'),
          bytes: 40,
        },
        scope
      )
    ).toThrow(/invalid_frontmatter/i);
  });
});
