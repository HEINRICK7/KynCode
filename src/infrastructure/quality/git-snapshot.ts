import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { gitBytes, gitPaths, safeFile } from '../workspace/git-files.js';

const maxFile = 64 * 1024 * 1024;
const maxTotal = 512 * 1024 * 1024;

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
    ...new Set([
      ...(await gitPaths(root)),
      '.kyncode/quality.json',
      '.kyncode/governance.md',
      '.kyncode/control.json',
    ]),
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
