import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { McpServerService } from '../../application/mcp/server.js';
import {
  ARCH_PRESETS,
  PIPELINE_STAGE_IDS,
  resolveStageRoute,
  validateSafeRelativePath,
  type ArchPreset,
  type PipelineStageId,
} from '../../domain/autonomous/config.js';
import type { GateTier } from '../../domain/gates/model.js';
import type { JsonRpcRequest } from '../../domain/mcp/protocol.js';
import { JOURNAL_CATEGORIES, type JournalCategory } from '../../domain/memory/journal.js';
import { connectArchGuard } from '../arch-guard/analyzer.js';
import { loadUnifiedConfig } from '../autonomous/config-loader.js';
import { checkProjectDomainDocs } from '../context/domain-docs-reader.js';
import { connectContracts } from '../contracts/workspace.js';
import { connectExplorer } from '../explorer/workspace.js';
import { connectTieredGates } from '../gates/runner.js';
import { connectMemoryJournal } from '../memory/journal-store.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { connectMetrics } from '../metrics/workspace.js';
import { connectPipeline } from '../pipeline/workspace.js';
import { connectRunner } from '../runner/workspace.js';

const MAX_LINE_BYTES = 1024 * 1024;

function readPackageVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(join(here, '..', '..', '..', 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export async function createMcpServer(projectRoot: string, readOnly: boolean) {
  const ws = await openMemoryWorkspace(projectRoot);
  const version = readPackageVersion();

  return new McpServerService(version, readOnly, async (name, args) => {
    switch (name) {
      case 'kyn_status': {
        const { exists, path, config } = await loadUnifiedConfig(ws.root);
        return {
          version,
          project: ws.root,
          readOnly,
          configExists: exists,
          configPath: path,
          preset: config.architecture.preset,
          autonomousMode: config.execution.autonomousMode,
          requireHumanMergeReview: config.execution.requireHumanMergeReview,
        };
      }
      case 'kyn_arch_guard': {
        const { config, service } = await connectArchGuard(ws.root);
        let preset: ArchPreset = config.architecture.preset;
        if (args.preset !== undefined) {
          const p = String(args.preset);
          if (!(ARCH_PRESETS as readonly string[]).includes(p)) {
            throw new Error(`Invalid preset "${p}". Expected: ${ARCH_PRESETS.join(', ')}.`);
          }
          preset = p as ArchPreset;
        }
        let sourceRoot = config.architecture.sourceRoot;
        if (args.sourceRoot !== undefined) {
          const sr = String(args.sourceRoot);
          sourceRoot = sr === '.' ? '.' : validateSafeRelativePath(sr, 'sourceRoot');
        }
        return service.check({
          preset,
          sourceRoot,
          rules: config.architecture.rules,
          forbidCycles:
            args.checkCycles === undefined
              ? config.architecture.forbidCycles
              : Boolean(args.checkCycles),
          frontendGeneratedPaths: config.architecture.frontendGeneratedPaths,
          frontendModelPaths: config.architecture.frontendModelPaths,
        });
      }
      case 'kyn_arch_scan':
        return (await connectExplorer(ws.root)).scan();
      case 'kyn_arch_verify':
        return (await connectExplorer(ws.root)).verifyGraph();
      case 'kyn_domain_check': {
        const touched = Array.isArray(args.touched)
          ? args.touched.map((x) => String(x).trim()).filter(Boolean)
          : [];
        return checkProjectDomainDocs(ws.root, touched);
      }
      case 'kyn_memory_recall': {
        const journal = await connectMemoryJournal(ws.root);
        let category: JournalCategory | undefined;
        if (args.category !== undefined) {
          const c = String(args.category);
          if (!(JOURNAL_CATEGORIES as readonly string[]).includes(c)) {
            throw new Error(`Invalid category "${c}". Expected: ${JOURNAL_CATEGORIES.join(', ')}.`);
          }
          category = c as JournalCategory;
        }
        let limit: number | undefined;
        if (args.limit !== undefined) {
          const n = Number(args.limit);
          if (!Number.isSafeInteger(n) || n < 1 || n > 50) {
            throw new Error('Invalid limit: expected integer 1..50.');
          }
          limit = n;
        }
        let maxChars: number | undefined;
        if (args.maxChars !== undefined) {
          const n = Number(args.maxChars);
          if (!Number.isSafeInteger(n) || n < 200 || n > 100000) {
            throw new Error('Invalid maxChars: expected integer 200..100000.');
          }
          maxChars = n;
        }
        return journal.recall(String(args.query ?? ''), {
          category,
          limit,
          maxChars,
        });
      }
      case 'kyn_memory_remember': {
        const journal = await connectMemoryJournal(ws.root);
        return journal.save({
          category: args.category,
          title: args.title,
          summary: args.summary,
          rationale: args.rationale ?? null,
          boundedContext: args.boundedContext ?? null,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
        });
      }
      case 'kyn_contracts_check':
        return (await connectContracts(ws.root)).service.check();
      case 'kyn_contracts_diff': {
        const basePath =
          args.basePath !== undefined
            ? validateSafeRelativePath(args.basePath, 'basePath')
            : undefined;
        const currentPath =
          args.currentPath !== undefined
            ? validateSafeRelativePath(args.currentPath, 'currentPath')
            : undefined;
        return (await connectContracts(ws.root)).service.diff({
          basePath,
          currentPath,
        });
      }
      case 'kyn_gates_plan':
      case 'kyn_gates_run': {
        const rawTier = args.tier === undefined ? 'all' : String(args.tier);
        if (!['1', '2', '3', 'all'].includes(rawTier)) {
          throw new Error(`Invalid tier "${rawTier}". Expected: 1, 2, 3, or all.`);
        }
        const { service } = await connectTieredGates(ws.root);
        return name === 'kyn_gates_plan'
          ? service.plan(rawTier as GateTier)
          : service.run(rawTier as GateTier);
      }
      case 'kyn_runner_affected':
        return (await connectRunner(ws.root)).affected(
          typeof args.base === 'string' ? args.base : undefined,
          Boolean(args.all)
        );
      case 'kyn_pipeline_status': {
        const { service } = await connectPipeline(ws.root);
        return typeof args.id === 'string' ? service.status(args.id) : service.list();
      }
      case 'kyn_router_plan': {
        const { config, path } = await loadUnifiedConfig(ws.root);
        let stages = PIPELINE_STAGE_IDS.map((id) => ({
          stage: id,
          ...resolveStageRoute(config, id),
        }));
        let source: 'heuristic_default' | 'roi_metrics' = 'heuristic_default';
        if (args.dataDriven) {
          const roi = await (await connectMetrics(ws.root)).report();
          if (
            roi.routerRecommendation.source === 'roi_metrics' &&
            roi.routerRecommendation.preferredAgent
          ) {
            source = 'roi_metrics';
            const best = roi.routerRecommendation.preferredAgent;
            stages = stages.map((s) =>
              s.stage === 'domain_core' ? { ...s, preferredAgent: best } : s
            );
          }
        }
        if (typeof args.stage === 'string') {
          const found = stages.find((s) => s.stage === (args.stage as PipelineStageId));
          if (!found) throw new Error(`Invalid stage: ${args.stage}`);
          return { configPath: path, source, stage: found.stage, route: found };
        }
        return { configPath: path, source, stages };
      }
      case 'kyn_metrics_report':
        return (await connectMetrics(ws.root)).report();
      default:
        throw new Error(`Unsupported MCP tool: ${name}`);
    }
  });
}

export async function runMcpStdioServer(projectRoot: string, readOnly: boolean): Promise<void> {
  const server = await createMcpServer(projectRoot, readOnly);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const writeFrame = (frame: unknown) => {
    process.stdout.write(JSON.stringify(frame) + '\n');
  };
  for await (const line of rl) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
      writeFrame({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Message exceeds 1MB limit.' },
      });
      continue;
    }
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(line) as JsonRpcRequest;
    } catch {
      writeFrame({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON.' },
      });
      continue;
    }
    const response = await server.handle(parsed);
    if (response) writeFrame(response);
  }
}
