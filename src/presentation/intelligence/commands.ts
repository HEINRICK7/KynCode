import type { Command } from 'commander';
import type { KnowledgeNoteType } from '../../domain/knowledge/model.js';
import { connectIntelligence } from '../../infrastructure/intelligence/workspace.js';

function output(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

export function registerIntelligenceCommands(program: Command): void {
  const learning = program.commands.find((c) => c.name() === 'learning');
  if (!learning) throw new Error('Learning command group must be registered before intelligence.');

  learning
    .command('correlate')
    .description(
      'Correlate Quality, Harness, Agent Control and Knowledge evidence to detect recurring patterns'
    )
    .option('--workflow <name>', 'Filter to a workflow')
    .option('--min-occurrences <count>', 'Minimum independent evidence count (1-50)', '2')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ workflow, minOccurrences, project }) => {
      const svc = await connectIntelligence(project);
      output(await svc.correlate({ workflow, minOccurrences: Number(minOccurrences) }));
    });

  learning
    .command('metrics')
    .description('Report recurrence, knowledge coverage and obsolescence metrics')
    .option('--workflow <name>', 'Filter to a workflow')
    .option('--min-occurrences <count>', 'Minimum independent evidence count (1-50)', '2')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ workflow, minOccurrences, project }) => {
      const svc = await connectIntelligence(project);
      output(await svc.metrics({ workflow, minOccurrences: Number(minOccurrences) }));
    });

  learning
    .command('promote <patternId>')
    .description(
      'Promote a recurring pattern into an unreviewed Knowledge Engine proposal with provenance and deduplication'
    )
    .option('--workflow <name>', 'Same optional workflow filter used in correlate')
    .option('--id <slug>', 'Explicit proposal note slug')
    .option(
      '--type <type>',
      'Note type (lesson, pattern, runbook, decision, architecture, reference)',
      'lesson'
    )
    .option('--author <label>', 'Proposal author label', 'agent:kyncode-intelligence')
    .option('--author-role <role>', 'agent or human', 'agent')
    .option('--min-occurrences <count>', 'Minimum independent evidence count (1-50)', '2')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(
      async (patternId, { workflow, id, type, author, authorRole, minOccurrences, project }) => {
        const svc = await connectIntelligence(project);
        output(
          await svc.promote({
            patternId,
            workflow,
            id,
            type: type as KnowledgeNoteType,
            author,
            authorRole: authorRole as 'agent' | 'human',
            minOccurrences: Number(minOccurrences),
          })
        );
      }
    );

  learning
    .command('advise')
    .description(
      'Provide preventive guidance from approved knowledge and active recurring patterns before implementing'
    )
    .requiredOption('--task <text>', 'Upcoming task description')
    .option('--workflow <name>', 'Optional workflow filter')
    .option('--max-results <count>', 'Maximum guidance passages/patterns (1-10)', '5')
    .option('--max-chars <count>', 'Maximum full formatted JSON output chars (200-64000)', '12000')
    .option('--min-occurrences <count>', 'Minimum independent evidence count (1-50)', '2')
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ task, workflow, maxResults, maxChars, minOccurrences, project }) => {
      const svc = await connectIntelligence(project);
      output(
        await svc.advise({
          task,
          workflow,
          maxResults: Number(maxResults),
          maxChars: Number(maxChars),
          minOccurrences: Number(minOccurrences),
        })
      );
    });

  const knowledge = program.commands.find((c) => c.name() === 'knowledge');
  if (!knowledge)
    throw new Error('Knowledge command group must be registered before intelligence.');

  knowledge
    .command('audit')
    .description(
      'Audit project knowledge notes for stale/revoked approvals, invalid evidence and pending review needs'
    )
    .option('--project <path>', 'Git worktree root', process.cwd())
    .action(async ({ project }) => {
      const svc = await connectIntelligence(project);
      output(await svc.auditKnowledge());
    });
}
