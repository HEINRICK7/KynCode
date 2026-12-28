import type { Command } from 'commander';
import { connectLearning } from '../../infrastructure/learning/workspace.js';
import { readJsonInput } from '../shared/json-input.js';
function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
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
  learning
    .command('proposals')
    .description('Generate proposals from recurring evidence')
    .option('--workflow <name>', 'Filter workflow')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project, workflow }) =>
      output(await (await connectLearning(project)).proposals(workflow))
    );
  learning
    .command('review <id>')
    .description('Record a declared human review decision; does not modify policy')
    .requiredOption('--decision <decision>', 'accept or dismiss')
    .requiredOption('--note <text>', 'Short review rationale')
    .option('--workflow <name>', 'Same optional workflow filter')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project, workflow, decision, note }) =>
      output(await (await connectLearning(project)).review(id, decision, note, workflow))
    );
  learning
    .command('reviews')
    .description('Inspect historical review records')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectLearning(project)).reviewHistory()));
}
