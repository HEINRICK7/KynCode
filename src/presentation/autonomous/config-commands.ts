import type { Command } from 'commander';
import {
  ARCH_PRESETS,
  PIPELINE_STAGE_IDS,
  defaultUnifiedConfig,
  resolveStageRoute,
  type ArchPreset,
  type PipelineStageId,
} from '../../domain/autonomous/config.js';
import {
  loadUnifiedConfig,
  saveUnifiedConfig,
} from '../../infrastructure/autonomous/config-loader.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerAutonomousCommands(program: Command): void {
  const cfg = program
    .command('config')
    .description('Manage unified KynCode autonomous harness configuration (.kyncode/config.json)');

  cfg
    .command('init')
    .description('Create .kyncode/config.json with safe defaults and optional architecture preset')
    .option('--preset <preset>', ARCH_PRESETS.join('|'), 'hexagonal')
    .option(
      '--autonomous',
      'Enable unattended stage execution (still requires human merge review)',
      false
    )
    .option('--force', 'Overwrite existing .kyncode/config.json', false)
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ preset, autonomous, force, project }) => {
      if (!(ARCH_PRESETS as readonly string[]).includes(preset)) {
        throw new Error(`Invalid preset "${preset}". Expected: ${ARCH_PRESETS.join(', ')}.`);
      }
      const ws = await openMemoryWorkspace(project);
      const config = defaultUnifiedConfig(preset as ArchPreset, Boolean(autonomous));
      const writtenPath = await saveUnifiedConfig(ws.root, config, Boolean(force));
      output({ written: true, path: writtenPath, config });
    });

  cfg
    .command('show')
    .description('Show effective unified configuration (or defaults if none saved)')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const ws = await openMemoryWorkspace(project);
      output(await loadUnifiedConfig(ws.root));
    });

  const router = program
    .command('router')
    .description('Multi-provider agent/model routing recommendations by pipeline stage');

  router
    .command('plan')
    .description('Recommend agent profile and model tier per stage (no external execution)')
    .option('--stage <stage>', PIPELINE_STAGE_IDS.join('|'))
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ stage, project }) => {
      const ws = await openMemoryWorkspace(project);
      const { config, path } = await loadUnifiedConfig(ws.root);
      if (stage !== undefined) {
        if (!(PIPELINE_STAGE_IDS as readonly string[]).includes(stage)) {
          throw new Error(`Invalid stage "${stage}". Expected: ${PIPELINE_STAGE_IDS.join(', ')}.`);
        }
        output({
          configPath: path,
          stage,
          route: resolveStageRoute(config, stage as PipelineStageId),
        });
        return;
      }
      output({
        configPath: path,
        stages: PIPELINE_STAGE_IDS.map((id) => ({
          stage: id,
          ...resolveStageRoute(config, id),
        })),
      });
    });
}
