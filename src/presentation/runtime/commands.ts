import type { Command } from 'commander';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  connectRuntime,
  readBounded,
  reviewerPublicKey,
} from '../../infrastructure/runtime/workspace.js';
import { parseHook, provider } from '../../domain/runtime/model.js';
import { readJsonInput } from '../shared/json-input.js';
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
function quote(value: string) {
  if (/[\r\n\0]/.test(value)) throw new Error('Unsupported property in hook command.');
  return "'" + value.replace(/'/g, "'\"'\"'") + "'";
}
export function registerRuntimeCommands(program: Command) {
  const group = program
    .command('runtime')
    .description('Native agent hooks and signed operation review');
  const project = (command: Command) =>
    command.option('--project <path>', 'Git worktree root', process.cwd());
  project(
    group
      .command('bind <contract>')
      .description(
        'Bind a native provider session and trusted Ed25519 public key to the current attempt'
      )
      .requiredOption('--provider <provider>', 'claude or codex')
      .requiredOption('--session <native-id>', 'Provider-native session ID, not Orca ID')
      .requiredOption('--public-key <file>', 'External reviewer public PEM')
  ).action(async (contract, { project, provider, session, publicKey }) =>
    print(
      await (
        await connectRuntime(project)
      ).bind(contract, provider, session, await reviewerPublicKey(publicKey))
    )
  );
  project(
    group
      .command('config <binding>')
      .description(
        'Generate provider hook configuration; does not install or overwrite existing hooks'
      )
  ).action(async (id, { project }) => {
    if (process.platform === 'win32')
      throw new Error('POSIX hook configuration only; use the Linux/WSL host.');
    const root = await realpath(project);
    const binding = await (await connectRuntime(root)).configuration(id);
    const cli = fileURLToPath(new URL('../../index.js', import.meta.url));
    const commandFor = (event: string) =>
      [process.execPath, cli, 'runtime', 'hook', id, '--project', root, '--event', event]
        .map(quote)
        .join(' ');
    const events = [
      'SessionStart',
      'PreToolUse',
      'PostToolUse',
      'Stop',
      'SessionEnd',
      ...(binding.provider === 'claude' ? ['PostToolUseFailure'] : []),
    ];
    print({
      hooks: Object.fromEntries(
        events.map((event) => [
          event,
          [{ hooks: [{ type: 'command', command: commandFor(event), timeout: 60 }] }],
        ])
      ),
    });
  });
  project(
    group
      .command('hook <binding>')
      .description('Provider hook entrypoint (JSON stdin; exit 2 blocks PreToolUse)')
      .option('--event <event>', 'Expected provider event; included by generated configuration')
  ).action(async (id, { project, event }) => {
    const observing = (name: unknown) =>
      ['SessionStart', 'SessionEnd', 'PostToolUse', 'PostToolUseFailure', 'Stop'].includes(
        String(name)
      );
    let observation = observing(event);
    try {
      const input = await readJsonInput('-', 262144);
      const actual = (input as { hook_event_name?: unknown } | null)?.hook_event_name;
      if (event !== undefined && event !== actual) throw new Error('Unexpected hook event.');
      observation = observing(event ?? actual);
      const result = await (await connectRuntime(project)).hook(id, input);
      if (result.outcome === 'allow' || result.outcome === 'observed') return;
      console.error(
        'KynCode: ' +
          result.reason +
          (result.requestId ? ' — runtime review ' + result.requestId : '')
      );
    } catch {
      // Do not echo raw hook payload, secrets, provider errors or paths.
      console.error(
        'KynCode: could not validate the bound hook event.' +
          (observation ? ' Observation unavailable.' : ' Blocked.')
      );
    }
    if (!observation) process.exitCode = 2;
  });
  group
    .command('identify')
    .description('Extract only native session ID and event name from explicit provider hook JSON')
    .requiredOption('--provider <provider>')
    .requiredOption('--input <file>', 'JSON file or -')
    .action(async ({ provider: kind, input }) => {
      const p = provider(kind);
      const event = parseHook(await readJsonInput(input, 262144));
      print({ provider: p, sessionId: event.session, event: event.name });
    });
  project(
    group
      .command('challenge <request>')
      .description(
        'Verify the exact reviewed action and print the signing challenge (no trailing newline)'
      )
      .requiredOption('--input <file>', 'Reviewed normalized action JSON or -')
  ).action(async (id, { project, input }) => {
    process.stdout.write(
      await (await connectRuntime(project)).challenge(id, await readJsonInput(input))
    );
  });
  project(
    group
      .command('delivery-request <binding>')
      .description('Generate the exact current delivery signing request')
      .requiredOption('--digest <review-digest>')
  ).action(async (id, { project, digest }) =>
    print(await (await connectRuntime(project)).deliveryRequest(id, digest))
  );
  project(
    group
      .command('approve <request>')
      .description('Import a detached 64-byte Ed25519 signature; no private key required')
      .requiredOption('--signature <file>', 'Binary signature from the trusted reviewer')
  ).action(async (id, { project, signature }) => {
    const bytes = await readBounded(signature, 64);
    if (bytes.length !== 64) throw new Error('Expected a 64-byte Ed25519 signature.');
    print(await (await connectRuntime(project)).approve(id, bytes.toString('base64')));
  });
  project(
    group.command('report').description('Summarize hook observations and signed review requests')
  ).action(async ({ project }) => print(await (await connectRuntime(project)).report()));
  project(
    group.command('history <binding>').description('Inspect sanitized runtime event history')
  ).action(async (id, { project }) => print(await (await connectRuntime(project)).history(id)));
}
