import { basename } from 'node:path';
import { ExplorerService } from '../../application/explorer/service.js';
import { KnowledgeService } from '../../application/knowledge/service.js';
import { connectControl } from '../control/workspace.js';
import { connectHarness } from '../harness/workspace.js';
import { connectIntelligence } from '../intelligence/workspace.js';
import { connectKnowledge } from '../knowledge/workspace.js';
import { connectQuality } from '../quality/workspace.js';
import { connectRuntime } from '../runtime/workspace.js';
import { ElkLayoutEngine } from './elk-layout.js';
import { LocalGitImpact } from './git-impact.js';
import { LocalProjectScanner } from './scanner.js';
import { LocalExplorerStore } from './store.js';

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
    workspace.scope.worktreeId
  );
}
