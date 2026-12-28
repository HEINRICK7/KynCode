import type { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { MemoryService } from '../../application/memory/service.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';
import { NodeProjectFiles } from '../../infrastructure/governance/node-project-files.js';
import { connectQuality } from '../../infrastructure/quality/workspace.js';
import { readJsonInput } from '../shared/json-input.js';

async function connect(project: string) {
  const workspace = await openMemoryWorkspace(project);
  const memory = new MemoryService(workspace.repository, workspace.scope, randomUUID, () =>
    new Date().toISOString()
  );
  return { workspace, memory };
}

function output(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

export function registerMemoryCommands(program: Command): void {
  for (const command of ['checkpoint', 'handoff'] as const) {
    program
      .command(command)
      .description(
        command === 'handoff'
          ? 'Record an explicit ready/blocked handoff for another agent'
          : 'Save an immutable workflow checkpoint'
      )
      .requiredOption('--input <file>', 'Structured checkpoint JSON file, or - for stdin')
      .option('--project <path>', 'Project/worktree root directory', process.cwd())
      .action(async ({ input, project }) => {
        const { memory } = await connect(project);
        const checkpoint = await memory.save(await readJsonInput(input), command === 'handoff');
        output({
          id: checkpoint.id,
          workflow: checkpoint.workflow,
          status: checkpoint.status,
          parentId: checkpoint.parentId ?? null,
        });
      });
  }

  const memory = program.command('memory').description('Inspect local checkpoint history');
  memory
    .command('list')
    .description('List checkpoint metadata and identify workflow heads')
    .option('--workflow <name>', 'Filter by workflow')
    .option('--project <path>', 'Project/worktree root directory', process.cwd())
    .action(async ({ workflow, project }) => {
      const { memory } = await connect(project);
      const records = await memory.list(workflow);
      const parents = new Set(records.map((record) => record.parentId));
      output(
        records.map((record) => ({
          id: record.id,
          parentId: record.parentId ?? null,
          workflow: record.workflow,
          agent: record.agent,
          session: record.session,
          status: record.status,
          createdAt: record.createdAt,
          head: !parents.has(record.id),
        }))
      );
    });
  memory
    .command('show <id>')
    .description('Read a specific checkpoint without changing project state')
    .option('--project <path>', 'Project/worktree root directory', process.cwd())
    .action(async (id, { project }) => {
      const { memory } = await connect(project);
      output(await memory.show(id));
    });

  program
    .command('resume <workflow>')
    .description(
      'Produce a JSON resume packet with governance, context and an explicitly scoped checkpoint'
    )
    .option('--checkpoint <id>', 'Select a specific checkpoint (required for divergent heads)')
    .option('--spec <id>', 'Attach current verified quality state for this workflow (Git only)')
    .option('--max-chars <count>', 'Maximum combined checkpoint and document characters', '24000')
    .option('--project <path>', 'Project/worktree root directory', process.cwd())
    .action(async (workflow, { checkpoint, spec, maxChars, project }) => {
      const { workspace, memory } = await connect(project);
      const budget = Number(maxChars);
      if (!Number.isSafeInteger(budget) || budget < 1 || budget > 1000000)
        throw new Error('Invalid resume budget.');
      let quality;
      if (spec !== undefined) {
        const status = await (await connectQuality(project)).status(spec);
        if (status.spec.workflow !== workflow)
          throw new Error('Specification belongs to a different workflow.');
        quality = {
          specId: status.spec.id,
          state: status.state,
          runId: status.run?.id ?? null,
          completionId: status.completion?.id ?? null,
          criteria: status.spec.criteria.map((c) => ({
            id: c.id,
            description: c.description,
            gates: c.gates,
          })),
          results:
            status.run?.results.map((r) => ({
              gateId: r.gateId,
              status: r.status,
              exitCode: r.exitCode,
            })) ?? [],
        };
      }
      const qualityChars = quality === undefined ? 0 : JSON.stringify(quality).length;
      if (qualityChars >= budget)
        throw new Error('Resume budget cannot fit the complete quality attachment.');
      const packet = await memory.resume(
        workflow,
        new NodeProjectFiles(workspace.root),
        budget - qualityChars,
        checkpoint
      );
      output(
        quality === undefined
          ? packet
          : {
              ...packet,
              quality,
              budget: {
                ...packet.budget,
                maxChars: budget,
                usedChars: packet.budget.usedChars + qualityChars,
                qualityChars,
              },
            }
      );
    });
}
