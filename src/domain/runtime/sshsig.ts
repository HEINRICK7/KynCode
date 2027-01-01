// Pure SSH/Ed25519 human signer metadata & allowed-signers formatting (no Node imports).

export type SignerBackendId =
  | 'ssh-keygen-sshsig'
  | 'ssh-agent'
  | 'linux-secret-tool'
  | 'macos-keychain'
  | 'pem-file';

export interface SignerBackendStatus {
  id: SignerBackendId;
  available: boolean;
  detail: string;
}

export function validateSignerNamespace(raw: string): string {
  const ns = raw.trim();
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(ns)) {
    throw new Error(`Invalid signer namespace "${raw}". Expected alphanumeric/._- (1..64).`);
  }
  return ns;
}

export function formatAllowedSignersLine(principal: string, openSshPublicKey: string): string {
  const id = principal.trim();
  if (!/^[a-zA-Z0-9@._-]{1,80}$/.test(id)) {
    throw new Error(`Invalid signer principal "${principal}".`);
  }
  const key = openSshPublicKey.trim().split(/\s+/);
  if (key.length < 2 || !key[0].startsWith('ssh-ed25519')) {
    throw new Error('Expected an OpenSSH ssh-ed25519 public key.');
  }
  return `${id} namespaces="kyncode" ${key[0]} ${key[1]}\n`;
}

export function isOpenSshPublicKey(content: string): boolean {
  return content.trim().startsWith('ssh-ed25519 ');
}

export function isPemPublicKey(content: string): boolean {
  return content.trim().startsWith('-----BEGIN PUBLIC KEY-----');
}
