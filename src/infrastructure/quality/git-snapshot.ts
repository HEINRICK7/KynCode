import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maxFile = 64 * 1024 * 1024;
const maxTotal = 512 * 1024 * 1024;

async function gitBytes(root: string, ...args: string[]): Promise<Buffer> {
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
export async function gitPaths(root: string): Promise<string[]> {
  const data = await gitBytes(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z');
  const paths = [
    ...new Set(new TextDecoder('utf-8', { fatal: true }).decode(data).split('\0').filter(Boolean)),
  ].sort();
  if (paths.length > 12000)
    throw new Error('Quality snapshot exceeds supported file count (12000).');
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
    throw new Error('Unsupported Git snapshot path.');
  let absolute = root;
  for (const [i, part] of parts.entries()) {
    absolute = join(absolute, part);
    try {
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) throw new Error('Quality snapshot refuses symlinks.');
      if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
        throw new Error('Quality snapshot requires regular files; submodules are not supported.');
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }
  return absolute;
}
export async function readSafeFile(root: string, relative: string, limit: number): Promise<Buffer> {
  const path = await safeFile(root, relative);
  if (!path) throw new Error('Required quality file is missing.');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit)
      throw new Error('Quality file exceeds supported size.');
    const result = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < result.length) {
      const { bytesRead } = await handle.read(result, used, result.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    const after = await handle.stat();
    if (used !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw new Error('Quality file changed during read.');
    return result.subarray(0, used);
  } finally {
    await handle.close();
  }
}
export async function gitSnapshot(root: string): Promise<string> {
  const hash = createHash('sha256');
  // Index and HEAD/branch are included, not just the working-tree bytes.
  const index = await gitBytes(root, 'ls-files', '--stage', '-z');
  hash.update(index);
  let head: Buffer;
  try {
    head = await gitBytes(root, 'rev-parse', '--verify', 'HEAD');
  } catch (error) {
    if ((error as { code?: unknown }).code !== 128) throw error;
    head = Buffer.from('unborn');
  }
  hash.update(JSON.stringify(['head', head.toString('hex')]));
  let branch: Buffer;
  try {
    branch = await gitBytes(root, 'symbolic-ref', '--quiet', 'HEAD');
  } catch (error) {
    if ((error as { code?: unknown }).code !== 1) throw error;
    branch = Buffer.from('detached');
  }
  hash.update(JSON.stringify(['branch', branch.toString('hex')]));
  const paths = [
    ...new Set([...(await gitPaths(root)), '.kyncode/quality.json', '.kyncode/governance.md']),
  ].sort();
  let total = 0;
  for (const relative of paths) {
    const path = await safeFile(root, relative);
    if (!path) {
      hash.update(JSON.stringify([relative, 'missing']));
      continue;
    }
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxFile || total + stat.size > maxTotal)
        throw new Error('Quality snapshot exceeds supported size (64 MiB/file, 512 MiB total).');
      const fileHash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        bytes += chunk.length;
        if (bytes > stat.size) throw new Error('Quality file changed during snapshot.');
        fileHash.update(chunk);
      }
      const after = await handle.stat();
      if (
        bytes !== stat.size ||
        after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs ||
        after.mode !== stat.mode
      )
        throw new Error('Quality file changed during snapshot.');
      hash.update(JSON.stringify([relative, stat.mode & 0o777, bytes, fileHash.digest('hex')]));
      total += bytes;
    } finally {
      await handle.close();
    }
  }
  if (!(await gitBytes(root, 'ls-files', '--stage', '-z')).equals(index))
    throw new Error('Git index changed during quality snapshot.');
  return hash.digest('hex');
}
