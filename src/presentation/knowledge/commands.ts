import type { Command } from 'commander';
import { KnowledgeService } from '../../application/knowledge/service.js';
import { connectKnowledge } from '../../infrastructure/knowledge/workspace.js';

function output(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function serviceFor(project: string): Promise<KnowledgeService> {
  const ctx = await connectKnowledge(project);
  return new KnowledgeService(ctx.configStore, ctx.vaultGateway, ctx.projectId, ctx.now);
}

export function registerKnowledgeCommands(program: Command): void {
  const group = program
    .command('knowledge')
    .description(
      'Read-only Knowledge Engine for Obsidian-compatible Markdown vaults (no network or LLM)'
    );

  group
    .command('init')
    .description('Configure an explicit project vault root without overwriting existing notes')
    .requiredOption('--vault <path>', 'Explicit local vault root directory')
    .option('--namespace <slug>', 'Project subdirectory name inside <vault>/projetos/')
    .option('--update', 'Explicitly replace an existing vault configuration')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ vault, namespace, update, project }) => {
      const service = await serviceFor(project);
      output(await service.init({ vaultPath: vault, namespace, update: Boolean(update) }));
    });

  group
    .command('index')
    .description('Validate the configured Markdown corpus and emit metadata only')
    .option('--include-private', 'Include private note metadata excluded by default')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ includePrivate, project }) => {
      const service = await serviceFor(project);
      output(await service.index({ includePrivate: Boolean(includePrivate) }));
    });

  group
    .command('search <query>')
    .description('Deterministically search local notes with provenance and unreviewed notice')
    .option(
      '--type <type>',
      'Filter by note type (decision, architecture, pattern, lesson, runbook, reference, proposal)'
    )
    .option('--include-proposals', 'Include drafts/proposals excluded by default')
    .option('--include-private', 'Include private notes excluded by default')
    .option('--limit <count>', 'Maximum returned passages (1-20)', '10')
    .option('--max-chars <count>', 'Maximum total excerpt characters (200-64000)', '12000')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (query, { type, includeProposals, includePrivate, limit, maxChars, project }) => {
      const service = await serviceFor(project);
      output(
        await service.search({
          query,
          type,
          includeProposals: Boolean(includeProposals),
          includePrivate: Boolean(includePrivate),
          limit: Number(limit),
          maxChars: Number(maxChars),
        })
      );
    });
}
