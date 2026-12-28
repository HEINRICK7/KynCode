import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function gitBytes(root: string, ...args: string[]): Promise<Buffer> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  );
  const result = await exec('git', ['--no-optional-locks', '-C', root, ...args], {
    encoding: 'buffer',
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...env, LC_ALL: 'C' },
  });
  return result.stdout;
}
function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
export async function gitPaths(root: string, approved?: readonly string[]): Promise<string[]> {
  if (approved?.length === 0) return [];
  const selectors =
    approved === undefined ? [] : ['--', ...approved.map((path) => ':(literal)' + path)];
  const data = await gitBytes(
    root,
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    ...selectors
  );
  const paths = [
    ...new Set(new TextDecoder('utf-8', { fatal: true }).decode(data).split('\0').filter(Boolean)),
  ].sort();
  if (paths.length > 12000) throw new Error('Workspace exceeds supported file count (12000).');
  return paths;
}
export async function safeFile(root: string, relative: string) {
  const parts = relative.split('/');
  if (
    parts.some(
      (p) => !p || p === '.' || p === '..' || p === '.git' || p.includes('\\') || p.includes('\0')
    ) ||
    /^[a-z]:/i.test(relative)
  )
    throw new Error('Unsupported workspace path.');
  let absolute = root;
  for (const [i, part] of parts.entries()) {
    absolute = join(absolute, part);
    try {
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error('Workspace refuses symlinks.');
      if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
        throw new Error('Workspace requires regular files; submodules are not supported.');
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }
  return absolute;
}
export async function readSafeFile(root: string, relative: string, limit: number): Promise<Buffer> {
  const path = await safeFile(root, relative);
  if (!path) throw new Error('Required workspace file is missing.');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit)
      throw new Error('Workspace file exceeds supported size.');
    const result = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < result.length) {
      const { bytesRead } = await handle.read(result, used, result.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    const after = await handle.stat();
    if (used !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw new Error('Workspace file changed during read.');
    return result.subarray(0, used);
  } finally {
    await handle.close();
  }
}
