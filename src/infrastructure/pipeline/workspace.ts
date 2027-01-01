import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  PipelineService,
  type GitCheckpointPort,
  type PipelineReportPort,
  type PipelineStorePort,
} from '../../application/pipeline/service.js';
import { validatePipelineEvent, type PipelineEvent } from '../../domain/pipeline/model.js';
import { connectArchGuard } from '../arch-guard/analyzer.js';
import { writeSafeProjectFile } from '../autonomous/config-loader.js';
import { checkProjectDomainDocs } from '../context/domain-docs-reader.js';
import { connectContracts } from '../contracts/workspace.js';
import { connectTieredGates } from '../gates/runner.js';
import { connectMemoryJournal } from '../memory/journal-store.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { gitBytes } from '../workspace/git-files.js';

const exec = promisify(execFile);

async function gitWithIndex(root: string, indexFile: string, ...args: string[]): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  );
  const res = await exec('git', ['--no-optional-locks', '-C', root, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...env, LC_ALL: 'C', GIT_INDEX_FILE: indexFile },
  });
  return res.stdout.trim();
}

function parseNul(buf: Buffer): string[] {
  return new TextDecoder('utf-8', { fatal: true }).decode(buf).split('\0').filter(Boolean);
}

const PRESERVED_PREFIXES = ['.kyncode/reports/', '.kyncode/memory/'];

function isPreserved(path: string): boolean {
  return PRESERVED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export class LocalGitCheckpointPort implements GitCheckpointPort {
  constructor(private readonly projectRoot: string) {}

  async headCommit(): Promise<string | null> {
    try {
      const out = new TextDecoder('utf-8', { fatal: true })
        .decode(await gitBytes(this.projectRoot, 'rev-parse', '--verify', 'HEAD'))
        .trim();
      return out || null;
    } catch {
      return null;
    }
  }

  async captureSnapshot(
    pipelineId: string,
    label: string
  ): Promise<{ ref: string; treeOid: string }> {
    const tmpDir = await mkdtemp(join(tmpdir(), 'kyn-ckpt-'));
    const indexFile = join(tmpDir, 'index');
    try {
      const head = await this.headCommit();
      if (head) {
        await gitWithIndex(this.projectRoot, indexFile, 'read-tree', head);
      }
      await gitWithIndex(this.projectRoot, indexFile, 'add', '-A');
      const treeOid = await gitWithIndex(this.projectRoot, indexFile, 'write-tree');
      const commitOid = await gitWithIndex(
        this.projectRoot,
        indexFile,
        'commit-tree',
        treeOid,
        '-m',
        `kyncode checkpoint ${pipelineId} ${label}`
      );
      const safeLabel = label.replace(/[^a-zA-Z0-9._-]/g, '-');
      const ref = `refs/kyncode/checkpoints/${pipelineId}/${safeLabel}`;
      await gitBytes(this.projectRoot, 'update-ref', ref, commitOid);
      return { ref, treeOid };
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  async restoreSnapshot(treeOid: string): Promise<void> {
    if (!/^[a-f0-9]{40,64}$/.test(treeOid)) {
      throw new Error(`Invalid tree OID: ${treeOid}`);
    }
    const targetFiles = new Set(
      parseNul(await gitBytes(this.projectRoot, 'ls-tree', '-r', '--name-only', '-z', treeOid))
    );
    const currentFiles = parseNul(
      await gitBytes(
        this.projectRoot,
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z'
      )
    );
    for (const file of currentFiles) {
      if (isPreserved(file)) continue;
      if (!targetFiles.has(file)) {
        await rm(join(this.projectRoot, file), { force: true });
      }
    }
    const restorePaths = [...targetFiles].filter((f) => !isPreserved(f));
    if (restorePaths.length > 0) {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
      );
      // Restore files from snapshot tree in chunks to avoid ARG_MAX limits.
      for (let i = 0; i < restorePaths.length; i += 200) {
        const chunk = restorePaths.slice(i, i + 200);
        await exec(
          'git',
          ['--no-optional-locks', '-C', this.projectRoot, 'checkout', treeOid, '--', ...chunk],
          { encoding: 'utf8', timeout: 15000, env: { ...env, LC_ALL: 'C' } }
        );
      }
    }
  }

  async listChangedFiles(baselineCommit: string | null): Promise<string[]> {
    const files = new Set<string>();
    const statusEntries = parseNul(await gitBytes(this.projectRoot, 'status', '--porcelain', '-z'));
    let i = 0;
    while (i < statusEntries.length) {
      const entry = statusEntries[i++];
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      files.add(entry.slice(3));
      if (code.includes('R') || code.includes('C')) {
        if (i < statusEntries.length) files.add(statusEntries[i++]);
      }
    }
    if (baselineCommit && /^[a-f0-9]{40,64}$/.test(baselineCommit)) {
      try {
        const diff = parseNul(
          await gitBytes(this.projectRoot, 'diff', '--name-only', '-z', `${baselineCommit}...HEAD`)
        );
        for (const f of diff) files.add(f);
      } catch {
        // Ignore if baseline commit is unreachable.
      }
    }
    return [...files].sort();
  }
}

export class LocalPipelineReportPort implements PipelineReportPort {
  constructor(private readonly projectRoot: string) {}

  async writeReport(relativePath: string, content: string): Promise<string> {
    return writeSafeProjectFile(this.projectRoot, relativePath, content, true);
  }

  async checkDomainDocs() {
    return checkProjectDomainDocs(this.projectRoot);
  }
}

export async function connectPipeline(projectRoot: string) {
  const [ws, archCtx, gatesCtx, contractCtx, journal] = await Promise.all([
    openMemoryWorkspace(projectRoot),
    connectArchGuard(projectRoot),
    connectTieredGates(projectRoot),
    connectContracts(projectRoot),
    connectMemoryJournal(projectRoot),
  ]);
  const repo = new FileRecordRepository<PipelineEvent>(
    ws.storage.base,
    [...ws.storage.prefix, 'pipeline', 'v1', 'events'],
    validatePipelineEvent,
    'pipeline-event',
    262144,
    ws.storage.createBase
  );
  const store: PipelineStorePort = {
    listEvents: () => repo.list(),
    appendEvent: (event) => repo.append(event),
  };
  const service = new PipelineService(
    archCtx.config,
    store,
    new LocalGitCheckpointPort(ws.root),
    new LocalPipelineReportPort(ws.root),
    archCtx.service,
    gatesCtx.service,
    contractCtx.service,
    journal,
    randomUUID,
    () => new Date().toISOString()
  );
  return { config: archCtx.config, service, workspace: ws };
}
