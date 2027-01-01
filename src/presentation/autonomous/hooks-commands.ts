import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import {
  inspectPrePushHook,
  installPrePushHook,
} from '../../infrastructure/autonomous/git-hooks.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerHooksCommands(program: Command): void {
  const hooks = program
    .command('hooks')
    .description('Optional managed Git pre-push hook running KynCode local gates');

  hooks
    .command('status')
    .description('Inspect whether the KynCode managed pre-push hook is installed')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => {
      const ws = await openMemoryWorkspace(project);
      output(await inspectPrePushHook(ws.root));
    });

  hooks
    .command('install')
    .description(
      'Install managed pre-push hook (refuses overwriting non-KynCode hooks without --force)'
    )
    .option('--pre-push', 'Install pre-push hook', true)
    .option('--force', 'Replace an existing non-KynCode hook', false)
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ force, project }) => {
      const ws = await openMemoryWorkspace(project);
      const cli = fileURLToPath(new URL('../../index.js', import.meta.url));
      output(await installPrePushHook(ws.root, cli, Boolean(force)));
    });
}
