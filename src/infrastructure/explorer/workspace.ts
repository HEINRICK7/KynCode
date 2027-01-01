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
import { connectPipeline } from '../pipeline/workspace.js';
import { connectQuality } from '../quality/workspace.js';
import { connectRuntime } from '../runtime/workspace.js';
import { ElkLayoutEngine } from './elk-layout.js';
import { LocalGitImpact } from './git-impact.js';
import { LocalProjectScanner } from './scanner.js';
import { LocalExplorerStore } from './store.js';

function createAutonomousPort(root: string): ExplorerAutonomousPort {
  return {
    async snapshot() {
      const [{ exists, config }, archCtx, journal, pipelineCtx] = await Promise.all([
        loadUnifiedConfig(root),
        connectArchGuard(root),
        connectMemoryJournal(root),
        connectPipeline(root),
      ]);
      const [arch, mem, pipelines] = await Promise.all([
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
      ]);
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
