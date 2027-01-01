import { createPublicKey, verify, randomUUID } from 'node:crypto';
import { realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { exactObject } from '../../domain/shared/record-validation.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { safeFile, readSafeFile } from '../workspace/git-files.js';
import { RuntimeService, type SignatureVerifier } from '../../application/runtime/service.js';
import {
  validateBinding,
  validateRequest,
  validateApproval,
  validateRuntimeEvent,
} from '../../domain/runtime/model.js';
import { connectHarnessCore } from '../harness/core.js';
import { connectControl } from '../control/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { hashRecord, stableRecordId } from '../storage/stable-id.js';
export async function readBounded(path: string, max: number) {
  const h = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const s = await h.stat();
    if (!s.isFile() || s.size > max) throw new Error('Invalid key or signature file.');
    const b = Buffer.alloc(s.size + 1);
    let n = 0;
    while (n < b.length) {
      const { bytesRead } = await h.read(b, n, b.length - n, null);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n !== s.size) throw new Error('File changed while reading.');
    return b.subarray(0, n);
  } finally {
    await h.close();
  }
}
export async function reviewerPublicKey(path: string) {
  const bytes = await readBounded(path, 4096);
  // Never accept a private key accidentally (createPublicKey can derive its public part).
  if (!bytes.toString('utf8').startsWith('-----BEGIN PUBLIC KEY-----'))
    throw new Error('Use only an Ed25519 public PEM, never a private key.');
  const k = createPublicKey(bytes);
  if (k.asymmetricKeyType !== 'ed25519') throw new Error('Reviewer key must be Ed25519.');
  return k.export({ type: 'spki', format: 'der' }).toString('base64');
}
function inside(root: string, path: string) {
  const r = relative(root, path);
  if (r === '..' || r.startsWith('..' + sep) || isAbsolute(r))
    throw new Error('Path is outside the bound Git worktree.');
  return r;
}
export const ed25519Verifier: SignatureVerifier = {
  verify: (publicKey, message, signature) => {
    try {
      const key = createPublicKey({
        key: Buffer.from(publicKey, 'base64'),
        format: 'der',
        type: 'spki',
      });
      return (
        key.asymmetricKeyType === 'ed25519' &&
        verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(signature, 'base64'))
      );
    } catch {
      return false;
    }
  },
};

export async function connectRuntime(project: string) {
  const { workspace, harness } = await connectHarnessCore(project);
  const root = workspace.root;
  const { base, prefix, createBase } = workspace.storage;
  const folder = [...prefix, 'runtime', 'v1'];
  return new RuntimeService(
    {
      bindings: new FileRecordRepository(
        base,
        [...folder, 'bindings'],
        validateBinding,
        'runtime binding',
        16000,
        createBase
      ),
      requests: new FileRecordRepository(
        base,
        [...folder, 'requests'],
        validateRequest,
        'runtime review request',
        16000,
        createBase
      ),
      approvals: new FileRecordRepository(
        base,
        [...folder, 'approvals'],
        validateApproval,
        'signed runtime approval',
        16000,
        createBase
      ),
      events: new FileRecordRepository(
        base,
        [...folder, 'events'],
        validateRuntimeEvent,
        'runtime hook event',
        16000,
        createBase
      ),
    },
    { projectId: workspace.scope.projectId, worktreeId: workspace.scope.worktreeId },
    {
      root,
      assertCwd: async (path) => {
        if (!isAbsolute(path) || (await realpath(path)) !== path)
          throw new Error('Hook cwd must be canonical.');
        inside(root, path);
      },
      resolvePath: (path, cwd) => {
        if (path.split(/[\\/]/).some((p) => p === '..'))
          throw new Error('Traversal is unsupported.');
        return inside(root, resolve(cwd, path)).split(sep).join('/');
      },
    },
    await connectControl(project),
    harness,
    ed25519Verifier,
    hashRecord,
    stableRecordId,
    randomUUID,
    () => new Date().toISOString()
  );
}

export async function runtimeRequired(project: string): Promise<boolean> {
  const { root } = await openMemoryWorkspace(project);
  const name = '.kyncode/runtime.json';
  if (!(await safeFile(root, name))) return false;
  const o = exactObject(
    JSON.parse(
      new TextDecoder('utf8', { fatal: true }).decode(await readSafeFile(root, name, 4096))
    ),
    ['schemaVersion', 'requireRuntime']
  );
  if (o.schemaVersion !== 1 || typeof o.requireRuntime !== 'boolean')
    throw new Error('Invalid runtime project policy.');
  return o.requireRuntime;
}
