import type { Command } from 'commander';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';
import { connectRunner } from '../../infrastructure/runner/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerRunnerCommands(program: Command): void {
  const runner = program
    .command('runner')
    .description('Monorepo affected workspace detection and local CI verify runner');

  runner
    .command('affected')
    .description('List directly and transitively affected workspaces in topological order')
    .option('--base <ref>', 'Git base commit/branch to compare against HEAD')
    .option('--all', 'Include all workspaces', false)
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ base, all, project }) => {
      const ws = await openMemoryWorkspace(project);
      output(await (await connectRunner(ws.root)).affected(base, Boolean(all)));
    });

  runner
    .command('verify')
    .description(
      'Execute configured verify commands for affected workspaces only (exit 1 on failure)'
    )
    .option('--base <ref>', 'Git base commit/branch to compare against HEAD')
    .option('--all', 'Verify all workspaces', false)
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ base, all, project }) => {
      const ws = await openMemoryWorkspace(project);
      const result = await (await connectRunner(ws.root)).verify(base, Boolean(all));
      output(result);
      if (!result.passed) process.exitCode = 1;
    });
}
