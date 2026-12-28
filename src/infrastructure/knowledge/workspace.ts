import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type {
  KnowledgeConfigStore,
  KnowledgeReadResult,
  KnowledgeVaultGateway,
} from '../../application/knowledge/service.js';
import {
  KNOWLEDGE_CATEGORIES,
  KNOWLEDGE_LIMITS,
  validateKnowledgeConfig,
  validateKnowledgeRelativePath,
  type KnowledgeConfig,
  type KnowledgeIssue,
  type KnowledgeNoteInput,
} from '../../domain/knowledge/model.js';
import { identifier } from '../../domain/shared/record-validation.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { readSafeFile } from '../workspace/git-files.js';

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
      return validateKnowledgeConfig(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
      );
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

class LocalKnowledgeVaultGateway implements KnowledgeVaultGateway {
  async prepareVault(vaultPath: string, rawNamespace: string) {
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

    for (const category of KNOWLEDGE_CATEGORIES) {
      const dir = await ensureChildDir(corpusRoot, category);
      if (dir.created) createdDirectories.push(dir.path);
    }

    return { vaultRoot, corpusRoot, createdDirectories };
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

    const notes: KnowledgeNoteInput[] = [];
    const rejected: KnowledgeIssue[] = [];
    const skipped: KnowledgeIssue[] = [];
    let corpusBytes = 0;

    const walk = async (dir: string, relPrefix: string): Promise<void> => {
      const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      );
      for (const entry of entries) {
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
          await walk(fullPath, relPath);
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
          rejected.push({ path: relPath, reason: 'corpus_note_limit_exceeded' });
          continue;
        }
        if (corpusBytes + stat.size > KNOWLEDGE_LIMITS.maxCorpusBytes) {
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

    await walk(corpusRoot, '');
    return { notes, rejected, skipped, corpusBytes };
  }
}

export async function connectKnowledge(projectPath: string, stateHome?: string) {
  const workspace = await openMemoryWorkspace(projectPath, stateHome);
  return {
    workspace,
    projectId: workspace.scope.projectId,
    configStore: new FileKnowledgeConfigStore(
      workspace.storage.base,
      [...workspace.storage.prefix, 'knowledge', 'v1'],
      workspace.storage.createBase
    ),
    vaultGateway: new LocalKnowledgeVaultGateway(),
    now: () => new Date().toISOString(),
  };
}
