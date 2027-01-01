import type { Command } from 'commander';
import { renderRoiMarkdown } from '../../domain/metrics/roi.js';
import { writeSafeProjectFile } from '../../infrastructure/autonomous/config-loader.js';
import { connectMetrics } from '../../infrastructure/metrics/workspace.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';

export function registerMetricsCommands(program: Command): void {
  const metrics = program
    .command('metrics')
    .description('Aggregate local ROI metrics across gates, pipelines, memory and agents');

  metrics
    .command('report')
    .description('Print (or save with --out) local ROI metrics as JSON or Markdown')
    .option('--markdown', 'Render human-readable Markdown instead of JSON', false)
    .option('--out <path>', 'Relative output path inside project')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ markdown, out, project }) => {
      const ws = await openMemoryWorkspace(project);
      const report = await (await connectMetrics(ws.root)).report();
      const body = markdown ? renderRoiMarkdown(report) : JSON.stringify(report, null, 2) + '\n';
      if (out) {
        const written = await writeSafeProjectFile(ws.root, out, body, true);
        console.log(JSON.stringify({ written: true, path: written }, null, 2));
        return;
      }
      process.stdout.write(body);
    });
}
