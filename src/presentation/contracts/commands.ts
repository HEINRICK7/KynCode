import type { Command } from 'commander';
import { connectContracts } from '../../infrastructure/contracts/workspace.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerContractsCommands(program: Command): void {
  const contracts = program
    .command('contracts')
    .description('OpenAPI/schema contract sync lock and AI manual-edit protection');

  contracts
    .command('check')
    .description(
      'Verify triggers and protected generated client paths against lockfile (exit 1 on drift)'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const ws = await openMemoryWorkspace(project);
      const { service } = await connectContracts(ws.root);
      const status = await service.check();
      output(status);
      if (!status.ok) process.exitCode = 1;
    });

  contracts
    .command('sync')
    .description('Run allowlisted spec/client generators and update .kyncode/contracts.lock.json')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const ws = await openMemoryWorkspace(project);
      const { service } = await connectContracts(ws.root);
      const result = await service.sync();
      output(result);
      if (!result.synced) process.exitCode = 1;
    });
}
