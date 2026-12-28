import type { Command } from 'commander';
import { connectLearning } from '../../infrastructure/learning/workspace.js';
import { readBounded, reviewerPublicKey } from '../../infrastructure/runtime/workspace.js';
import { readJsonInput } from '../shared/json-input.js';

function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

async function readEd25519Signature(file: string): Promise<string> {
  const sigBytes = await readBounded(file, 64);
  if (sigBytes.length !== 64) throw new Error('Expected a 64-byte Ed25519 signature.');
  return sigBytes.toString('base64');
}

export function registerLearningCommands(program: Command) {
  program
    .command('insights')
    .description('Analyze historical local execution evidence')
    .command('report')
    .description('Report quality, harness, usage coverage and optional post-hoc budgets')
    .option('--workflow <name>', 'Filter to a workflow')
    .option('--token-budget <count>', 'Compare reported total tokens against this advisory budget')
    .option(
      '--cost-budget-micros-usd <count>',
      'Compare reported micro-USD against this advisory budget'
    )
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project, workflow, tokenBudget, costBudgetMicrosUsd }) =>
      output(
        await (
          await connectLearning(project)
        ).report(workflow, {
          tokens: tokenBudget === undefined ? undefined : Number(tokenBudget),
          costMicrosUsd:
            costBudgetMicrosUsd === undefined ? undefined : Number(costBudgetMicrosUsd),
        })
      )
    );
  const usage = program
    .command('usage')
    .description('Record explicitly supplied per-attempt usage reports locally');
  usage
    .command('record')
    .description('Save one immutable usage report for a closed attempt')
    .requiredOption('--input <file>', 'Structured JSON file or - for stdin')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project, input }) =>
      output(await (await connectLearning(project)).recordUsage(await readJsonInput(input, 16000)))
    );
  usage
    .command('list')
    .description('List local reported usage, without contacting providers')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectLearning(project)).listUsage()));
  const learning = program
    .command('learning')
    .description('Review deterministic improvement proposals without changing policies');

  const reviewer = learning
    .command('reviewer')
    .description(
      'Manage human reviewer Ed25519 keys authorized by the shared project trust authority'
    );
  reviewer
    .command('challenge')
    .description('Generate the project trust authority enrollment challenge (no trailing newline)')
    .requiredOption('--reviewer <label>', 'Independent human reviewer label (no agent IDs)')
    .requiredOption('--public-key <file>', 'External reviewer Ed25519 public PEM file')
    .option('--json', 'Emit structured enrollment challenge metadata as JSON')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ reviewer, publicKey, json, project }) => {
      const result = await (
        await connectLearning(project)
      ).reviewerEnrollmentChallenge({ reviewer, publicKey: await reviewerPublicKey(publicKey) });
      if (json) output(result);
      else process.stdout.write(result.challenge);
    });
  reviewer
    .command('add')
    .description(
      'Register an immutable human reviewer key signed by the shared project trust authority'
    )
    .requiredOption('--reviewer <label>', 'Independent human reviewer label (no agent IDs)')
    .requiredOption('--public-key <file>', 'External reviewer Ed25519 public PEM file')
    .requiredOption(
      '--authority-signature <file>',
      'Detached 64-byte Ed25519 signature from the project trust authority'
    )
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ reviewer, publicKey, authoritySignature, project }) =>
      output(
        await (
          await connectLearning(project)
        ).registerReviewer({
          reviewer,
          publicKey: await reviewerPublicKey(publicKey),
          authoritySignature: await readEd25519Signature(authoritySignature),
        })
      )
    );
  reviewer
    .command('list')
    .description('List registered human reviewers and Ed25519 key fingerprints')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectLearning(project)).listReviewers()));

  learning
    .command('proposals')
    .description('Generate proposals from recurring evidence')
    .option('--workflow <name>', 'Filter workflow')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project, workflow }) =>
      output(await (await connectLearning(project)).proposals(workflow))
    );
  learning
    .command('review-challenge <id>')
    .description('Validate proposal and print the Ed25519 signing challenge (no trailing newline)')
    .requiredOption('--decision <decision>', 'accept or dismiss')
    .requiredOption('--reviewer <label>', 'Registered independent human reviewer label')
    .requiredOption('--note <text>', 'Exact review rationale bound into the signature')
    .option('--recorded-at <iso>', 'Exact ISO UTC timestamp bound into the signature')
    .option('--workflow <name>', 'Same optional workflow filter')
    .option('--json', 'Emit structured challenge metadata as JSON')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project, workflow, decision, reviewer, note, recordedAt, json }) => {
      const result = await (
        await connectLearning(project)
      ).reviewChallenge({ proposalId: id, decision, reviewer, note, recordedAt, workflow });
      if (json) output(result);
      else process.stdout.write(result.challenge);
    });
  learning
    .command('review <id>')
    .description('Record an Ed25519-authenticated human review decision; does not modify policy')
    .requiredOption('--decision <decision>', 'accept or dismiss')
    .requiredOption('--reviewer <label>', 'Registered independent human reviewer label')
    .requiredOption('--note <text>', 'Exact review rationale signed in review-challenge')
    .requiredOption('--recorded-at <iso>', 'Exact ISO UTC timestamp signed in review-challenge')
    .requiredOption(
      '--signature <file>',
      'Detached 64-byte Ed25519 signature over review-challenge'
    )
    .option('--workflow <name>', 'Same optional workflow filter')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project, workflow, decision, reviewer, note, recordedAt, signature }) =>
      output(
        await (
          await connectLearning(project)
        ).review({
          proposalId: id,
          decision,
          reviewer,
          note,
          recordedAt,
          signature: await readEd25519Signature(signature),
          workflow,
        })
      )
    );
  learning
    .command('reviews')
    .description('Inspect verified historical review records')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectLearning(project)).reviewHistory()));
}
