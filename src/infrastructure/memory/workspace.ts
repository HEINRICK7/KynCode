import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { WorkspaceScope } from '../../domain/memory/checkpoint.js';
import { FileCheckpointRepository } from './file-repository.js';

const exec = promisify(execFile);
function identity(kind: string, path: string): string {
  return createHash('sha256')
    .update(kind + '\0' + path)
    .digest('hex');
}

export async function git(root: string, ...args: string[]): Promise<string> {
  // Prevent inherited Git routing variables from redirecting the explicit project.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  );
  const { stdout } = await exec('git', ['--no-optional-locks', '-C', root, ...args], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 65536,
    env: { ...env, LC_ALL: 'C' },
  });
  return stdout.replace(/\r?\n$/, '');
}

async function optionalGit(root: string, ...args: string[]): Promise<string | null> {
  try {
    return await git(root, ...args);
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

export async function openMemoryWorkspace(
  path: string,
  stateHome?: string
): Promise<{
  root: string;
  scope: WorkspaceScope;
  repository: FileCheckpointRepository;
  storage: { base: string; prefix: string[]; createBase: boolean };
}> {
  const root = await realpath(path);
  if (!(await stat(root)).isDirectory()) throw new Error('Project must be a directory.');
  let top: string | undefined;
  try {
    top = await git(root, 'rev-parse', '--path-format=absolute', '--show-toplevel');
  } catch (error) {
    const gitError = error as { code?: unknown; stderr?: string };
    if (gitError.code === 'ENOENT') throw new Error('Git is required for workspace identity.');
    if (gitError.code !== 128 || !gitError.stderr?.includes('not a git repository'))
      throw new Error('Could not determine Git workspace identity.', { cause: error });
  }
  if (top !== undefined) {
    if ((await realpath(top)) !== root)
      throw new Error('Run memory commands from the Git worktree root or use --project.');
    const common = await realpath(
      await git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    );
    const gitDir = await realpath(
      await git(root, 'rev-parse', '--path-format=absolute', '--git-dir')
    );
    const branch = await optionalGit(root, 'symbolic-ref', '--quiet', '--short', 'HEAD');
    const head = await optionalGit(root, 'rev-parse', '--quiet', '--verify', 'HEAD');
    const scope: WorkspaceScope = {
      kind: 'git',
      projectId: identity('git-project', common),
      worktreeId: identity('git-worktree', gitDir),
      branch,
      head,
    };
    return {
      root,
      scope,
      repository: new FileCheckpointRepository(common, ['kyncode', 'memory', 'v1', 'checkpoints']),
      storage: { base: common, prefix: ['kyncode'], createBase: false },
    };
  }
  const configured = stateHome ?? process.env.XDG_STATE_HOME;
  const base =
    configured && isAbsolute(configured) ? configured : join(homedir(), '.local', 'state');
  const projectId = identity('directory-project', root);
  const scope: WorkspaceScope = {
    kind: 'directory',
    projectId,
    worktreeId: identity('directory-worktree', root),
    branch: null,
    head: null,
  };
  return {
    root,
    scope,
    storage: { base, prefix: ['kyncode', 'projects', projectId], createBase: true },
    repository: new FileCheckpointRepository(
      base,
      ['kyncode', 'projects', projectId, 'memory', 'v1', 'checkpoints'],
      true
    ),
  };
}
