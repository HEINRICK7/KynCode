import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { ExplorerStorePort } from '../../application/explorer/service.js';
import {
  slugId,
  validateArchGraph,
  validateArchLayout,
  validateArchProposal,
  validateArchWorkflowsDocument,
  type ArchGraph,
  type ArchLayout,
  type ArchProposal,
  type ArchWorkflowsDocument,
} from '../../domain/explorer/model.js';

const MAX_STORE_BYTES = 2 * 1024 * 1024;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function isInsideRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + sep);
}

/**
 * Walks every ancestor segment from repoRoot downward using lstat and realpath,
 * rejecting any symlink or escaping directory in the entire path chain.
 */
async function assertSafeStoreDir(
  repoRoot: string,
  segments: readonly string[],
  createDirs: boolean
): Promise<{ dir: string; realRoot: string } | null> {
  const realRoot = await realpath(repoRoot);
  let cur = realRoot;
  for (const segment of segments) {
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('/') ||
      segment.includes('\\')
    ) {
      throw new Error(`Invalid explorer store segment: ${segment}`);
    }
    cur = join(cur, segment);
    let stat;
    try {
      stat = await lstat(cur);
    } catch (error) {
      if (!isMissing(error)) throw error;
      if (!createDirs) return null;
      await mkdir(cur);
      stat = await lstat(cur);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing symlink or non-directory in explorer store: ${cur}`);
    }
    const realCur = await realpath(cur);
    if (!isInsideRoot(realRoot, realCur)) {
      throw new Error(`Explorer store directory escapes repository root: ${cur}`);
    }
  }
  return { dir: cur, realRoot };
}

async function readJsonSafe<T>(
  repoRoot: string,
  segments: readonly string[],
  filename: string,
  validate: (v: unknown) => T
): Promise<T | null> {
  const safe = await assertSafeStoreDir(repoRoot, segments, false);
  if (!safe) return null;
  const filePath = join(safe.dir, filename);
  let stat;
  try {
    stat = await lstat(filePath);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STORE_BYTES) {
    throw new Error(`Unsafe or oversized explorer file: ${filePath}`);
  }
  const handle = await open(filePath, constants.O_RDONLY | NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > MAX_STORE_BYTES) {
      throw new Error(`Unsafe or oversized explorer file: ${filePath}`);
    }
    const realFile = await realpath(filePath);
    if (!isInsideRoot(safe.realRoot, realFile)) {
      throw new Error(`Explorer file escapes repository root: ${filePath}`);
    }
    const raw = await handle.readFile('utf8');
    return validate(JSON.parse(raw));
  } finally {
    await handle.close();
  }
}

async function writeJsonAtomic(
  repoRoot: string,
  segments: readonly string[],
  filename: string,
  value: unknown
): Promise<void> {
  const safe = await assertSafeStoreDir(repoRoot, segments, true);
  if (!safe) throw new Error('Failed to create explorer store directory.');
  const target = join(safe.dir, filename);
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite symlink or non-file: ${target}`);
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const text = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(text) > MAX_STORE_BYTES) {
    throw new Error('Explorer file exceeds maximum size (2MB).');
  }
  const temp = join(safe.dir, `.pending-${randomUUID()}`);
  try {
    const handle = await open(
      temp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW,
      0o644
    );
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Re-verify ancestor chain immediately before atomic rename.
    const verified = await assertSafeStoreDir(repoRoot, segments, false);
    if (!verified || verified.dir !== safe.dir) {
      throw new Error('Explorer store directory changed during write.');
    }
    const realDir = await realpath(verified.dir);
    if (!isInsideRoot(safe.realRoot, realDir)) {
      throw new Error('Explorer store directory escaped repository root during write.');
    }
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

export class LocalExplorerStore implements ExplorerStorePort {
  private readonly baseSegments = ['.kyncode'] as const;
  private readonly proposalsSegments = ['.kyncode', 'arch.proposals'] as const;

  constructor(private readonly repoRoot: string) {}

  loadGraph(): Promise<ArchGraph | null> {
    return readJsonSafe(this.repoRoot, this.baseSegments, 'arch.graph.json', validateArchGraph);
  }

  saveGraph(graph: ArchGraph): Promise<void> {
    return writeJsonAtomic(
      this.repoRoot,
      this.baseSegments,
      'arch.graph.json',
      validateArchGraph(graph)
    );
  }

  loadWorkflows(): Promise<ArchWorkflowsDocument | null> {
    return readJsonSafe(
      this.repoRoot,
      this.baseSegments,
      'arch.workflows.json',
      validateArchWorkflowsDocument
    );
  }

  saveWorkflows(doc: ArchWorkflowsDocument): Promise<void> {
    return writeJsonAtomic(
      this.repoRoot,
      this.baseSegments,
      'arch.workflows.json',
      validateArchWorkflowsDocument(doc)
    );
  }

  loadLayout(): Promise<ArchLayout | null> {
    return readJsonSafe(this.repoRoot, this.baseSegments, 'arch.layout.json', validateArchLayout);
  }

  saveLayout(layout: ArchLayout): Promise<void> {
    return writeJsonAtomic(
      this.repoRoot,
      this.baseSegments,
      'arch.layout.json',
      validateArchLayout(layout)
    );
  }

  async listProposals(): Promise<ArchProposal[]> {
    const safe = await assertSafeStoreDir(this.repoRoot, this.proposalsSegments, false);
    if (!safe) return [];
    const entries = (await readdir(safe.dir)).filter((f) => f.endsWith('.json')).sort();
    const proposals: ArchProposal[] = [];
    for (const file of entries.slice(0, 100)) {
      const p = await readJsonSafe(
        this.repoRoot,
        this.proposalsSegments,
        file,
        validateArchProposal
      );
      if (p) proposals.push(p);
    }
    return proposals.sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    );
  }

  loadProposal(id: string): Promise<ArchProposal | null> {
    const safeId = slugId(id, 'proposal.id');
    return readJsonSafe(
      this.repoRoot,
      this.proposalsSegments,
      `${safeId}.json`,
      validateArchProposal
    );
  }

  saveProposal(proposal: ArchProposal): Promise<void> {
    const validated = validateArchProposal(proposal);
    return writeJsonAtomic(
      this.repoRoot,
      this.proposalsSegments,
      `${validated.id}.json`,
      validated
    );
  }
}
