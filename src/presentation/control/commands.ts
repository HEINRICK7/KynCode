import { writeFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { LocalGitImpact } from '../../infrastructure/explorer/git-impact.js';
import {
  buildChallengeDigest,
  startExplorerLiveServer,
} from '../../infrastructure/explorer/live-server.js';
import { connectMemoryJournal } from '../../infrastructure/memory/journal-store.js';
import { connectExplorer } from '../../infrastructure/explorer/workspace.js';
import { connectRuntime } from '../../infrastructure/runtime/workspace.js';
import { connectControl } from '../../infrastructure/control/workspace.js';
import { connectHarness } from '../../infrastructure/harness/workspace.js';
import { readJsonInput } from '../shared/json-input.js';
import { renderExplorerDashboard } from './dashboard.js';
const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));
export function registerControlCommands(program: Command) {
  const group = program
    .command('contract')
    .description('Bind agent policies and enforce reviewed harness completion');
  const project = (cmd: Command) =>
    cmd.option('--project <path>', 'Git worktree root', process.cwd());
  project(
    group
      .command('create')
      .description('Bind immutable policy to a clean first harness attempt')
      .requiredOption('--harness <id>')
      .requiredOption('--input <file>', 'Policy JSON or - for stdin')
  ).action(async ({ project, harness, input }) =>
    output(await (await connectControl(project)).create(harness, await readJsonInput(input)))
  );
  project(group.command('list').description('List contracts in this Git clone')).action(
    async ({ project }) => output(await (await connectControl(project)).list())
  );
  project(
    group
      .command('history <id>')
      .description('Inspect local immutable approvals and usage receipts')
  ).action(async (id, { project }) => output(await (await connectControl(project)).history(id)));
  project(
    group
      .command('check <id>')
      .description('Evaluate a proposed action, without executing it')
      .requiredOption('--input <file>')
  ).action(async (id, { project, input }) => {
    const result = await (await connectControl(project)).check(id, await readJsonInput(input));
    output(result);
    if (result.verdict !== 'allow') process.exitCode = result.verdict === 'review' ? 2 : 1;
  });
  project(
    group
      .command('approve-action <id>')
      .description('Approve a specific reviewed action and snapshot')
      .requiredOption('--input <file>')
      .requiredOption('--digest <digest>')
      .requiredOption('--note <text>')
  ).action(async (id, { project, input, digest, note }) =>
    output(
      await (
        await connectControl(project)
      ).approveAction(id, await readJsonInput(input), digest, note)
    )
  );
  project(
    group
      .command('usage <id>')
      .description('Record cumulative measured usage for the current attempt (USD micros)')
      .requiredOption('--tokens <count>')
      .requiredOption('--cost-micros <count>')
      .option('--attempt <number>', 'Report an earlier attempt explicitly; defaults to current')
  ).action(async (id, { project, tokens, costMicros, attempt }) =>
    output(
      await (
        await connectControl(project)
      ).usage(
        id,
        Number(tokens),
        Number(costMicros),
        attempt === undefined ? undefined : Number(attempt)
      )
    )
  );
  project(
    group
      .command('audit <id>')
      .description('Review scope, security, budget, conflicts and acceptance')
  ).action(async (id, { project }) => {
    const result = await (await connectControl(project)).audit(id);
    output(result);
    if (!result.ready) process.exitCode = 1;
  });
  project(
    group
      .command('review <id>')
      .description('Record an explicit manual delivery or design review')
      .requiredOption('--kind <kind>', 'delivery or design')
      .option('--checklist <file>', 'Required for design review: JSON file or -')
      .requiredOption('--digest <digest>')
      .requiredOption('--note <text>')
  ).action(async (id, { project, kind, digest, note, checklist }) =>
    output(
      await (
        await connectControl(project)
      ).review(id, kind, digest, note, checklist ? await readJsonInput(checklist) : undefined)
    )
  );
  project(
    group
      .command('finish <id>')
      .description('Complete a contracted harness using current quality and review receipts')
      .requiredOption('--run <id>')
  ).action(async (id, { project, run }) => {
    const control = await connectControl(project);
    const contract = (await control.list()).find((c) => c.id === id);
    if (!contract) throw new Error('Contract not found.');
    output(await (await connectHarness(project)).harness.finish(contract.harnessId, run));
  });
  const control = program
    .command('control')
    .description('Local project intelligence and agent observability');
  project(
    control.command('report').description('Print local contract and harness report as JSON')
  ).action(async ({ project }) =>
    output({
      ...(await (await connectControl(project)).report()),
      runtime: await (await connectRuntime(project)).report(),
    })
  );
  project(
    control
      .command('dashboard')
      .description(
        'Render the offline interactive Project Explorer HTML snapshot (or serve locally read-only)'
      )
      .option('--out <file>', 'Write offline HTML snapshot to a file instead of stdout')
      .option('--proposal <id>', 'Select a planned architecture proposal for comparison')
      .option('--serve', 'Optional read-only live refresh server bound strictly to 127.0.0.1')
      .option(
        '--review-actions',
        'Enable CSRF-protected local review feedback and Ed25519 challenge actions (only with --serve)',
        false
      )
      .option('--port <number>', 'Port for --serve', '4310')
  ).action(async ({ project, out, proposal, serve, reviewActions, port }) => {
    const explorer = await connectExplorer(project);
    if (serve) {
      const reviewHandler = reviewActions
        ? {
            async onFeedback(input: { title: string; summary: string; boundedContext?: string }) {
              const journal = await connectMemoryJournal(project);
              const res = await journal.save({
                category: 'decision',
                title: input.title || 'Feedback de revisão humana',
                summary: input.summary,
                boundedContext: input.boundedContext ?? null,
                tags: ['human-review', 'dashboard-feedback'],
              });
              return { id: res.entry.id, category: res.entry.category };
            },
            async onApproveChallenge(input: { targetId: string; note: string }) {
              const at = new Date().toISOString();
              const gitState = await new LocalGitImpact(project).inspect().catch(() => ({
                branch: 'unknown',
                headCommit: 'no-head',
                dirtyFiles: [] as string[],
              }));
              const dirtyDigest = buildChallengeDigest([...gitState.dirtyFiles].sort().join('\n'));
              const challenge = [
                'kyncode:dashboard-review-challenge:v1',
                `target=${input.targetId}`,
                `branch=${gitState.branch}`,
                `head=${gitState.headCommit}`,
                `dirtyDigest=${dirtyDigest}`,
                `dirtyCount=${gitState.dirtyFiles.length}`,
                `at=${at}`,
                `note=${input.note || 'Approved via Explorer review panel'}`,
              ].join('\n');
              const digest = buildChallengeDigest(challenge);
              return {
                challenge,
                digest,
                commandHint:
                  'Salve o desafio em challenge.txt e assine com: kyn signer sign --input challenge.txt --key <chave-ssh-ou-pem> --out approval.sig',
              };
            },
          }
        : undefined;
      const started = await startExplorerLiveServer({
        port: Number(port),
        getSnapshot: () => explorer.buildSnapshot({ liveMode: true, proposalId: proposal }),
        renderHtml: (snap, token) => renderExplorerDashboard(snap, token),
        reviewActions: reviewHandler,
      });
      console.log(
        JSON.stringify(
          {
            mode: reviewActions ? 'local-live-review-csrf' : 'read-only-local-live',
            url: started.url,
          },
          null,
          2
        )
      );
      return;
    }
    const snapshot = await explorer.buildSnapshot({ liveMode: false, proposalId: proposal });
    const html = renderExplorerDashboard(snapshot);
    if (out) {
      await writeFile(out, html, 'utf8');
      output({ written: true, path: out, bytes: Buffer.byteLength(html) });
    } else {
      process.stdout.write(html);
    }
  });
}
