import type { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { ContextService } from '../../application/context/service.js';
import { MemoryService } from '../../application/memory/service.js';
import type { ContextAttachment } from '../../domain/context/retrieval.js';
import { LocalContextReader } from '../../infrastructure/context/local-context-reader.js';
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
    .option('--agent <profile>', 'generic, codex, claude, opencode, orca', 'generic')
    .option('--max-tokens <count>', 'Maximum estimated prompt tokens (UTF-8 bytes / 3)', '4000')
    .option('--global-policy <path>', 'Explicit reviewed global policy .md/.txt file')
    .option('--checkpoint <id>', 'Attach a specific local checkpoint')
    .option('--spec <id>', 'Attach current local specification and quality status')
    .option('--json', 'Emit prompt and provenance metadata as JSON')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project, task, agent, maxTokens, globalPolicy, checkpoint, spec, json }) => {
      const workspace = await openMemoryWorkspace(project);
      const service = new ContextService(
        new LocalContextReader(workspace.root, workspace.scope.kind === 'git')
      );
      const attachments: ContextAttachment[] = [];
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
      const packet = await service.prepare({
        task,
        agent,
        maxTokens: Number(maxTokens),
        globalPolicy,
        attachments,
      });
      if (json) console.log(JSON.stringify(packet, null, 2));
      else {
        process.stdout.write(packet.prompt);
        console.error(
          'Estimated tokens: ' +
            packet.budget.estimatedTokens +
            '/' +
            packet.budget.maxTokens +
            '; selected passages: ' +
            packet.selected.length +
            '; budget omissions: ' +
            packet.omitted.budget +
            '; irrelevant passages: ' +
            packet.omitted.irrelevant +
            '; missing defaults: ' +
            packet.index.missingDefaults.length
        );
      }
    });
}
