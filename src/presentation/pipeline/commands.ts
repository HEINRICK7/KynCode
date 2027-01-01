import type { Command } from 'commander';
import { connectPipeline } from '../../infrastructure/pipeline/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerPipelineCommands(program: Command): void {
  const pipeline = program
    .command('pipeline')
    .description(
      'Autonomous staged execution pipeline with reversible Git checkpoints and accountability reports'
    );

  pipeline
    .command('start')
    .description(
      'Start a staged pipeline (spec_domain_docs -> domain_core -> adapters_contracts -> client_frontend_e2e)'
    )
    .requiredOption('--name <name>', 'Short pipeline label')
    .requiredOption('--objective <text>', 'Goal of the pipeline')
    .option('--autonomous', 'Enable unattended mode for this pipeline', false)
    .option('--tasks <csv>', 'Comma-separated task labels')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ name, objective, autonomous, tasks, project }) => {
      const { service } = await connectPipeline(project);
      output(
        await service.start({
          name,
          objective,
          autonomous: Boolean(autonomous) || undefined,
          tasks: tasks
            ? String(tasks)
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        })
      );
    });

  pipeline
    .command('list')
    .description('List recorded pipelines in this local clone')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => {
      const { service } = await connectPipeline(project);
      output(await service.list());
    });

  pipeline
    .command('status <id>')
    .description('Inspect pipeline stage, checkpoints, retries and rollbacks')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { project }) => {
      const { service } = await connectPipeline(project);
      output(await service.status(id));
    });

  pipeline
    .command('advance <id>')
    .description(
      'Run the current stage gates; checkpoint and advance on pass, or retry/auto-rollback on persistent failure'
    )
    .option('--note <text>', 'Checkpoint summary note')
    .option('--task <label>', 'Task label to isolate if rollback triggers')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { note, task, project }) => {
      const { service } = await connectPipeline(project);
      const res = await service.advance(id, { note, isolatedTask: task });
      output(res);
      if (res.outcome === 'retry_required' || res.outcome === 'rolled_back') {
        process.exitCode = 1;
      }
    });

  pipeline
    .command('rollback <id>')
    .description('Restore working tree to a verified reversible checkpoint ref')
    .option('--stage <stage>', 'Target stage checkpoint (default: latest)')
    .option('--reason <text>', 'Rollback reason', 'Manual rollback requested')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { stage, reason, project }) => {
      const { service } = await connectPipeline(project);
      output(await service.rollback(id, { stage, reason }));
    });

  pipeline
    .command('report <id>')
    .description(
      'Generate asynchronous Markdown accountability report (.kyncode/reports/summary.md)'
    )
    .option('--out <path>', 'Relative output Markdown path', '.kyncode/reports/summary.md')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async (id, { out, project }) => {
      const { service } = await connectPipeline(project);
      const writtenPath = await service.report(id, out);
      output({ written: true, path: writtenPath });
    });
}
