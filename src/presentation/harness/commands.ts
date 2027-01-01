import type { Command } from 'commander';
import { ContextService } from '../../application/context/service.js';
import type { ContextAttachment } from '../../domain/context/retrieval.js';
import { LocalContextReader } from '../../infrastructure/context/local-context-reader.js';
import { connectRuntime } from '../../infrastructure/runtime/workspace.js';
import { connectControl, contractRequired } from '../../infrastructure/control/workspace.js';
import { readJsonInput } from '../shared/json-input.js';
import { validatePolicy } from '../../domain/control/model.js';
import { connectHarness } from '../../infrastructure/harness/workspace.js';
import { probeOrca, observeOrcaSession } from '../../infrastructure/harness/orca.js';

function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}
export function registerHarnessCommands(program: Command) {
  const group = program
    .command('harness')
    .description('Track external agent attempts, recovery and verified delivery');
  group
    .command('start')
    .description('Register an already managed agent execution; no agent launch')
    .requiredOption('--spec <id>', 'Specification ID')
    .requiredOption(
      '--agent <profile>',
      'generic, codex, claude, kiro, antigravity, opencode, orca'
    )
    .requiredOption('--session <label>', 'Explicit external session label, not a credential')
    .option('--max-attempts <count>', 'Total attempts including first', '3')
    .option(
      '--timeout-minutes <count>',
      'Per-attempt logical deadline (does not kill process)',
      '60'
    )
    .option('--checkpoint <id>', 'Attach an explicit checkpoint from the same workflow')
    .option('--contract-policy <file>', 'Bind a reviewed contract JSON before edits')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(
      async ({
        spec,
        agent,
        session,
        maxAttempts,
        timeoutMinutes,
        checkpoint,
        project,
        contractPolicy,
      }) => {
        const policy = contractPolicy ? validatePolicy(await readJsonInput(contractPolicy)) : null;
        if (!policy && (await contractRequired(project)))
          throw new Error('Project requires --contract-policy before starting a harness.');
        const { harness } = await connectHarness(project);
        const run = await harness.start({
          specId: spec,
          agent,
          session,
          maxAttempts: Number(maxAttempts),
          timeoutMinutes: Number(timeoutMinutes),
          checkpointId: checkpoint,
        });
        if (policy) {
          try {
            const contract = await (await connectControl(project)).create(run.runId, policy);
            output({ ...run, contract });
          } catch (error) {
            await harness.cancel(run.runId, 'Contract binding failed before execution');
            throw error;
          }
        } else output(run);
      }
    );
  group
    .command('list')
    .description('List historical and effective harness states in this clone')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectHarness(project)).harness.list()));
  group
    .command('status <id>')
    .description('Inspect event history, effective deadline and current completion evidence')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project }) =>
      output(await (await connectHarness(project)).harness.status(id))
    );
  for (const command of ['pause', 'fail'] as const) {
    const cmd = group
      .command(command + ' <id>')
      .description('Record a reported interruption; does not stop the external agent')
      .requiredOption('--reason <text>', 'Short reason without raw logs or credentials')
      .option('--project <path>', 'Git worktree root', process.cwd());
    if (command === 'pause')
      cmd.requiredOption('--checkpoint <id>', 'Checkpoint from current attempt');
    else cmd.option('--checkpoint <id>', 'Checkpoint from current attempt, if available');
    cmd.action(async (id, { reason, checkpoint, project }) => {
      output(
        await (
          await connectHarness(project)
        ).harness.interrupt(id, command === 'pause' ? 'paused' : 'failed', reason, checkpoint)
      );
    });
  }
  group
    .command('resume <id>')
    .description('Register a new bounded attempt from an explicit checkpoint; no process launch')
    .requiredOption('--checkpoint <id>', 'Checkpoint from the same workflow')
    .requiredOption('--session <label>', 'New external session label')
    .option('--confirm-stopped', 'Confirm previous external agent stopped')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { checkpoint, session, confirmStopped, project }) =>
      output(
        await (
          await connectHarness(project)
        ).harness.resume(id, checkpoint, session, Boolean(confirmStopped))
      )
    );
  group
    .command('cancel <id>')
    .description('Close the harness record without stopping external agents')
    .requiredOption('--reason <text>', 'Short cancellation reason')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { reason, project }) =>
      output(await (await connectHarness(project)).harness.cancel(id, reason))
    );
  group
    .command('finish <id>')
    .description(
      'Complete only using a current snapshot-bound completed spec receipt from this attempt'
    )
    .requiredOption('--run <id>', 'Explicit quality run receipt')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { run, project }) =>
      output(await (await connectHarness(project)).harness.finish(id, run))
    );
  group
    .command('context <id>')
    .description('Prepare selective context for the registered running attempt')
    .option('--max-tokens <count>', 'Estimated prompt budget', '5000')
    .option('--global-policy <path>', 'Explicit reviewed global policy')
    .option('--json', 'Emit prompt and provenance as JSON')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project, maxTokens, globalPolicy, json }) => {
      const { workspace, harness } = await connectHarness(project);
      const { state, quality, checkpoint } = await harness.context(id);
      const service = new ContextService(new LocalContextReader(workspace.root, true));
      const attachments: ContextAttachment[] = [
        {
          kind: 'harness-attempt',
          id: state.runId,
          content: { ...state, destination: workspace.scope },
        },
        {
          kind: 'quality-status',
          id: quality.spec.id,
          content: {
            spec: quality.spec,
            state: quality.state,
            runId: quality.run?.id ?? null,
            completionId: quality.completion?.id ?? null,
            results:
              quality.run?.results.map((r) => ({
                gateId: r.gateId,
                status: r.status,
                exitCode: r.exitCode,
              })) ?? [],
          },
        },
      ];
      const contract = await (await connectControl(project)).forHarness(id);
      if (contract)
        attachments.push({
          kind: 'agent-contract',
          id: contract.id,
          content: {
            contract,
            instructions:
              'Before each proposed action call kyn contract check with an exact JSON action. Do not proceed on deny or review; obtain human approval. Finish only with current contract audit and quality evidence. This is a cooperative protocol, not a sandbox.',
          },
        });
      const binding = (await (await connectRuntime(project)).bindings()).find(
        (b) => b.harnessId === state.runId && b.attempt === state.attempt
      );
      if (binding)
        attachments.push({
          kind: 'native-runtime',
          id: binding.id,
          content: {
            provider: binding.provider,
            attempt: binding.attempt,
            instructions:
              'Native hooks are configured explicitly by the operator. Do not alter, disable, simulate or bypass hooks and native permissions. A signed review request needs the independent reviewer; do not attempt to approve it yourself. Completion requires matched observations and signed current delivery.',
          },
        });
      if (checkpoint)
        attachments.push({ kind: 'checkpoint', id: checkpoint.id, content: checkpoint });
      const packet = await service.prepare({
        task: quality.spec.title + ' — ' + quality.spec.objective,
        agent: state.agent,
        maxTokens: Number(maxTokens),
        globalPolicy,
        attachments,
      });
      if (json) output(packet);
      else process.stdout.write(packet.prompt);
    });
  group
    .command('observe <id>')
    .description('Record the last Orca-reported session state without inferring task completion')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project }) => {
      const { harness, workspace } = await connectHarness(project);
      output(await harness.observe(id, (session) => observeOrcaSession(workspace.root, session)));
    });
  group
    .command('orca-probe')
    .description('Check official Orca CLI JSON responses using read-only commands')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => {
      const { workspace } = await connectHarness(project);
      const result = await probeOrca(workspace.root);
      output(result);
      if (result.runtime !== 'responded' || result.worktree !== 'responded') process.exitCode = 1;
    });
}
