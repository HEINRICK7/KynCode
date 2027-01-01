import type { Command } from 'commander';
import {
  probeSignerBackends,
  signWithKey,
  verifyWithPublicKey,
} from '../../infrastructure/runtime/signer.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerSignerCommands(program: Command): void {
  const signer = program
    .command('signer')
    .description('OS keyring / ssh-agent / OpenSSH sshsig and Ed25519 PEM human signing helpers');

  signer
    .command('status')
    .description('Probe available OS human-signing backends (ssh-agent, ssh-keygen, keyring, PEM)')
    .action(async () => output(await probeSignerBackends()));

  signer
    .command('sign')
    .description(
      'Sign a review challenge using OpenSSH sshsig (ssh-agent compatible) or Ed25519 PEM'
    )
    .requiredOption('--input <file>', 'Challenge file to sign')
    .requiredOption('--key <file>', 'OpenSSH key (or .pub when loaded in ssh-agent) or Ed25519 PEM')
    .requiredOption('--out <file>', 'Output signature file')
    .option('--namespace <ns>', 'OpenSSH sshsig namespace', 'kyncode')
    .action(async ({ input, key, out, namespace }) =>
      output(await signWithKey({ inputFile: input, keyFile: key, outFile: out, namespace }))
    );

  signer
    .command('verify')
    .description('Verify a detached OpenSSH sshsig or Ed25519 PEM signature')
    .requiredOption('--input <file>', 'Challenge file that was signed')
    .requiredOption('--public-key <file>', 'OpenSSH ssh-ed25519 .pub or Ed25519 public PEM')
    .requiredOption('--signature <file>', 'Signature file to verify')
    .option('--principal <id>', 'Expected principal label (for sshsig)', 'reviewer')
    .option('--namespace <ns>', 'Expected sshsig namespace', 'kyncode')
    .action(async ({ input, publicKey, signature, principal, namespace }) => {
      const res = await verifyWithPublicKey({
        inputFile: input,
        publicKeyFile: publicKey,
        signatureFile: signature,
        namespace,
        principal,
      });
      output(res);
      if (!res.valid) process.exitCode = 1;
    });
}
