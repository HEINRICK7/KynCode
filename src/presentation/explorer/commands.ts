import type { Command } from 'commander';
import { ARCH_PRESETS, type ArchPreset } from '../../domain/autonomous/config.js';
import { connectArchGuard } from '../../infrastructure/arch-guard/analyzer.js';
import { connectExplorer } from '../../infrastructure/explorer/workspace.js';
import { readJsonInput } from '../shared/json-input.js';

function output(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

export function registerExplorerCommands(program: Command): void {
  const arch = program
    .command('arch')
    .description(
      'Project Explorer: semantic architecture scan, validation, proposals and persistent layout (read-only by default)'
    );

  arch
    .command('scan')
    .description('Discover modules, stacks, manifests and AST relations without writing files')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectExplorer(project)).scan()));

  arch
    .command('apply')
    .description('Validate and save a reviewed .kyncode/arch.graph.json preserving pinned layout')
    .requiredOption(
      '--input <file>',
      'Architecture graph JSON file (or scan JSON with --from-scan), or - for stdin'
    )
    .option('--from-scan', 'Extract suggestedGraph from a full kyn arch scan output after review')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ input, fromScan, project }) =>
      output(
        await (
          await connectExplorer(project)
        ).applyGraph(await readJsonInput(input, 2_000_000), {
          fromScan: Boolean(fromScan),
        })
      )
    );

  arch
    .command('verify')
    .description('Detect missing files, missing symbols, stale digests and knowledge drift')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => {
      const report = await (await connectExplorer(project)).verifyGraph();
      output(report);
      if (!report.ok) process.exitCode = 1;
    });

  arch
    .command('guard')
    .description(
      'Actively enforce declarative boundary rules, presets and cycle prohibition (exit 1 on violation)'
    )
    .option('--preset <preset>', ARCH_PRESETS.join('|'))
    .option('--source-root <dir>', 'Source root relative directory')
    .option('--no-cycles-check', 'Disable circular dependency detection')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ preset, sourceRoot, cyclesCheck, project }) => {
      const { config, service } = await connectArchGuard(project);
      const selectedPreset = (preset ?? config.architecture.preset) as ArchPreset;
      if (!(ARCH_PRESETS as readonly string[]).includes(selectedPreset)) {
        throw new Error(`Invalid preset "${selectedPreset}".`);
      }
      const report = await service.check({
        preset: selectedPreset,
        sourceRoot: sourceRoot ?? config.architecture.sourceRoot,
        rules: config.architecture.rules,
        forbidCycles: Boolean(cyclesCheck) && config.architecture.forbidCycles,
        frontendGeneratedPaths: config.architecture.frontendGeneratedPaths,
        frontendModelPaths: config.architecture.frontendModelPaths,
      });
      output(report);
      if (!report.ok) process.exitCode = 1;
    });

  arch
    .command('propose')
    .description(
      'Save a planned architecture proposal in .kyncode/arch.proposals/ without altering arch.graph.json'
    )
    .requiredOption('--input <file>', 'Proposal JSON file or - for stdin')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ input, project }) =>
      output(
        await (await connectExplorer(project)).applyProposal(await readJsonInput(input, 2_000_000))
      )
    );

  arch
    .command('proposals')
    .description('List planned architecture proposals')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectExplorer(project)).listProposals()));

  arch
    .command('layout')
    .description('Merge and persist manual node coordinates and pinned flags in arch.layout.json')
    .requiredOption('--input <file>', 'Layout JSON file or - for stdin')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ input, project }) =>
      output(
        await (await connectExplorer(project)).saveLayout(await readJsonInput(input, 2_000_000))
      )
    );

  const workflow = program
    .command('workflow')
    .description('Document, explain and verify functional and technical project workflows');

  workflow
    .command('list')
    .description('List documented workflows in .kyncode/arch.workflows.json')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => output(await (await connectExplorer(project)).listWorkflows()));

  workflow
    .command('show <id>')
    .description('Inspect one workflow with business or technical explanation and verification')
    .option('--mode <mode>', 'all, business or technical', 'all')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { mode, project }) => {
      if (mode !== 'all' && mode !== 'business' && mode !== 'technical') {
        throw new Error('Invalid --mode: expected all, business or technical.');
      }
      output(await (await connectExplorer(project)).showWorkflow(id, mode));
    });

  workflow
    .command('apply')
    .description('Validate and save a workflow definition preserving pinned step positions')
    .requiredOption('--input <file>', 'Workflow JSON file or - for stdin')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ input, project }) =>
      output(
        await (await connectExplorer(project)).applyWorkflow(await readJsonInput(input, 2_000_000))
      )
    );

  workflow
    .command('verify [id]')
    .description('Verify workflow files, AST symbols, node references and reachability')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project }) => {
      const report = await (await connectExplorer(project)).verifyWorkflows(id);
      output(report);
      if (!report.ok) process.exitCode = 1;
    });
}
