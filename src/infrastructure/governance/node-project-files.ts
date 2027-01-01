import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProjectFiles, ProjectPath } from '../../application/governance/workspace.js';

const allowedPaths = new Set<string>([
  '.kyncode/governance.md',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.kiro/steering/kyncode.md',
  'sophiAgents/context/architecture.md',
  'sophiAgents/context/coding-patterns.md',
]);

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export class NodeProjectFiles implements ProjectFiles {
  constructor(private readonly root: string) {}

  private async safePath(relative: ProjectPath): Promise<string> {
    if (!allowedPaths.has(relative)) throw new Error('Unapproved context path.');
    const root = await realpath(this.root);
    let absolute = root;
    const parts = relative.split('/');
    for (const [index, part] of parts.entries()) {
      absolute = join(absolute, part);
      try {
        const stat = await lstat(absolute);
        if (stat.isSymbolicLink()) throw new Error('Refusing to follow symlink: ' + relative);
        if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
          throw new Error('Unexpected filesystem entry: ' + relative);
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return absolute;
  }

  async read(path: ProjectPath): Promise<string | undefined> {
    const absolute = await this.safePath(path);
    try {
      return await readFile(absolute, 'utf8');
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async write(path: ProjectPath, expected: string | undefined, content: string): Promise<void> {
    const absolute = await this.safePath(path);
    await mkdir(dirname(absolute), { recursive: true });
    await this.safePath(path);
    if ((await this.read(path)) !== expected)
      throw new Error('Concurrent change detected: ' + path);
    if (expected === undefined) {
      await writeFile(absolute, content, { encoding: 'utf8', flag: 'wx' });
      return;
    }
    const temporary = join(dirname(absolute), '.kyn-' + randomUUID() + '.tmp');
    try {
      const mode = (await lstat(absolute)).mode & 0o777;
      await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode });
      if ((await this.read(path)) !== expected)
        throw new Error('Concurrent change detected: ' + path);
      await rename(temporary, absolute);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
