import type { Command } from 'commander';
import { allPassed } from '../../domain/quality/model.js';
import { connectQuality } from '../../infrastructure/quality/workspace.js';
import { readJsonInput } from '../shared/json-input.js';

function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

export function registerQualityCommands(program: Command) {
  const spec = program
    .command('spec')
    .description('Create and inspect snapshot-bound acceptance specifications');
  spec
    .command('create')
    .description('Create an immutable specification from structured JSON')
    .requiredOption('--input <file>', 'Specification JSON file, or - for stdin')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ input, project }) =>
      output(await (await connectQuality(project)).create(await readJsonInput(input)))
    );
  spec
    .command('list')
    .description('List specifications shared by this local clone')
    .option('--workflow <name>', 'Filter by workflow')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ workflow, project }) =>
      output(await (await connectQuality(project)).list(workflow))
    );
  spec
    .command('show <id>')
    .description('Inspect an immutable specification')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { project }) => output(await (await connectQuality(project)).show(id)));
  spec
    .command('status <id>')
    .description('Check current worktree approval state and gate evidence')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { project }) => output(await (await connectQuality(project)).status(id)));
  spec
    .command('finish <id>')
    .description('Complete only with the latest passing receipt valid for the current worktree')
    .requiredOption('--run <id>', 'Explicit quality run receipt ID')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { run, project }) =>
      output(await (await connectQuality(project)).finish(id, run))
    );

  const quality = program
    .command('quality')
    .description('Review configured gates and collect real local execution evidence');
  quality
    .command('plan <spec>')
    .description(
      'Read the explicit project gate configuration and show its approval digest (no execution)'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { project }) => output(await (await connectQuality(project)).plan(id)));
  quality
    .command('run <spec>')
    .description('Execute explicitly reviewed gates; persist failures and exit 1 if not all pass')
    .requiredOption(
      '--approve <digest>',
      'Approval digest from quality plan; review the commands before authorizing'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { approve, project }) => {
      const receipt = await (await connectQuality(project)).run(id, approve);
      output({ ...receipt, passed: allPassed(receipt) });
      if (!allPassed(receipt)) process.exitCode = 1;
    });
  quality
    .command('history <spec>')
    .description('Read immutable quality receipts across this local clone')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { project }) => output(await (await connectQuality(project)).history(id)));
}
