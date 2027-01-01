import type { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { ContextService } from '../../application/context/service.js';
import { KnowledgeService } from '../../application/knowledge/service.js';
import { MemoryService } from '../../application/memory/service.js';
import type { ContextAttachment } from '../../domain/context/retrieval.js';
import { LocalContextReader } from '../../infrastructure/context/local-context-reader.js';
import {
  checkProjectDomainDocs,
  readDomainDocs,
} from '../../infrastructure/context/domain-docs-reader.js';
import { connectKnowledge } from '../../infrastructure/knowledge/workspace.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';
import { connectQuality } from '../../infrastructure/quality/workspace.js';

export function registerContextCommands(program: Command): void {
  program
    .command('index')
    .description(
      'Inspect the current approved local context corpus without exposing document bodies'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const workspace = await openMemoryWorkspace(project);
      const service = new ContextService(
        new LocalContextReader(workspace.root, workspace.scope.kind === 'git')
      );
      console.log(JSON.stringify(await service.index(), null, 2));
    });

  program
    .command('prepare')
    .description(
      'Prepare task-selective context for an existing coding agent (no model or agent execution)'
    )
    .requiredOption('--task <text>', 'Task description')
    .option(
      '--agent <profile>',
      'generic, codex, claude, kiro, antigravity, opencode, orca',
      'generic'
    )
    .option('--max-tokens <count>', 'Maximum estimated prompt tokens (UTF-8 bytes / 3)', '4000')
    .option('--global-policy <path>', 'Explicit reviewed global policy .md/.txt file')
    .option('--checkpoint <id>', 'Attach a specific local checkpoint')
    .option('--spec <id>', 'Attach current local specification and quality status')
    .option(
      '--include-knowledge',
      'Opt-in: attach only current human-approved project knowledge passages that fit budget'
    )
    .option(
      '--auto-domain-docs',
      'Opt-in: attach matching docs/domain/ context docs as untrusted data',
      false
    )
    .option('--max-knowledge-results <count>', 'Maximum approved knowledge passages (1-5)', '3')
    .option('--json', 'Emit prompt and provenance metadata as JSON')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(
      async ({
        project,
        task,
        agent,
        maxTokens,
        globalPolicy,
        checkpoint,
        spec,
        includeKnowledge,
        autoDomainDocs,
        maxKnowledgeResults,
        json,
      }) => {
        const workspace = await openMemoryWorkspace(project);
        const service = new ContextService(
          new LocalContextReader(workspace.root, workspace.scope.kind === 'git')
        );
        const attachments: ContextAttachment[] = [];
        if (autoDomainDocs) {
          const domainDocs = await readDomainDocs(workspace.root);
          for (const doc of domainDocs) {
            attachments.push({ kind: 'domain-doc', id: doc.path, content: doc });
          }
        }
        let workflow: string | undefined;
        if (checkpoint !== undefined) {
          const memory = new MemoryService(workspace.repository, workspace.scope, randomUUID, () =>
            new Date().toISOString()
          );
          const record = await memory.show(checkpoint);
          workflow = record.workflow;
          attachments.push({
            kind: 'checkpoint',
            id: record.id,
            content: { record, destination: workspace.scope },
          });
        }
        if (spec !== undefined) {
          const status = await (await connectQuality(project)).status(spec);
          if (workflow !== undefined && status.spec.workflow !== workflow)
            throw new Error('Checkpoint and specification belong to different workflows.');
          attachments.push({
            kind: 'quality-status',
            id: status.spec.id,
            content: {
              spec: status.spec,
              state: status.state,
              runId: status.run?.id ?? null,
              completionId: status.completion?.id ?? null,
              results:
                status.run?.results.map((r) => ({
                  gateId: r.gateId,
                  status: r.status,
                  exitCode: r.exitCode,
                })) ?? [],
            },
          });
        }
        let knowledgeSummary: Record<string, unknown> | undefined;
        let packet;
        if (includeKnowledge) {
          const ctx = await connectKnowledge(project);
          const knowledge = new KnowledgeService(
            ctx.configStore,
            ctx.vaultGateway,
            ctx.projectId,
            ctx.now,
            ctx.proposalStore,
            ctx.reviewStore,
            ctx.newId,
            ctx.worktreeId,
            ctx.reviewerStore,
            ctx.signatures,
            ctx.hash,
            ctx.stableId,
            ctx.authorityStore,
            ctx.headStore,
            ctx.anchorGateway,
            ctx.legacyV1Inspector
          );
          const selectedKnowledge = await knowledge.selectForContext({
            task,
            maxResults: Number(maxKnowledgeResults),
          });
          // Validate mandatory task/policies/attachments fit before adding optional knowledge.
          packet = await service.prepare({
            task,
            agent,
            maxTokens: Number(maxTokens),
            globalPolicy,
            attachments,
          });
          const baseSelectedCount = packet.selected.length;
          let included = 0;
          let omittedBudget = 0;
          for (const passage of selectedKnowledge.passages) {
            const candidate: ContextAttachment = {
              kind: 'knowledge-note',
              id: passage.reviewReceiptId ?? passage.noteId,
              content: passage,
            };
            try {
              const trial = await service.prepare({
                task,
                agent,
                maxTokens: Number(maxTokens),
                globalPolicy,
                attachments: [...attachments, candidate],
              });
              // Never allow optional knowledge notes to evict relevant repository context passages.
              if (trial.selected.length < baseSelectedCount) {
                omittedBudget++;
                continue;
              }
              attachments.push(candidate);
              packet = trial;
              included++;
            } catch (error) {
              if (error instanceof Error && /mandatory/i.test(error.message)) {
                omittedBudget++;
                continue;
              }
              throw error;
            }
          }
          knowledgeSummary = {
            enabled: true,
            authority: 'none',
            included,
            omittedBudget,
            omittedUnapproved: selectedKnowledge.omitted.unapproved,
            omittedPrivate: selectedKnowledge.omitted.private,
            omittedStale: selectedKnowledge.omitted.stale,
            omittedIrrelevant: selectedKnowledge.omitted.irrelevant,
            omittedLimit: selectedKnowledge.omitted.limit,
          };
        } else {
          packet = await service.prepare({
            task,
            agent,
            maxTokens: Number(maxTokens),
            globalPolicy,
            attachments,
          });
        }
        const finalPacket = knowledgeSummary ? { ...packet, knowledge: knowledgeSummary } : packet;
        if (json) console.log(JSON.stringify(finalPacket, null, 2));
        else {
          process.stdout.write(finalPacket.prompt);
          console.error(
            'Estimated tokens: ' +
              finalPacket.budget.estimatedTokens +
              '/' +
              finalPacket.budget.maxTokens +
              '; selected passages: ' +
              finalPacket.selected.length +
              '; budget omissions: ' +
              finalPacket.omitted.budget +
              '; irrelevant passages: ' +
              finalPacket.omitted.irrelevant +
              '; missing defaults: ' +
              finalPacket.index.missingDefaults.length
          );
        }
      }
    );

  program
    .command('domain-check')
    .description('Check docs/domain/ bounded contexts, glossary definitions and duplicate terms')
    .option('--touched <csv>', 'Comma-separated touched bounded context names')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ touched, project }) => {
      const workspace = await openMemoryWorkspace(project);
      const list = touched
        ? String(touched)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const report = await checkProjectDomainDocs(workspace.root, list);
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    });
}
