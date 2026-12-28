import type { Command } from 'commander';
import { connectRegistry } from '../../infrastructure/registry/workspace.js';
function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}
export function registerRegistryCommands(program: Command) {
  const registry = program
    .command('registry')
    .description('Inspect and review shared skill/MCP metadata; never execute or install');
  registry
    .command('list')
    .description('Show manifest entries, provenance, review digests and state')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectRegistry(project)).list()));
  registry
    .command('show <id>')
    .description('Inspect one declared registry entry')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (id, { project }) => output(await (await connectRegistry(project)).show(id)));
  for (const decision of ['approve', 'revoke'] as const) {
    registry
      .command(decision + ' <id>')
      .description(
        decision === 'approve'
          ? 'Record metadata review for the exact current digest'
          : 'Revoke a historical metadata approval without deleting evidence'
      )
      .requiredOption('--digest <sha256>', 'Exact reviewed digest')
      .requiredOption('--note <text>', 'Short review rationale')
      .option('--project <path>', 'Project/worktree root', process.cwd())
      .action(async (id, { project, digest, note }) =>
        output(await (await connectRegistry(project))[decision](id, digest, note))
      );
  }
  registry
    .command('history')
    .description('Inspect local registry approval and revocation records')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectRegistry(project)).history()));
}
