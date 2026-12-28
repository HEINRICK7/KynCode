import type { Command } from 'commander';
import { KnowledgeService } from '../../application/knowledge/service.js';
import type { KnowledgeReviewDecision } from '../../domain/knowledge/model.js';
import { connectKnowledge } from '../../infrastructure/knowledge/workspace.js';
import { readJsonInput } from '../shared/json-input.js';

function output(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function serviceFor(project: string): Promise<KnowledgeService> {
  const ctx = await connectKnowledge(project);
  return new KnowledgeService(
    ctx.configStore,
    ctx.vaultGateway,
    ctx.projectId,
    ctx.now,
    ctx.proposalStore,
    ctx.reviewStore,
    ctx.newId,
    ctx.worktreeId
  );
}

export function registerKnowledgeCommands(program: Command): void {
  const group = program
    .command('knowledge')
    .description(
      'Governed Knowledge Engine for Obsidian-compatible Markdown vaults (no network or LLM)'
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
    .description('Deterministically search local notes with provenance and review status')
    .option(
      '--type <type>',
      'Filter by note type (decision, architecture, pattern, lesson, runbook, reference, proposal)'
    )
    .option('--include-proposals', 'Include drafts/proposals excluded by default')
    .option('--include-private', 'Include private notes excluded by default')
    .option('--limit <count>', 'Maximum returned passages (1-20)', '10')
    .option('--max-chars <count>', 'Maximum full formatted JSON output chars (200-64000)', '12000')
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

  group
    .command('propose')
    .description('Create an unreviewed proposal note in propostas/ without auto-approval')
    .requiredOption('--input <file>', 'Proposal JSON file or - for stdin')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ input, project }) => {
      const service = await serviceFor(project);
      output(await service.propose(await readJsonInput(input)));
    });

  group
    .command('review <path>')
    .description('Record an immutable human review receipt bound to the exact note SHA-256 digest')
    .requiredOption('--decision <decision>', 'approve, reject, or revoke')
    .requiredOption('--digest <sha256>', 'Exact current SHA-256 digest of the note')
    .requiredOption('--reviewer <label>', 'Independent human reviewer label (no agent IDs)')
    .requiredOption('--note <text>', 'Short review note')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (path, { decision, digest, reviewer, note, project }) => {
      const service = await serviceFor(project);
      output(
        await service.review({
          path,
          decision: decision as KnowledgeReviewDecision,
          digest,
          reviewer,
          note,
        })
      );
    });

  group
    .command('export')
    .description('Export only current approved project-visibility notes (never private)')
    .option('--paths <list>', 'Comma-separated relative note paths to export')
    .option('--type <type>', 'Filter approved notes by type')
    .option('--max-chars <count>', 'Maximum full formatted JSON output chars (200-64000)', '24000')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ paths, type, maxChars, project }) => {
      const service = await serviceFor(project);
      const selectedPaths =
        typeof paths === 'string' && paths.trim()
          ? paths
              .split(',')
              .map((p: string) => p.trim())
              .filter(Boolean)
          : undefined;
      output(await service.export({ paths: selectedPaths, type, maxChars: Number(maxChars) }));
    });
}
