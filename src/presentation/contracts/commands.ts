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

  contracts
    .command('diff')
    .description(
      'Run semantic OpenAPI 3.x breaking-change diff against baseline snapshot or --base file/ref'
    )
    .option('--base <file-or-ref>', 'Baseline OpenAPI file path or Git ref')
    .option('--current <file>', 'Current OpenAPI spec path (defaults to contracts.openApiSpecPath)')
    .option('--allow-breaking', 'Do not exit 1 when breaking changes are detected', false)
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ base, current, allowBreaking, project }) => {
      const ws = await openMemoryWorkspace(project);
      const { service } = await connectContracts(ws.root);
      const isFile = base !== undefined && (/\.(?:json|ya?ml)$/i.test(base) || base.includes('/'));
      const result = await service.diff({
        basePath: isFile ? base : undefined,
        baseRef: !isFile ? base : undefined,
        currentPath: current,
      });
      output(result);
      if (!result.ok && !allowBreaking) process.exitCode = 1;
    });
}
