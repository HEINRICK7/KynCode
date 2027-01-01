import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../memory/workspace.js';

export const PRE_PUSH_MARKER = '# managed-by: kyncode-pre-push-v1';

async function resolveHooksDir(projectRoot: string): Promise<string> {
  const rel = await git(projectRoot, 'rev-parse', '--git-path', 'hooks');
  return rel.startsWith('/') ? rel : join(projectRoot, rel);
}

export function buildPrePushScript(cliEntryPath: string): string {
  const safeCli = cliEntryPath.replace(/'/g, "'\"'\"'");
  return `#!/usr/bin/env bash
${PRE_PUSH_MARKER}
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
echo "[kyncode pre-push] running arch guard..."
node '${safeCli}' arch guard --project "$ROOT"
if [ -f "$ROOT/.kyncode/contracts.lock.json" ]; then
  echo "[kyncode pre-push] checking contracts..."
  node '${safeCli}' contracts check --project "$ROOT"
fi
if [ -d "$ROOT/docs/domain" ]; then
  echo "[kyncode pre-push] checking docs/domain..."
  node '${safeCli}' domain-check --project "$ROOT"
fi
`;
}

async function assertSafeHooksDir(hooksDir: string, create: boolean): Promise<string> {
  if (create) await mkdir(hooksDir, { recursive: true });
  const st = await lstat(hooksDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Refusing symlink or non-directory Git hooks path: ${hooksDir}`);
  }
  return realpath(hooksDir);
}

export async function inspectPrePushHook(projectRoot: string): Promise<{
  hooksDir: string;
  hookPath: string;
  exists: boolean;
  managedByKyncode: boolean;
  isSymlink: boolean;
}> {
  const hooksDir = await resolveHooksDir(projectRoot);
  const hookPath = join(hooksDir, 'pre-push');
  try {
    const dirSt = await lstat(hooksDir);
    if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
      return { hooksDir, hookPath, exists: true, managedByKyncode: false, isSymlink: true };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hooksDir, hookPath, exists: false, managedByKyncode: false, isSymlink: false };
    }
    throw err;
  }
  try {
    const st = await lstat(hookPath);
    if (st.isSymbolicLink()) {
      return { hooksDir, hookPath, exists: true, managedByKyncode: false, isSymlink: true };
    }
    if (!st.isFile()) {
      return { hooksDir, hookPath, exists: true, managedByKyncode: false, isSymlink: false };
    }
    const content = await readFile(hookPath, 'utf8');
    return {
      hooksDir,
      hookPath,
      exists: true,
      managedByKyncode: content.includes(PRE_PUSH_MARKER),
      isSymlink: false,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hooksDir, hookPath, exists: false, managedByKyncode: false, isSymlink: false };
    }
    throw err;
  }
}

export async function installPrePushHook(
  projectRoot: string,
  cliEntryPath: string,
  force = false
): Promise<{ installed: boolean; hookPath: string; replaced: boolean }> {
  const state = await inspectPrePushHook(projectRoot);
  if (state.isSymlink) {
    throw new Error(`Refusing to write through symlinked hook path: ${state.hookPath}`);
  }
  if (state.exists && !state.managedByKyncode && !force) {
    throw new Error(
      `Existing non-KynCode pre-push hook found at ${state.hookPath}. Pass --force to replace it.`
    );
  }
  const safeDir = await assertSafeHooksDir(state.hooksDir, true);
  const target = join(safeDir, 'pre-push');
  try {
    const existing = await lstat(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to replace symlink or non-regular file: ${target}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const tmp = join(safeDir, `.kyn-pre-push-${randomUUID()}.tmp`);
  try {
    const handle = await open(
      tmp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o755
    );
    try {
      await handle.writeFile(buildPrePushScript(cliEntryPath), 'utf8');
    } finally {
      await handle.close();
    }
    await chmod(tmp, 0o755);
    await rename(tmp, target);
  } finally {
    await rm(tmp, { force: true });
  }
  return { installed: true, hookPath: target, replaced: state.exists };
}
