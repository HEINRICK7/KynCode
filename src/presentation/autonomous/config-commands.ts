import type { Command } from 'commander';
import {
  ARCH_PRESETS,
  PIPELINE_STAGE_IDS,
  defaultUnifiedConfig,
  resolveStageRoute,
  type ArchPreset,
} from '../../domain/autonomous/config.js';
import { buildUnifiedConfigJsonSchema } from '../../domain/autonomous/config-schema.js';
import {
  CONFIG_TEMPLATES,
  buildTemplateConfig,
  detectProjectConfig,
  type ConfigTemplateId,
} from '../../domain/autonomous/detect.js';
import {
  loadUnifiedConfig,
  saveUnifiedConfig,
  writeSafeProjectFile,
} from '../../infrastructure/autonomous/config-loader.js';
import { inspectProjectManifests } from '../../infrastructure/autonomous/stack-detector.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerAutonomousCommands(program: Command): void {
  const cfg = program
    .command('config')
    .description('Manage unified KynCode autonomous harness configuration (.kyncode/config.json)');

  cfg
    .command('init')
    .description(
      'Create .kyncode/config.json with safe defaults, --detect, or a curated --template'
    )
    .option('--preset <preset>', ARCH_PRESETS.join('|'))
    .option('--template <name>', CONFIG_TEMPLATES.join('|'))
    .option('--detect', 'Auto-detect stack, scripts, monorepo workspaces and OpenAPI spec', false)
    .option(
      '--autonomous',
      'Enable unattended stage execution (still requires human merge review)',
      false
    )
    .option('--force', 'Overwrite existing .kyncode/config.json', false)
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ preset, template, detect, autonomous, force, project }) => {
      if (preset !== undefined && !(ARCH_PRESETS as readonly string[]).includes(preset)) {
        throw new Error(`Invalid preset "${preset}". Expected: ${ARCH_PRESETS.join(', ')}.`);
      }
      if (template !== undefined && !(CONFIG_TEMPLATES as readonly string[]).includes(template)) {
        throw new Error(
          `Invalid template "${template}". Expected: ${CONFIG_TEMPLATES.join(', ')}.`
        );
      }
      const ws = await openMemoryWorkspace(project);
      let config;
      let detectedStacks: string[] = [];
      let notes: string[] = [];
      if (template) {
        config = buildTemplateConfig(template as ConfigTemplateId, Boolean(autonomous));
        if (preset) config.architecture.preset = preset as ArchPreset;
      } else if (detect) {
        const facts = await inspectProjectManifests(ws.root);
        const res = detectProjectConfig(facts, {
          preset: preset as ArchPreset | undefined,
          autonomousMode: Boolean(autonomous),
        });
        config = res.config;
        detectedStacks = res.stacks;
        notes = res.notes;
      } else {
        config = defaultUnifiedConfig((preset ?? 'hexagonal') as ArchPreset, Boolean(autonomous));
      }
      const writtenPath = await saveUnifiedConfig(ws.root, config, Boolean(force));
      output({ written: true, path: writtenPath, detectedStacks, notes, config });
    });

  cfg
    .command('show')
    .description('Show effective unified configuration (or defaults if none saved)')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const ws = await openMemoryWorkspace(project);
      output(await loadUnifiedConfig(ws.root));
    });

  cfg
    .command('validate')
    .description(
      'Validate .kyncode/config.json (or kyn.config.json) schema and security invariants'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const ws = await openMemoryWorkspace(project);
      try {
        const loaded = await loadUnifiedConfig(ws.root);
        output({ valid: true, exists: loaded.exists, path: loaded.path });
      } catch (err) {
        output({
          valid: false,
          error: err instanceof Error ? err.message : String(err),
        });
        process.exitCode = 1;
      }
    });

  cfg
    .command('schema')
    .description(
      'Print (or write with --out) the JSON Schema Draft 2020-12 for .kyncode/config.json'
    )
    .option('--out <path>', 'Relative output path inside project')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ out, project }) => {
      const schema = buildUnifiedConfigJsonSchema();
      if (out) {
        const ws = await openMemoryWorkspace(project);
        const written = await writeSafeProjectFile(
          ws.root,
          out,
          JSON.stringify(schema, null, 2) + '\n',
          true
        );
        output({ written: true, path: written });
        return;
      }
      output(schema);
    });

  const router = program
    .command('router')
    .description('Multi-provider agent/model routing recommendations by pipeline stage');

  router
    .command('plan')
    .description('Recommend agent profile and model tier per stage (no external execution)')
    .option('--stage <stage>', PIPELINE_STAGE_IDS.join('|'))
    .option(
      '--data-driven',
      'Adjust stage routing using real local ROI metrics when sufficient',
      false
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ stage, dataDriven, project }) => {
      const ws = await openMemoryWorkspace(project);
      const { config, path } = await loadUnifiedConfig(ws.root);
      let source: 'heuristic_default' | 'roi_metrics' = 'heuristic_default';
      let recommendationNote: string | null = null;
      let stages = PIPELINE_STAGE_IDS.map((id) => ({
        stage: id,
        ...resolveStageRoute(config, id),
      }));

      if (dataDriven) {
        const { connectMetrics } = await import('../../infrastructure/metrics/workspace.js');
        const roi = await (await connectMetrics(ws.root)).report();
        if (roi.routerRecommendation.source === 'roi_metrics') {
          source = 'roi_metrics';
          recommendationNote = roi.routerRecommendation.rationale;
          const best = roi.routerRecommendation.preferredAgent;
          if (best) {
            stages = stages.map((entry) => ({
              ...entry,
              preferredAgent: entry.stage === 'domain_core' ? best : entry.preferredAgent,
              rationale:
                entry.stage === 'domain_core'
                  ? `${entry.rationale} (ROI data: ${best})`
                  : entry.rationale,
            }));
          }
        } else {
          recommendationNote = roi.routerRecommendation.rationale;
        }
      }

      if (stage !== undefined) {
        if (!(PIPELINE_STAGE_IDS as readonly string[]).includes(stage)) {
          throw new Error(`Invalid stage "${stage}". Expected: ${PIPELINE_STAGE_IDS.join(', ')}.`);
        }
        const match = stages.find((s) => s.stage === stage)!;
        output({
          configPath: path,
          source,
          ...(recommendationNote ? { note: recommendationNote } : {}),
          stage,
          route: {
            preferredAgent: match.preferredAgent,
            modelTier: match.modelTier,
            rationale: match.rationale,
          },
        });
        return;
      }
      output({
        configPath: path,
        source,
        ...(recommendationNote ? { note: recommendationNote } : {}),
        stages,
      });
    });
}
