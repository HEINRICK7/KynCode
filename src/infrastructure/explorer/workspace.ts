import { basename } from 'node:path';
import {
  ExplorerService,
  type ExplorerAutonomousPort,
} from '../../application/explorer/service.js';
import { KnowledgeService } from '../../application/knowledge/service.js';
import { connectArchGuard } from '../arch-guard/analyzer.js';
import { loadUnifiedConfig } from '../autonomous/config-loader.js';
import { connectControl } from '../control/workspace.js';
import { connectHarness } from '../harness/workspace.js';
import { connectIntelligence } from '../intelligence/workspace.js';
import { connectKnowledge } from '../knowledge/workspace.js';
import { connectMemoryJournal } from '../memory/journal-store.js';
import { connectMetrics } from '../metrics/workspace.js';
import { connectPipeline } from '../pipeline/workspace.js';
import { connectQuality } from '../quality/workspace.js';
import { connectRuntime } from '../runtime/workspace.js';
import { ElkLayoutEngine } from './elk-layout.js';
import { LocalGitImpact } from './git-impact.js';
import { LocalProjectScanner } from './scanner.js';
import { LocalExplorerStore } from './store.js';

function inferBoundedContext(file: string): string {
  const m = /(?:contexts|modules)\/([^/]+)\//.exec(file);
  if (m) return m[1];
  const pkg = /^packages\/([^/]+)\//.exec(file);
  if (pkg) return pkg[1];
  const layer = /^src\/([^/]+)\//.exec(file);
  if (layer) return layer[1];
  return 'root';
}

function createAutonomousPort(root: string): ExplorerAutonomousPort {
  return {
    async snapshot() {
      const [{ exists, config }, archCtx, journal, pipelineCtx, metricsSvc] = await Promise.all([
        loadUnifiedConfig(root),
        connectArchGuard(root),
        connectMemoryJournal(root),
        connectPipeline(root),
        connectMetrics(root),
      ]);
      const [arch, mem, pipelines, roi] = await Promise.all([
        archCtx.service.check({
          preset: config.architecture.preset,
          sourceRoot: config.architecture.sourceRoot,
          rules: config.architecture.rules,
          forbidCycles: config.architecture.forbidCycles,
          frontendGeneratedPaths: config.architecture.frontendGeneratedPaths,
          frontendModelPaths: config.architecture.frontendModelPaths,
        }),
        journal.summary(),
        pipelineCtx.service.list(),
        metricsSvc.report().catch(() => null),
      ]);
      const gitDiff = await new LocalGitImpact(root).inspect().catch(() => ({
        dirtyFiles: [] as string[],
        addedFiles: [] as string[],
        modifiedFiles: [] as string[],
        deletedFiles: [] as string[],
      }));
      const changed = [
        ...new Set([
          ...gitDiff.dirtyFiles,
          ...gitDiff.addedFiles,
          ...gitDiff.modifiedFiles,
          ...gitDiff.deletedFiles,
        ]),
      ].sort();
      const grouped = new Map<string, { files: string[]; violationCount: number }>();
      for (const f of changed) {
        const ctx = inferBoundedContext(f);
        const cur = grouped.get(ctx) ?? { files: [], violationCount: 0 };
        cur.files.push(f);
        grouped.set(ctx, cur);
      }
      for (const v of arch.violations) {
        const ctx = inferBoundedContext(v.fromFile);
        const cur = grouped.get(ctx) ?? { files: [], violationCount: 0 };
        cur.violationCount++;
        grouped.set(ctx, cur);
      }
      const trend = roi?.gates.domainCoverageTrendPct ?? [];
      const latestDomainCoveragePct = trend.length ? trend.at(-1)! : null;
      const domainCoverageDeltaPct =
        trend.length >= 2 ? Number((trend.at(-1)! - trend.at(-2)!).toFixed(2)) : null;
      return {
        configPresent: exists,
        preset: config.architecture.preset,
        archGuard: {
          ok: arch.ok,
          violationCount: arch.violations.length,
          cycleCount: arch.cycles.length,
          violations: arch.violations.slice(0, 20).map((v) => ({
            rule: v.rule,
            kind: v.kind,
            fromFile: v.fromFile,
            toTarget: v.toTarget,
            message: v.message,
          })),
        },
        pipelines: pipelines.slice(0, 10).map((p) => ({
          id: p.pipelineId,
          name: p.name,
          status: p.status,
          currentStage: p.currentStage,
          checkpoints: p.checkpoints.length,
          isolatedCount: p.isolatedTasks.length,
          readyForHumanMergeReview: p.readyForHumanMergeReview,
        })),
        memorySummary: {
          decisions: mem.decisions,
          conventions: mem.conventions,
          gateFailures: mem.gateFailures,
        },
        boundedContextDiffs: [...grouped.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, 20)
          .map(([context, info]) => ({
            context,
            files: info.files.slice(0, 25),
            violationCount: info.violationCount,
          })),
        latestDomainCoveragePct,
        domainCoverageDeltaPct,
      };
    },
  };
}

export async function connectExplorer(project: string) {
  const [{ workspace, harness }, control, runtime, quality, knowledgeCtx, intelligence] =
    await Promise.all([
      connectHarness(project),
      connectControl(project),
      connectRuntime(project),
      connectQuality(project),
      connectKnowledge(project),
      connectIntelligence(project),
    ]);
  const knowledge = new KnowledgeService(
    knowledgeCtx.configStore,
    knowledgeCtx.vaultGateway,
    knowledgeCtx.projectId,
    knowledgeCtx.now,
    knowledgeCtx.proposalStore,
    knowledgeCtx.reviewStore,
    knowledgeCtx.newId,
    knowledgeCtx.worktreeId,
    knowledgeCtx.reviewerStore,
    knowledgeCtx.signatures,
    knowledgeCtx.hash,
    knowledgeCtx.stableId,
    knowledgeCtx.authorityStore,
    knowledgeCtx.headStore,
    knowledgeCtx.anchorGateway,
    knowledgeCtx.legacyV1Inspector,
    knowledgeCtx.sha256Text
  );
  const projectName = basename(workspace.root) || 'project';
  return new ExplorerService(
    projectName,
    new LocalProjectScanner(workspace.root, projectName, () => new Date().toISOString()),
    new LocalExplorerStore(workspace.root),
    new LocalGitImpact(workspace.root),
    new ElkLayoutEngine(),
    { control, runtime, quality, harness, knowledge, intelligence },
    () => new Date().toISOString(),
    workspace.scope.worktreeId,
    createAutonomousPort(workspace.root)
  );
}
