import { execFile, spawn } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  formatAllowedSignersLine,
  isOpenSshPublicKey,
  isPemPublicKey,
  validateSignerNamespace,
  type SignerBackendStatus,
} from '../../domain/runtime/sshsig.js';
import { readBounded } from './workspace.js';

const exec = promisify(execFile);

async function probeBinary(bin: string, args: string[]): Promise<string | null> {
  try {
    const res = await exec(bin, args, { encoding: 'utf8', timeout: 3000 });
    return (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] || 'available';
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string };
    if (e.code === 'ENOENT') return null;
    return (e.stdout || e.stderr || '').trim().split(/\r?\n/)[0] || 'present';
  }
}

export async function probeSignerBackends(): Promise<{
  backends: SignerBackendStatus[];
  sshAgentKeys: number;
  recommended: string;
}> {
  const sshKeygen = await probeBinary('ssh-keygen', ['-?']);
  const agentSock = process.env.SSH_AUTH_SOCK;
  let sshAgentKeys = 0;
  let sshAgentAvailable = false;
  let sshAgentDetail = 'SSH_AUTH_SOCK not set';
  if (agentSock) {
    try {
      const res = await exec('ssh-add', ['-l'], { encoding: 'utf8', timeout: 3000 });
      const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
      sshAgentKeys = lines.length;
      sshAgentAvailable = sshAgentKeys > 0;
      sshAgentDetail = `${sshAgentKeys} key(s) loaded in ssh-agent`;
    } catch {
      sshAgentDetail = 'ssh-agent reachable with no loaded keys (or locked)';
    }
  }
  const secretTool =
    process.platform === 'linux' ? await probeBinary('secret-tool', ['--version']) : null;
  const macSecurity =
    process.platform === 'darwin' ? await probeBinary('security', ['help']) : null;

  const backends: SignerBackendStatus[] = [
    {
      id: 'ssh-agent',
      available: sshAgentAvailable,
      detail: sshAgentDetail,
    },
    {
      id: 'ssh-keygen-sshsig',
      available: sshKeygen !== null,
      detail: sshKeygen
        ? 'ssh-keygen available for sshsig Ed25519 (-Y sign/verify)'
        : 'ssh-keygen not found',
    },
    {
      id: 'linux-secret-tool',
      available: secretTool !== null,
      detail:
        process.platform === 'linux'
          ? secretTool
            ? 'Freedesktop Secret Service CLI available'
            : 'secret-tool not installed'
          : 'Linux only',
    },
    {
      id: 'macos-keychain',
      available: macSecurity !== null,
      detail: process.platform === 'darwin' ? 'macOS Keychain CLI available' : 'macOS only',
    },
    {
      id: 'pem-file',
      available: true,
      detail: 'External Ed25519 PEM file fallback (store outside agent workspace)',
    },
  ];
  const recommended = sshAgentAvailable
    ? 'ssh-agent'
    : sshKeygen !== null
      ? 'ssh-keygen-sshsig'
      : 'pem-file';
  return { backends, sshAgentKeys, recommended };
}

export async function signWithKey(options: {
  inputFile: string;
  keyFile: string;
  outFile: string;
  namespace: string;
}): Promise<{ mode: 'sshsig' | 'pem-ed25519'; outFile: string; namespace: string }> {
  const ns = validateSignerNamespace(options.namespace);
  const payload = await readBounded(options.inputFile, 256 * 1024);
  const keyText = (await readBounded(options.keyFile, 16 * 1024)).toString('utf8');

  if (keyText.includes('BEGIN PRIVATE KEY')) {
    const priv = createPrivateKey(keyText);
    if (priv.asymmetricKeyType !== 'ed25519') {
      throw new Error('Only Ed25519 private keys are supported.');
    }
    const sig = sign(null, payload, priv);
    const handle = await open(
      options.outFile,
      constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600
    );
    try {
      await handle.writeFile(sig);
    } finally {
      await handle.close();
    }
    return { mode: 'pem-ed25519', outFile: options.outFile, namespace: ns };
  }

  // OpenSSH private or public key (public key works directly with ssh-agent!).
  const dir = await mkdtemp(join(tmpdir(), 'kyn-sshsig-'));
  try {
    const dataPath = join(dir, 'challenge');
    await writeFile(dataPath, payload, { mode: 0o600 });
    const signArgs = keyText.trim().startsWith('ssh-')
      ? ['-Y', 'sign', '-U', '-f', options.keyFile, '-n', ns, dataPath]
      : ['-Y', 'sign', '-f', options.keyFile, '-n', ns, dataPath];
    await exec('ssh-keygen', signArgs, {
      encoding: 'utf8',
      timeout: 15000,
    });
    const sigContent = await readFile(`${dataPath}.sig`);
    const handle = await open(
      options.outFile,
      constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600
    );
    try {
      await handle.writeFile(sigContent);
    } finally {
      await handle.close();
    }
    return { mode: 'sshsig', outFile: options.outFile, namespace: ns };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function verifyWithPublicKey(options: {
  inputFile: string;
  publicKeyFile: string;
  signatureFile: string;
  namespace: string;
  principal?: string;
}): Promise<{ valid: boolean; mode: 'sshsig' | 'pem-ed25519' }> {
  const ns = validateSignerNamespace(options.namespace);
  const payload = await readBounded(options.inputFile, 256 * 1024);
  const pubText = (await readBounded(options.publicKeyFile, 16 * 1024)).toString('utf8');
  const sigBytes = await readBounded(options.signatureFile, 16 * 1024);

  if (isPemPublicKey(pubText)) {
    try {
      const pub = createPublicKey(pubText);
      const valid = pub.asymmetricKeyType === 'ed25519' && verify(null, payload, pub, sigBytes);
      return { valid, mode: 'pem-ed25519' };
    } catch {
      return { valid: false, mode: 'pem-ed25519' };
    }
  }

  if (!isOpenSshPublicKey(pubText)) {
    throw new Error('Public key must be an Ed25519 PEM or OpenSSH ssh-ed25519 public key.');
  }
  const principal = options.principal ?? 'reviewer';
  const dir = await mkdtemp(join(tmpdir(), 'kyn-sshver-'));
  try {
    const allowedPath = join(dir, 'allowed_signers');
    const sigPath = join(dir, 'challenge.sig');
    const line = formatAllowedSignersLine(principal, pubText).replace(
      'namespaces="kyncode"',
      `namespaces="${ns}"`
    );
    await writeFile(allowedPath, line, { mode: 0o600 });
    await writeFile(sigPath, sigBytes, { mode: 0o600 });
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        'ssh-keygen',
        ['-Y', 'verify', '-f', allowedPath, '-I', principal, '-n', ns, '-s', sigPath],
        { stdio: ['pipe', 'ignore', 'ignore'], shell: false }
      );
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Verification timed out.'));
      }, 10000);
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      child.stdin?.end(payload);
    });
    return { valid: exitCode === 0, mode: 'sshsig' };
  } catch {
    return { valid: false, mode: 'sshsig' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
