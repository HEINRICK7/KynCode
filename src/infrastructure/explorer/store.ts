import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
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

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

async function readJsonSafe<T>(filePath: string, validate: (v: unknown) => T): Promise<T | null> {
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
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > MAX_STORE_BYTES) {
      throw new Error(`Unsafe or oversized explorer file: ${filePath}`);
    }
    const raw = await handle.readFile('utf8');
    return validate(JSON.parse(raw));
  } finally {
    await handle.close();
  }
}

async function writeJsonAtomic(dir: string, filename: string, value: unknown): Promise<void> {
  await mkdir(dir, { recursive: true });
  const dirStat = await lstat(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Refusing symlink directory in explorer store: ${dir}`);
  }
  const target = join(dir, filename);
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink: ${target}`);
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const text = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(text) > MAX_STORE_BYTES) {
    throw new Error('Explorer file exceeds maximum size (2MB).');
  }
  const temp = join(dir, `.pending-${randomUUID()}`);
  try {
    const handle = await open(temp, 'wx', 0o644);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

export class LocalExplorerStore implements ExplorerStorePort {
  private readonly baseDir: string;
  private readonly proposalsDir: string;

  constructor(repoRoot: string) {
    this.baseDir = join(repoRoot, '.kyncode');
    this.proposalsDir = join(this.baseDir, 'arch.proposals');
  }

  loadGraph(): Promise<ArchGraph | null> {
    return readJsonSafe(join(this.baseDir, 'arch.graph.json'), validateArchGraph);
  }

  saveGraph(graph: ArchGraph): Promise<void> {
    return writeJsonAtomic(this.baseDir, 'arch.graph.json', validateArchGraph(graph));
  }

  loadWorkflows(): Promise<ArchWorkflowsDocument | null> {
    return readJsonSafe(join(this.baseDir, 'arch.workflows.json'), validateArchWorkflowsDocument);
  }

  saveWorkflows(doc: ArchWorkflowsDocument): Promise<void> {
    return writeJsonAtomic(this.baseDir, 'arch.workflows.json', validateArchWorkflowsDocument(doc));
  }

  loadLayout(): Promise<ArchLayout | null> {
    return readJsonSafe(join(this.baseDir, 'arch.layout.json'), validateArchLayout);
  }

  saveLayout(layout: ArchLayout): Promise<void> {
    return writeJsonAtomic(this.baseDir, 'arch.layout.json', validateArchLayout(layout));
  }

  async listProposals(): Promise<ArchProposal[]> {
    let entries: string[];
    try {
      const stat = await lstat(this.proposalsDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('Refusing symlink .kyncode/arch.proposals directory.');
      }
      entries = (await readdir(this.proposalsDir)).filter((f) => f.endsWith('.json')).sort();
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const proposals: ArchProposal[] = [];
    for (const file of entries.slice(0, 100)) {
      const p = await readJsonSafe(join(this.proposalsDir, file), validateArchProposal);
      if (p) proposals.push(p);
    }
    return proposals.sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    );
  }

  loadProposal(id: string): Promise<ArchProposal | null> {
    const safeId = slugId(id, 'proposal.id');
    return readJsonSafe(join(this.proposalsDir, `${safeId}.json`), validateArchProposal);
  }

  saveProposal(proposal: ArchProposal): Promise<void> {
    const validated = validateArchProposal(proposal);
    return writeJsonAtomic(this.proposalsDir, `${validated.id}.json`, validated);
  }
}
