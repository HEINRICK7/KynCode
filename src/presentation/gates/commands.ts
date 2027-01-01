import type { Command } from 'commander';
import type { GateTier } from '../../domain/gates/model.js';
import { connectTieredGates } from '../../infrastructure/gates/runner.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

function parseTier(raw: string): GateTier {
  if (raw === '1' || raw === '2' || raw === '3' || raw === 'all') return raw;
  throw new Error(`Invalid tier "${raw}". Expected: 1, 2, 3, or all.`);
}

export function registerGatesCommands(program: Command): void {
  const gates = program
    .command('gates')
    .description(
      'Tiered quality gates (Tier 1 fast, Tier 2 domain/coverage, Tier 3 contracts/E2E)'
    );

  gates
    .command('plan')
    .description('List configured gates by tier without executing')
    .option('--tier <tier>', '1, 2, 3, or all', 'all')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ tier, project }) => {
      const { service } = await connectTieredGates(project);
      output(service.plan(parseTier(tier)));
    });

  gates
    .command('run')
    .description('Execute tiered quality gates and record sanitized receipts (exit 1 on failure)')
    .option('--tier <tier>', '1, 2, 3, or all', 'all')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ tier, project }) => {
      const { service } = await connectTieredGates(project);
      const receipt = await service.run(parseTier(tier));
      output(receipt);
      if (!receipt.passed) process.exitCode = 1;
    });
}
