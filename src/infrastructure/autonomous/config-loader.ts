import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  defaultUnifiedConfig,
  validateUnifiedConfig,
  type KynUnifiedConfig,
} from '../../domain/autonomous/config.js';
import { readSafeFile, safeFile } from '../workspace/git-files.js';

export const PRIMARY_CONFIG_PATH = '.kyncode/config.json';
export const FALLBACK_CONFIG_PATH = 'kyn.config.json';

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function loadUnifiedConfig(
  root: string
): Promise<{ path: string | null; config: KynUnifiedConfig; exists: boolean }> {
  for (const rel of [PRIMARY_CONFIG_PATH, FALLBACK_CONFIG_PATH]) {
    const found = await safeFile(root, rel);
    if (!found) continue;
    const raw = await readSafeFile(root, rel, 64 * 1024);
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    return { path: rel, config: validateUnifiedConfig(parsed), exists: true };
  }
  return { path: null, config: defaultUnifiedConfig(), exists: false };
}

export async function writeSafeProjectFile(
  root: string,
  relativePath: string,
  content: string,
  allowOverwrite = true
): Promise<string> {
  const parts = relativePath.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p === '.git' || p.includes('\\'))) {
    throw new Error(`Unsafe project write path: ${relativePath}`);
  }
  const rootReal = await realpath(root);
  let cur = rootReal;
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part);
    try {
      const stat = await lstat(cur);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Refusing unsafe directory segment: ${relativePath}`);
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
      await mkdir(cur, { recursive: false });
      const created = await lstat(cur);
      if (created.isSymbolicLink() || !created.isDirectory()) {
        throw new Error(`Refusing symlink created during write: ${relativePath}`);
      }
    }
    const curReal = await realpath(cur);
    if (curReal !== rootReal && !curReal.startsWith(rootReal + sep)) {
      throw new Error(`Directory escapes repository root: ${relativePath}`);
    }
  }
  const target = join(cur, parts.at(-1)!);
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing symlink or non-regular file: ${relativePath}`);
    }
    if (!allowOverwrite) {
      throw new Error(`File already exists: ${relativePath}. Use --force to overwrite.`);
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const tmp = join(dirname(target), `.kyn-${randomUUID()}.tmp`);
  try {
    const handle = await open(
      tmp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o644
    );
    try {
      await handle.writeFile(content, 'utf8');
    } finally {
      await handle.close();
    }
    await rename(tmp, target);
  } finally {
    await rm(tmp, { force: true });
  }
  return relativePath;
}

export async function saveUnifiedConfig(
  root: string,
  config: KynUnifiedConfig,
  force = false
): Promise<string> {
  const validated = validateUnifiedConfig(config);
  return writeSafeProjectFile(
    root,
    PRIMARY_CONFIG_PATH,
    JSON.stringify(validated, null, 2) + '\n',
    force
  );
}
