import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type {
  KnowledgeAuthorityStore,
  KnowledgeConfigStore,
  KnowledgeHeadAnchorGateway,
  KnowledgeLegacyV1Inspector,
  KnowledgeReadResult,
  KnowledgeVaultGateway,
} from '../../application/knowledge/service.js';
import {
  KNOWLEDGE_CATEGORIES,
  KNOWLEDGE_CHAIN_HEAD_FILENAME,
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_OWNER_FILENAME,
  validateKnowledgeConfig,
  validateKnowledgeHeadAnchor,
  validateKnowledgeLocalHighWater,
  validateKnowledgeNamespaceOwner,
  validateKnowledgeRelativePath,
  validateKnowledgeReviewReceipt,
  validateKnowledgeReviewerBinding,
  validateKnowledgeTrustAuthority,
  validateKnowledgeTrustPolicy,
  validateKnowledgeVaultHeadMirror,
  validateProposalRecord,
  type KnowledgeConfig,
  type KnowledgeHeadAnchor,
  type KnowledgeIssue,
  type KnowledgeLocalHighWater,
  type KnowledgeNamespaceOwner,
  type KnowledgeNoteInput,
  type KnowledgeProposalRecord,
  type KnowledgeReviewReceipt,
  type KnowledgeReviewerBinding,
  type KnowledgeScanLimitReached,
  type KnowledgeScanLimits,
  type KnowledgeTrustAuthority,
  type KnowledgeTrustPolicy,
  type KnowledgeVaultHeadMirror,
} from '../../domain/knowledge/model.js';
import { identifier } from '../../domain/shared/record-validation.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { ed25519Verifier } from '../runtime/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../storage/stable-id.js';
import { readSafeFile, safeFile } from '../workspace/git-files.js';

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function insideBase(base: string, target: string): boolean {
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep);
}

async function ensurePrivateDir(
  base: string,
  segments: readonly string[],
  create: boolean,
  createBase: boolean
): Promise<string | undefined> {
  if (create && createBase) await mkdir(base, { recursive: true, mode: 0o700 });
  let current: string;
  try {
    current = await realpath(base);
  } catch (error) {
    if (!create && isMissing(error)) return undefined;
    throw error;
  }
  for (const segment of segments) {
    if (!/^[a-z0-9_-]+$/.test(segment)) throw new Error('Invalid knowledge storage segment.');
    current = join(current, segment);
    if (create) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) throw new Error('Refusing symlink in knowledge storage.');
      if (!stat.isDirectory()) throw new Error('Unexpected knowledge storage entry.');
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
        throw new Error('Knowledge storage directory is not private.');
    } catch (error) {
      if (!create && isMissing(error)) return undefined;
      throw error;
    }
  }
  return current;
}

class FileKnowledgeConfigStore implements KnowledgeConfigStore {
  constructor(
    private readonly base: string,
    private readonly segments: readonly string[],
    private readonly createBase: boolean
  ) {}

  async load(): Promise<KnowledgeConfig | null> {
    const dir = await ensurePrivateDir(this.base, this.segments, false, this.createBase);
    if (!dir) return null;
    const file = join(dir, 'config.json');
    let stat;
    try {
      stat = await lstat(file);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 16_384)
      throw new Error('Invalid knowledge configuration file.');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > 16_384)
        throw new Error('Invalid knowledge configuration file.');
      if (process.platform !== 'win32' && (opened.mode & 0o077) !== 0)
        throw new Error('Knowledge configuration file is not private.');
      const buffer = await handle.readFile();
      const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) as Record<
        string,
        unknown
      >;
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && !Object.hasOwn(raw, 'vaultId')) {
        // Legacy v0.9.0 config compatibility: derive deterministic vaultId from immutable identity fields.
        raw.vaultId = hashRecord([
          'kyncode:knowledge-vault:v1',
          raw.projectId,
          raw.namespace,
          raw.vaultRoot,
          raw.corpusRoot,
          raw.createdAt,
        ]);
      }
      return validateKnowledgeConfig(raw);
    } finally {
      await handle.close();
    }
  }

  async save(config: KnowledgeConfig, allowUpdate: boolean): Promise<void> {
    const validated = validateKnowledgeConfig(config);
    const dir = await ensurePrivateDir(this.base, this.segments, true, this.createBase);
    if (!dir) throw new Error('Knowledge configuration storage unavailable.');
    const target = join(dir, 'config.json');
    const temp = join(dir, '.pending-' + randomUUID());
    const text = JSON.stringify(validated, null, 2) + '\n';
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(text, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (allowUpdate) await rename(temp, target);
      else await link(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }
}

async function assertNoSymlinkPath(vaultRoot: string, target: string): Promise<void> {
  const rel = relative(vaultRoot, target);
  if (!rel) return;
  if (rel.startsWith('..') || rel.includes('\0'))
    throw new Error('Knowledge corpus must stay inside the selected vault root.');
  let current = vaultRoot;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new Error('Knowledge vault refuses symlinks.');
    if (!stat.isDirectory()) throw new Error('Knowledge corpus path must be a directory.');
  }
}

async function ensureChildDir(
  parent: string,
  name: string
): Promise<{ path: string; created: boolean }> {
  const next = join(parent, name);
  let created = false;
  try {
    await mkdir(next, { mode: 0o700 });
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = await lstat(next);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new Error('Knowledge vault directory cannot be a symlink or regular file.');
  return { path: next, created };
}

async function readOwnerFile(corpusRoot: string): Promise<KnowledgeNamespaceOwner | null> {
  const ownerPath = join(corpusRoot, KNOWLEDGE_OWNER_FILENAME);
  let stat;
  try {
    stat = await lstat(ownerPath);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 4_096)
    throw new Error('Knowledge namespace owner marker is invalid or unsafe.');
  const handle = await open(ownerPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > 4_096)
      throw new Error('Knowledge namespace owner marker is invalid or unsafe.');
    const raw = await handle.readFile();
    return validateKnowledgeNamespaceOwner(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    );
  } catch (error) {
    throw new Error('Knowledge namespace owner marker is unreadable or invalid.', { cause: error });
  } finally {
    await handle.close();
  }
}

function legacyOwnerVaultId(
  owner: KnowledgeNamespaceOwner,
  vaultRoot: string,
  corpusRoot: string
): string {
  return (
    owner.vaultId ??
    hashRecord([
      'kyncode:knowledge-vault:v1',
      owner.projectId,
      owner.namespace,
      vaultRoot,
      corpusRoot,
      owner.claimedAt,
    ])
  );
}

async function claimNamespaceOwner(
  vaultRoot: string,
  corpusRoot: string,
  projectId: string,
  namespace: string,
  now: string
): Promise<string> {
  const existing = await readOwnerFile(corpusRoot);
  if (existing) {
    if (existing.projectId !== projectId || existing.namespace !== namespace) {
      throw new Error(
        'Knowledge namespace is already owned by another project; choose a distinct --namespace.'
      );
    }
    return legacyOwnerVaultId(existing, vaultRoot, corpusRoot);
  }
  const vaultId = hashRecord([
    'kyncode:knowledge-vault:v1',
    projectId,
    namespace,
    vaultRoot,
    corpusRoot,
    now,
    randomUUID(),
  ]);
  const owner = validateKnowledgeNamespaceOwner({
    schemaVersion: 1,
    projectId,
    namespace,
    vaultId,
    claimedAt: now,
  });
  const target = join(corpusRoot, KNOWLEDGE_OWNER_FILENAME);
  const temp = join(corpusRoot, '.pending-owner-' + randomUUID());
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(owner, null, 2) + '\n', 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      // Atomic create-only link prevents two concurrent projects from claiming one namespace.
      await link(temp, target);
      return vaultId;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const winner = await readOwnerFile(corpusRoot);
        if (!winner || winner.projectId !== projectId || winner.namespace !== namespace) {
          throw new Error(
            'Knowledge namespace is already owned by another project; choose a distinct --namespace.'
          );
        }
        return legacyOwnerVaultId(winner, vaultRoot, corpusRoot);
      }
      throw error;
    }
  } finally {
    await rm(temp, { force: true });
  }
}

async function verifyNamespaceOwner(
  vaultRoot: string,
  corpusRoot: string,
  projectId: string,
  namespace: string,
  expectedVaultId: string
): Promise<void> {
  const owner = await readOwnerFile(corpusRoot);
  if (!owner || owner.projectId !== projectId || owner.namespace !== namespace) {
    throw new Error('Knowledge namespace ownership mismatch or missing owner marker.');
  }
  if (legacyOwnerVaultId(owner, vaultRoot, corpusRoot) !== expectedVaultId) {
    throw new Error('Knowledge vault identity mismatch; re-initialize explicitly with --update.');
  }
}

class FileKnowledgeAuthorityStore implements KnowledgeAuthorityStore {
  constructor(
    private readonly base: string,
    private readonly segments: readonly string[],
    private readonly createBase: boolean,
    private readonly repoRoot: string
  ) {}

  async load(): Promise<KnowledgeTrustAuthority | null> {
    const dir = await ensurePrivateDir(this.base, this.segments, false, this.createBase);
    if (!dir) return null;
    const file = join(dir, 'authority.json');
    let stat;
    try {
      stat = await lstat(file);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 4_096)
      throw new Error('Invalid knowledge trust authority file.');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > 4_096)
        throw new Error('Invalid knowledge trust authority file.');
      if (process.platform !== 'win32' && (opened.mode & 0o077) !== 0)
        throw new Error('Knowledge trust authority file is not private.');
      const buffer = await handle.readFile();
      return validateKnowledgeTrustAuthority(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
      );
    } finally {
      await handle.close();
    }
  }

  async save(authority: KnowledgeTrustAuthority): Promise<void> {
    const validated = validateKnowledgeTrustAuthority(authority);
    const dir = await ensurePrivateDir(this.base, this.segments, true, this.createBase);
    if (!dir) throw new Error('Knowledge trust authority storage unavailable.');
    const target = join(dir, 'authority.json');
    const temp = join(dir, '.pending-authority-' + randomUUID());
    const text = JSON.stringify(validated, null, 2) + '\n';
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(text, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Atomic create-only link: authority keys cannot be overwritten locally.
      await link(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async loadRepoPin(): Promise<KnowledgeTrustPolicy | null> {
    const rel = '.kyncode/knowledge-trust.json';
    if (!(await safeFile(this.repoRoot, rel))) return null;
    const raw = await readSafeFile(this.repoRoot, rel, 4_096);
    return validateKnowledgeTrustPolicy(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    );
  }

  async writeRepoPin(policy: KnowledgeTrustPolicy): Promise<void> {
    const validated = validateKnowledgeTrustPolicy(policy);
    const dir = join(this.repoRoot, '.kyncode');
    await mkdir(dir, { recursive: true });
    const dirStat = await lstat(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory())
      throw new Error('.kyncode must be a real directory.');
    const target = join(dir, 'knowledge-trust.json');
    const temp = join(dir, '.pending-trust-' + randomUUID());
    try {
      const handle = await open(temp, 'wx', 0o644);
      try {
        await handle.writeFile(JSON.stringify(validated, null, 2) + '\n', 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await link(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }
}

class LocalHeadAnchorGateway implements KnowledgeHeadAnchorGateway {
  async readAnchor(rawPath: string): Promise<KnowledgeHeadAnchor | null> {
    if (!rawPath || !rawPath.trim()) throw new Error('Invalid head anchor path.');
    const target = resolve(rawPath);
    let stat;
    try {
      stat = await lstat(target);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 262_144)
      throw new Error('External head anchor path must be a safe regular file.');
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > 262_144)
        throw new Error('External head anchor path must be a safe regular file.');
      const buffer = await handle.readFile();
      return validateKnowledgeHeadAnchor(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
      );
    } finally {
      await handle.close();
    }
  }

  async writeAnchor(rawPath: string, anchor: KnowledgeHeadAnchor): Promise<string> {
    if (!rawPath || !rawPath.trim()) throw new Error('Provide an explicit --out anchor file path.');
    const validated = validateKnowledgeHeadAnchor(anchor);
    const target = resolve(rawPath);
    const parent = dirname(target);
    const parentStat = await lstat(parent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory())
      throw new Error('Head anchor parent directory must be a real directory.');
    const canonicalParent = await realpath(parent);
    if (canonicalParent.split(sep).includes('.git'))
      throw new Error('External head anchor cannot live inside a .git directory.');
    const fileName = relative(parent, target);
    if (!fileName || fileName.includes(sep) || fileName === '.' || fileName === '..')
      throw new Error('Invalid head anchor filename.');
    const canonicalTarget = join(canonicalParent, fileName);
    const temp = join(canonicalParent, '.pending-anchor-' + randomUUID());
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(validated, null, 2) + '\n', 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, canonicalTarget);
      return canonicalTarget;
    } finally {
      await rm(temp, { force: true });
    }
  }
}

class LocalKnowledgeVaultGateway implements KnowledgeVaultGateway {
  private readonly limits: KnowledgeScanLimits;

  constructor(scanLimits?: Partial<KnowledgeScanLimits>) {
    this.limits = {
      maxScanDepth: scanLimits?.maxScanDepth ?? KNOWLEDGE_LIMITS.maxScanDepth,
      maxVisitedEntries: scanLimits?.maxVisitedEntries ?? KNOWLEDGE_LIMITS.maxVisitedEntries,
      maxVisitedDirs: scanLimits?.maxVisitedDirs ?? KNOWLEDGE_LIMITS.maxVisitedDirs,
      maxReportedIssues: scanLimits?.maxReportedIssues ?? KNOWLEDGE_LIMITS.maxReportedIssues,
    };
  }

  async prepareVault(vaultPath: string, rawNamespace: string, projectId: string, now: string) {
    if (!vaultPath || !vaultPath.trim()) throw new Error('Provide an explicit --vault path.');
    const namespace = identifier(rawNamespace);
    const candidate = resolve(vaultPath);
    const initial = await lstat(candidate);
    if (initial.isSymbolicLink()) throw new Error('Knowledge vault root must not be a symlink.');
    if (!initial.isDirectory()) throw new Error('Knowledge vault root must be a directory.');
    const vaultRoot = await realpath(candidate);
    if (vaultRoot.split(sep).includes('.git'))
      throw new Error('Knowledge vault cannot live inside a .git directory.');

    const createdDirectories: string[] = [];
    const projetos = await ensureChildDir(vaultRoot, 'projetos');
    if (projetos.created) createdDirectories.push(projetos.path);
    const projectDir = await ensureChildDir(projetos.path, namespace);
    if (projectDir.created) createdDirectories.push(projectDir.path);
    const corpusRoot = await realpath(projectDir.path);
    if (!insideBase(vaultRoot, corpusRoot))
      throw new Error('Resolved knowledge corpus escapes the selected vault root.');

    // Verify or claim exclusive namespace ownership before touching category directories.
    const vaultId = await claimNamespaceOwner(vaultRoot, corpusRoot, projectId, namespace, now);

    for (const category of KNOWLEDGE_CATEGORIES) {
      const dir = await ensureChildDir(corpusRoot, category);
      if (dir.created) createdDirectories.push(dir.path);
    }

    return { vaultRoot, corpusRoot, vaultId, createdDirectories };
  }

  async readCorpus(config: KnowledgeConfig): Promise<KnowledgeReadResult> {
    const vaultStat = await lstat(config.vaultRoot);
    if (vaultStat.isSymbolicLink() || !vaultStat.isDirectory())
      throw new Error('Knowledge vault root is unavailable or became a symlink.');
    const vaultRoot = await realpath(config.vaultRoot);
    if (vaultRoot !== config.vaultRoot)
      throw new Error('Knowledge vault root changed target; re-initialize explicitly.');
    await assertNoSymlinkPath(vaultRoot, config.corpusRoot);
    const corpusRoot = await realpath(config.corpusRoot);
    if (!insideBase(vaultRoot, corpusRoot) || corpusRoot !== config.corpusRoot)
      throw new Error('Knowledge corpus root escapes or no longer matches the configured vault.');

    await verifyNamespaceOwner(
      vaultRoot,
      corpusRoot,
      config.projectId,
      config.namespace,
      config.vaultId
    );

    const notes: KnowledgeNoteInput[] = [];
    const rejected: KnowledgeIssue[] = [];
    const skipped: KnowledgeIssue[] = [];
    let corpusBytes = 0;
    let visitedEntries = 0;
    let visitedDirs = 0;
    let maxDepthReached = 0;
    let truncated = false;
    let limitReached: KnowledgeScanLimitReached = null;

    const markLimit = (reason: Exclude<KnowledgeScanLimitReached, null>) => {
      truncated = true;
      if (limitReached === null) limitReached = reason;
    };

    const walk = async (dir: string, relPrefix: string, depth: number): Promise<void> => {
      if (visitedDirs >= this.limits.maxVisitedDirs) {
        markLimit('max_visited_dirs');
        return;
      }
      visitedDirs++;
      if (depth > maxDepthReached) maxDepthReached = depth;

      const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      );
      for (const entry of entries) {
        if (
          depth === 0 &&
          (entry.name === KNOWLEDGE_OWNER_FILENAME || entry.name === KNOWLEDGE_CHAIN_HEAD_FILENAME)
        )
          continue;
        if (visitedEntries >= this.limits.maxVisitedEntries) {
          markLimit('max_visited_entries');
          return;
        }
        visitedEntries++;
        const relPath = relPrefix ? relPrefix + '/' + entry.name : entry.name;
        const fullPath = join(dir, entry.name);
        if (entry.name.startsWith('.')) {
          skipped.push({ path: relPath, reason: 'hidden_path' });
          continue;
        }
        const stat = await lstat(fullPath);
        if (stat.isSymbolicLink()) {
          rejected.push({ path: relPath, reason: 'symlink_refused' });
          continue;
        }
        if (stat.isDirectory()) {
          if (/^(?:node_modules|dist|build|coverage|vendor)$/i.test(entry.name)) {
            skipped.push({ path: relPath, reason: 'ignored_directory' });
            continue;
          }
          if (depth >= this.limits.maxScanDepth) {
            markLimit('max_depth');
            skipped.push({ path: relPath, reason: 'max_depth_reached' });
            continue;
          }
          await walk(fullPath, relPath, depth + 1);
          if (truncated && limitReached === 'max_visited_entries') return;
          continue;
        }
        if (!stat.isFile()) {
          skipped.push({ path: relPath, reason: 'non_regular_file' });
          continue;
        }
        if (!/\.md$/i.test(entry.name)) {
          skipped.push({ path: relPath, reason: 'non_markdown' });
          continue;
        }
        try {
          validateKnowledgeRelativePath(relPath);
        } catch {
          rejected.push({ path: relPath, reason: 'unsafe_or_sensitive_path' });
          continue;
        }
        if (stat.size > KNOWLEDGE_LIMITS.maxNoteBytes) {
          rejected.push({ path: relPath, reason: 'file_exceeds_size_limit' });
          continue;
        }
        if (notes.length >= KNOWLEDGE_LIMITS.maxNotes) {
          markLimit('max_notes');
          rejected.push({ path: relPath, reason: 'corpus_note_limit_exceeded' });
          continue;
        }
        if (corpusBytes + stat.size > KNOWLEDGE_LIMITS.maxCorpusBytes) {
          markLimit('max_corpus_bytes');
          rejected.push({ path: relPath, reason: 'corpus_size_limit_exceeded' });
          continue;
        }
        let bytes: Buffer;
        try {
          bytes = await readSafeFile(corpusRoot, relPath, KNOWLEDGE_LIMITS.maxNoteBytes);
        } catch {
          rejected.push({ path: relPath, reason: 'unsafe_read_failed' });
          continue;
        }
        if (bytes.includes(0)) {
          rejected.push({ path: relPath, reason: 'invalid_utf8_or_binary' });
          continue;
        }
        let content: string;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          rejected.push({ path: relPath, reason: 'invalid_utf8_or_binary' });
          continue;
        }
        corpusBytes += bytes.length;
        notes.push({
          path: relPath,
          content,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          bytes: bytes.length,
        });
      }
    };

    await walk(corpusRoot, '', 0);
    return {
      notes,
      rejected,
      skipped,
      corpusBytes,
      scan: { visitedEntries, visitedDirs, maxDepthReached, truncated, limitReached },
      maxReportedIssues: this.limits.maxReportedIssues,
    };
  }

  async writeProposalNote(
    config: KnowledgeConfig,
    relativePath: string,
    markdown: string
  ): Promise<{ sha256: string; bytes: number }> {
    const safePath = validateKnowledgeRelativePath(relativePath);
    if (!safePath.startsWith('propostas/') || safePath.split('/').length !== 2) {
      throw new Error('Proposal notes must be direct children of propostas/.');
    }
    const vaultStat = await lstat(config.vaultRoot);
    if (vaultStat.isSymbolicLink() || !vaultStat.isDirectory())
      throw new Error('Knowledge vault root is unavailable or became a symlink.');
    const vaultRoot = await realpath(config.vaultRoot);
    if (vaultRoot !== config.vaultRoot)
      throw new Error('Knowledge vault root changed target; re-initialize explicitly.');
    await assertNoSymlinkPath(vaultRoot, config.corpusRoot);
    const corpusRoot = await realpath(config.corpusRoot);
    if (!insideBase(vaultRoot, corpusRoot) || corpusRoot !== config.corpusRoot)
      throw new Error('Knowledge corpus root escapes or no longer matches the configured vault.');
    await verifyNamespaceOwner(
      vaultRoot,
      corpusRoot,
      config.projectId,
      config.namespace,
      config.vaultId
    );

    const proposalsDir = await ensureChildDir(corpusRoot, 'propostas');
    const fileName = safePath.slice('propostas/'.length);
    const target = join(proposalsDir.path, fileName);
    const temp = join(proposalsDir.path, '.pending-proposal-' + randomUUID());
    const bytes = Buffer.from(markdown, 'utf8');
    if (bytes.length > KNOWLEDGE_LIMITS.maxNoteBytes)
      throw new Error('Knowledge proposal exceeds max note byte limit.');
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temp, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error('Duplicate knowledge proposal file already exists.');
        }
        throw error;
      }
    } finally {
      await rm(temp, { force: true });
    }
    return {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    };
  }

  private async verifyProposalPath(config: KnowledgeConfig, relativePath: string) {
    const safePath = validateKnowledgeRelativePath(relativePath);
    if (!safePath.startsWith('propostas/') || safePath.split('/').length !== 2) {
      throw new Error('Proposal notes must be direct children of propostas/.');
    }
    const vaultStat = await lstat(config.vaultRoot);
    if (vaultStat.isSymbolicLink() || !vaultStat.isDirectory())
      throw new Error('Knowledge vault root is unavailable or became a symlink.');
    const vaultRoot = await realpath(config.vaultRoot);
    if (vaultRoot !== config.vaultRoot)
      throw new Error('Knowledge vault root changed target; re-initialize explicitly.');
    await assertNoSymlinkPath(vaultRoot, config.corpusRoot);
    const corpusRoot = await realpath(config.corpusRoot);
    if (!insideBase(vaultRoot, corpusRoot) || corpusRoot !== config.corpusRoot)
      throw new Error('Knowledge corpus root escapes or no longer matches the configured vault.');
    await verifyNamespaceOwner(
      vaultRoot,
      corpusRoot,
      config.projectId,
      config.namespace,
      config.vaultId
    );
    return { corpusRoot, safePath };
  }

  async readProposalNote(
    config: KnowledgeConfig,
    relativePath: string
  ): Promise<{ content: string; sha256: string; bytes: number } | null> {
    const { corpusRoot, safePath } = await this.verifyProposalPath(config, relativePath);
    const target = join(corpusRoot, safePath);
    let stat;
    try {
      stat = await lstat(target);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error('Proposal note path is not a safe regular file.');
    const bytes = await readSafeFile(corpusRoot, safePath, KNOWLEDGE_LIMITS.maxNoteBytes);
    if (bytes.includes(0)) throw new Error('Proposal note is binary or invalid UTF-8.');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return {
      content,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    };
  }

  async removeUnrecordedProposalNote(
    config: KnowledgeConfig,
    relativePath: string,
    expectedSha256: string
  ): Promise<boolean> {
    const { corpusRoot, safePath } = await this.verifyProposalPath(config, relativePath);
    const target = join(corpusRoot, safePath);
    let stat;
    try {
      stat = await lstat(target);
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) return false;
    const bytes = await readSafeFile(corpusRoot, safePath, KNOWLEDGE_LIMITS.maxNoteBytes);
    const actualSha = createHash('sha256').update(bytes).digest('hex');
    if (actualSha !== expectedSha256) return false;
    await unlink(target);
    return true;
  }

  async readVaultHeadMirror(config: KnowledgeConfig): Promise<KnowledgeVaultHeadMirror | null> {
    const vaultStat = await lstat(config.vaultRoot);
    if (vaultStat.isSymbolicLink() || !vaultStat.isDirectory())
      throw new Error('Knowledge vault root is unavailable or became a symlink.');
    const vaultRoot = await realpath(config.vaultRoot);
    if (vaultRoot !== config.vaultRoot)
      throw new Error('Knowledge vault root changed target; re-initialize explicitly.');
    await assertNoSymlinkPath(vaultRoot, config.corpusRoot);
    const corpusRoot = await realpath(config.corpusRoot);
    if (!insideBase(vaultRoot, corpusRoot) || corpusRoot !== config.corpusRoot)
      throw new Error('Knowledge corpus root escapes or no longer matches the configured vault.');
    await verifyNamespaceOwner(
      vaultRoot,
      corpusRoot,
      config.projectId,
      config.namespace,
      config.vaultId
    );
    const file = join(corpusRoot, KNOWLEDGE_CHAIN_HEAD_FILENAME);
    let stat;
    try {
      stat = await lstat(file);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 262_144)
      throw new Error('Knowledge vault chain-head mirror is invalid or unsafe.');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > 262_144)
        throw new Error('Knowledge vault chain-head mirror is invalid or unsafe.');
      const raw = await handle.readFile();
      return validateKnowledgeVaultHeadMirror(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
      );
    } catch (error) {
      throw new Error('Knowledge vault chain-head mirror is unreadable or invalid.', {
        cause: error,
      });
    } finally {
      await handle.close();
    }
  }

  async writeVaultHeadMirror(
    config: KnowledgeConfig,
    mirror: KnowledgeVaultHeadMirror
  ): Promise<void> {
    const validated = validateKnowledgeVaultHeadMirror(mirror);
    const vaultRoot = await realpath(config.vaultRoot);
    if (vaultRoot !== config.vaultRoot)
      throw new Error('Knowledge vault root changed target; re-initialize explicitly.');
    await assertNoSymlinkPath(vaultRoot, config.corpusRoot);
    const corpusRoot = await realpath(config.corpusRoot);
    if (!insideBase(vaultRoot, corpusRoot) || corpusRoot !== config.corpusRoot)
      throw new Error('Knowledge corpus root escapes or no longer matches the configured vault.');
    await verifyNamespaceOwner(
      vaultRoot,
      corpusRoot,
      config.projectId,
      config.namespace,
      config.vaultId
    );
    const target = join(corpusRoot, KNOWLEDGE_CHAIN_HEAD_FILENAME);
    const temp = join(corpusRoot, '.pending-head-' + randomUUID());
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(validated, null, 2) + '\n', 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }
}

async function countLegacyJsonRecords(
  base: string,
  segments: readonly string[],
  createBase: boolean
): Promise<number> {
  const dir = await ensurePrivateDir(base, segments, false, createBase);
  if (!dir) return 0;
  const entries = (await readdir(dir)).filter((name) => name.endsWith('.json'));
  return entries.length;
}

export function createProjectTrustAuthorityStore(workspace: {
  root: string;
  storage: { base: string; prefix: readonly string[]; createBase: boolean };
}): KnowledgeAuthorityStore {
  return new FileKnowledgeAuthorityStore(
    workspace.storage.base,
    [...workspace.storage.prefix, 'knowledge', 'v1'],
    workspace.storage.createBase,
    workspace.root
  );
}

export async function connectKnowledge(
  projectPath: string,
  stateHome?: string,
  scanLimits?: Partial<KnowledgeScanLimits>
) {
  const workspace = await openMemoryWorkspace(projectPath, stateHome);
  const legacyV1Inspector: KnowledgeLegacyV1Inspector = {
    countLegacyReviewers: () =>
      countLegacyJsonRecords(
        workspace.storage.base,
        [...workspace.storage.prefix, 'knowledge', 'v1', 'reviewers'],
        workspace.storage.createBase
      ),
    countLegacyReviews: () =>
      countLegacyJsonRecords(
        workspace.storage.base,
        [...workspace.storage.prefix, 'knowledge', 'v1', 'reviews'],
        workspace.storage.createBase
      ),
  };
  return {
    workspace,
    projectId: workspace.scope.projectId,
    worktreeId: workspace.scope.worktreeId,
    configStore: new FileKnowledgeConfigStore(
      workspace.storage.base,
      [...workspace.storage.prefix, 'knowledge', 'v1'],
      workspace.storage.createBase
    ),
    proposalStore: new FileRecordRepository<KnowledgeProposalRecord>(
      workspace.storage.base,
      [...workspace.storage.prefix, 'knowledge', 'v1', 'proposals'],
      validateProposalRecord,
      'knowledge proposal',
      64_000,
      workspace.storage.createBase
    ),
    reviewStore: new FileRecordRepository<KnowledgeReviewReceipt>(
      workspace.storage.base,
      [...workspace.storage.prefix, 'knowledge', 'v2', 'reviews'],
      validateKnowledgeReviewReceipt,
      'knowledge review',
      16_384,
      workspace.storage.createBase
    ),
    reviewerStore: new FileRecordRepository<KnowledgeReviewerBinding>(
      workspace.storage.base,
      [...workspace.storage.prefix, 'knowledge', 'v2', 'reviewers'],
      validateKnowledgeReviewerBinding,
      'knowledge reviewer',
      16_384,
      workspace.storage.createBase
    ),
    authorityStore: createProjectTrustAuthorityStore(workspace),
    headStore: new FileRecordRepository<KnowledgeLocalHighWater>(
      workspace.storage.base,
      [...workspace.storage.prefix, 'knowledge', 'v2', 'heads'],
      validateKnowledgeLocalHighWater,
      'knowledge high-water head',
      16_384,
      workspace.storage.createBase
    ),
    anchorGateway: new LocalHeadAnchorGateway(),
    legacyV1Inspector,
    vaultGateway: new LocalKnowledgeVaultGateway(scanLimits),
    signatures: ed25519Verifier,
    hash: hashRecord,
    stableId: stableRecordId,
    sha256Text: (content: string) =>
      createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex'),
    newId: randomUUID,
    now: () => new Date().toISOString(),
  };
}
