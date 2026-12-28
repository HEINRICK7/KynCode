import type { Command } from 'commander';
import { KnowledgeService } from '../../application/knowledge/service.js';
import type { KnowledgeReviewDecision } from '../../domain/knowledge/model.js';
import { connectKnowledge } from '../../infrastructure/knowledge/workspace.js';
import { readBounded, reviewerPublicKey } from '../../infrastructure/runtime/workspace.js';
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
    ctx.worktreeId,
    ctx.reviewerStore,
    ctx.signatures,
    ctx.hash,
    ctx.stableId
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
    .command('recover-proposals')
    .description('Safely register orphan proposal notes in propostas/ that lack a proposal receipt')
    .option('--dry-run', 'Report orphan proposals without writing records')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ dryRun, project }) => {
      const service = await serviceFor(project);
      output(await service.recoverOrphanProposals({ dryRun: Boolean(dryRun) }));
    });

  const reviewerGroup = group
    .command('reviewer')
    .description('Manage trusted human reviewer Ed25519 public keys (never private keys)');

  reviewerGroup
    .command('add')
    .description('Register an immutable human reviewer identity and Ed25519 SPKI public key')
    .requiredOption('--reviewer <label>', 'Independent human reviewer label (no agent IDs)')
    .requiredOption('--public-key <file>', 'External reviewer Ed25519 public PEM file')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ reviewer, publicKey, project }) => {
      const service = await serviceFor(project);
      output(
        await service.registerReviewer({
          reviewer,
          publicKey: await reviewerPublicKey(publicKey),
        })
      );
    });

  reviewerGroup
    .command('list')
    .description('List registered human reviewers and Ed25519 key fingerprints')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const service = await serviceFor(project);
      output(await service.listReviewers());
    });

  group
    .command('review-challenge <path>')
    .description(
      'Verify note digest and chain state and print the Ed25519 signing challenge (no trailing newline)'
    )
    .requiredOption('--decision <decision>', 'approve, reject, or revoke')
    .requiredOption('--digest <sha256>', 'Exact current SHA-256 digest of the note')
    .requiredOption('--reviewer <label>', 'Registered independent human reviewer label')
    .option('--json', 'Emit full structured challenge metadata as JSON')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (path, { decision, digest, reviewer, json, project }) => {
      const service = await serviceFor(project);
      const result = await service.reviewChallenge({
        path,
        decision: decision as KnowledgeReviewDecision,
        digest,
        reviewer,
      });
      if (json) output(result);
      else process.stdout.write(result.challenge);
    });

  group
    .command('review <path>')
    .description(
      'Record an immutable Ed25519-authenticated human review receipt bound to project, vault, digest and sequence'
    )
    .requiredOption('--decision <decision>', 'approve, reject, or revoke')
    .requiredOption('--digest <sha256>', 'Exact current SHA-256 digest of the note')
    .requiredOption('--reviewer <label>', 'Registered independent human reviewer label')
    .requiredOption(
      '--signature <file>',
      'Detached 64-byte Ed25519 signature over review-challenge (private key stays outside agent access)'
    )
    .requiredOption('--note <text>', 'Short review note')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async (path, { decision, digest, reviewer, signature, note, project }) => {
      const sigBytes = await readBounded(signature, 64);
      if (sigBytes.length !== 64) throw new Error('Expected a 64-byte Ed25519 signature.');
      const service = await serviceFor(project);
      output(
        await service.review({
          path,
          decision: decision as KnowledgeReviewDecision,
          digest,
          reviewer,
          signature: sigBytes.toString('base64'),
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
