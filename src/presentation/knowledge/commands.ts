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
    ctx.stableId,
    ctx.authorityStore,
    ctx.headStore,
    ctx.anchorGateway,
    ctx.legacyV1Inspector
  );
}

async function readEd25519Signature(file: string): Promise<string> {
  const sigBytes = await readBounded(file, 64);
  if (sigBytes.length !== 64) throw new Error('Expected a 64-byte Ed25519 signature.');
  return sigBytes.toString('base64');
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
    .option('--head-anchor <file>', 'Pin an external authority-signed chain-head anchor file')
    .option('--update', 'Explicitly replace an existing vault configuration')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ vault, namespace, headAnchor, update, project }) => {
      const service = await serviceFor(project);
      output(
        await service.init({
          vaultPath: vault,
          namespace,
          headAnchorPath: headAnchor,
          update: Boolean(update),
        })
      );
    });

  group
    .command('index')
    .description('Validate the configured Markdown corpus and emit metadata only')
    .option('--include-private', 'Include private note metadata excluded by default')
    .option('--head-anchor <file>', 'Verify against an external authority-signed head anchor')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ includePrivate, headAnchor, project }) => {
      const service = await serviceFor(project);
      output(
        await service.index({ includePrivate: Boolean(includePrivate), headAnchorPath: headAnchor })
      );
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
    .option('--head-anchor <file>', 'Verify against an external authority-signed head anchor')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(
      async (
        query,
        { type, includeProposals, includePrivate, limit, maxChars, headAnchor, project }
      ) => {
        const service = await serviceFor(project);
        output(
          await service.search({
            query,
            type,
            includeProposals: Boolean(includeProposals),
            includePrivate: Boolean(includePrivate),
            limit: Number(limit),
            maxChars: Number(maxChars),
            headAnchorPath: headAnchor,
          })
        );
      }
    );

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

  const authorityGroup = group
    .command('authority')
    .description('Configure the independent Ed25519 trust authority (public key only)');

  authorityGroup
    .command('init')
    .description('Configure the immutable project trust authority Ed25519 public key')
    .requiredOption('--public-key <file>', 'External trust authority Ed25519 public PEM file')
    .option('--write-policy', 'Also write Git-tracked .kyncode/knowledge-trust.json pin')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ publicKey, writePolicy, project }) => {
      const service = await serviceFor(project);
      output(
        await service.initAuthority({
          publicKey: await reviewerPublicKey(publicKey),
          writeRepoPin: Boolean(writePolicy),
        })
      );
    });

  authorityGroup
    .command('show')
    .description('Inspect the configured trust authority and repo pin status')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const service = await serviceFor(project);
      output(await service.showAuthority());
    });

  const reviewerGroup = group
    .command('reviewer')
    .description('Manage authority-enrolled human reviewer Ed25519 public keys');

  reviewerGroup
    .command('challenge')
    .description(
      'Print the trust-authority signing challenge to enroll a human reviewer (no trailing newline)'
    )
    .requiredOption('--reviewer <label>', 'Independent human reviewer label (no agent IDs)')
    .requiredOption('--public-key <file>', 'External reviewer Ed25519 public PEM file')
    .option('--json', 'Emit structured enrollment challenge JSON')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ reviewer, publicKey, json, project }) => {
      const service = await serviceFor(project);
      const result = await service.reviewerEnrollmentChallenge({
        reviewer,
        publicKey: await reviewerPublicKey(publicKey),
      });
      if (json) output(result);
      else process.stdout.write(result.challenge);
    });

  reviewerGroup
    .command('add')
    .description(
      'Register an immutable human reviewer signed by the configured Ed25519 trust authority'
    )
    .requiredOption('--reviewer <label>', 'Independent human reviewer label (no agent IDs)')
    .requiredOption('--public-key <file>', 'External reviewer Ed25519 public PEM file')
    .requiredOption(
      '--authority-signature <file>',
      'Detached 64-byte Ed25519 signature from the trust authority over reviewer challenge'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ reviewer, publicKey, authoritySignature, project }) => {
      const service = await serviceFor(project);
      output(
        await service.registerReviewer({
          reviewer,
          publicKey: await reviewerPublicKey(publicKey),
          authoritySignature: await readEd25519Signature(authoritySignature),
        })
      );
    });

  reviewerGroup
    .command('list')
    .description('List authority-verified human reviewers and Ed25519 key fingerprints')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ project }) => {
      const service = await serviceFor(project);
      output(await service.listReviewers());
    });

  const headGroup = group
    .command('head')
    .description('Inspect, sign and verify external chain-head anchors against rollback');

  headGroup
    .command('show')
    .description('Show verified chain heads and canonical headDigest for the active vault')
    .option('--head-anchor <file>', 'Verify against an external authority-signed head anchor')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ headAnchor, project }) => {
      const service = await serviceFor(project);
      output(await service.showHead(headAnchor));
    });

  headGroup
    .command('challenge')
    .description('Print the trust-authority signing challenge for the current verified chain head')
    .option('--anchored-at <iso>', 'Exact ISO UTC timestamp bound into the head anchor signature')
    .option('--head-anchor <file>', 'Verify existing external head anchor first')
    .option('--json', 'Emit structured head anchor challenge JSON')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ anchoredAt, headAnchor, json, project }) => {
      const service = await serviceFor(project);
      const result = await service.headAnchorChallenge({ anchoredAt, headAnchorPath: headAnchor });
      if (json) output(result);
      else process.stdout.write(result.challenge);
    });

  headGroup
    .command('anchor')
    .description('Write an authority-signed external chain-head anchor file')
    .requiredOption('--signature <file>', 'Detached 64-byte Ed25519 signature from trust authority')
    .requiredOption('--anchored-at <iso>', 'Exact ISO UTC timestamp from head challenge')
    .requiredOption('--out <file>', 'External anchor output file (outside .git)')
    .option('--pin', 'Pin this canonical anchor file path inside project knowledge config')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ signature, anchoredAt, out, pin, project }) => {
      const service = await serviceFor(project);
      output(
        await service.anchorHead({
          anchoredAt,
          signature: await readEd25519Signature(signature),
          outPath: out,
          pin: Boolean(pin),
        })
      );
    });

  headGroup
    .command('verify')
    .description('Verify an external authority-signed chain-head anchor against current receipts')
    .requiredOption('--anchor <file>', 'External anchor file path')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ anchor, project }) => {
      const service = await serviceFor(project);
      output(await service.verifyHeadAnchor(anchor));
    });

  group
    .command('review-challenge <path>')
    .description(
      'Verify note digest, full metadata and chain state and print the Ed25519 signing challenge (no trailing newline)'
    )
    .requiredOption('--decision <decision>', 'approve, reject, or revoke')
    .requiredOption('--digest <sha256>', 'Exact current SHA-256 digest of the note')
    .requiredOption('--reviewer <label>', 'Authority-enrolled independent human reviewer label')
    .requiredOption('--note <text>', 'Exact review rationale bound into the signature')
    .option('--recorded-at <iso>', 'Exact ISO UTC timestamp bound into the signature')
    .option('--head-anchor <file>', 'Verify against an external authority-signed head anchor')
    .option('--json', 'Emit full structured challenge metadata as JSON')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(
      async (path, { decision, digest, reviewer, note, recordedAt, headAnchor, json, project }) => {
        const service = await serviceFor(project);
        const result = await service.reviewChallenge({
          path,
          decision: decision as KnowledgeReviewDecision,
          digest,
          reviewer,
          note,
          recordedAt,
          headAnchorPath: headAnchor,
        });
        if (json) output(result);
        else process.stdout.write(result.challenge);
      }
    );

  group
    .command('review <path>')
    .description(
      'Record an immutable Ed25519-authenticated human review receipt bound to full metadata, vault and chain'
    )
    .requiredOption('--decision <decision>', 'approve, reject, or revoke')
    .requiredOption('--digest <sha256>', 'Exact current SHA-256 digest of the note')
    .requiredOption('--reviewer <label>', 'Authority-enrolled independent human reviewer label')
    .requiredOption('--note <text>', 'Exact review rationale signed in review-challenge')
    .requiredOption('--recorded-at <iso>', 'Exact ISO UTC timestamp signed in review-challenge')
    .requiredOption(
      '--signature <file>',
      'Detached 64-byte Ed25519 signature over review-challenge (private key stays outside agent access)'
    )
    .option('--head-anchor <file>', 'Verify against an external authority-signed head anchor')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(
      async (
        path,
        { decision, digest, reviewer, signature, note, recordedAt, headAnchor, project }
      ) => {
        const service = await serviceFor(project);
        output(
          await service.review({
            path,
            decision: decision as KnowledgeReviewDecision,
            digest,
            reviewer,
            signature: await readEd25519Signature(signature),
            note,
            recordedAt,
            headAnchorPath: headAnchor,
          })
        );
      }
    );

  group
    .command('export')
    .description('Export only current approved project-visibility notes (never private)')
    .option('--paths <list>', 'Comma-separated relative note paths to export')
    .option('--type <type>', 'Filter approved notes by type')
    .option('--max-chars <count>', 'Maximum full formatted JSON output chars (200-64000)', '24000')
    .option('--head-anchor <file>', 'Verify against an external authority-signed head anchor')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .action(async ({ paths, type, maxChars, headAnchor, project }) => {
      const service = await serviceFor(project);
      const selectedPaths =
        typeof paths === 'string' && paths.trim()
          ? paths
              .split(',')
              .map((p: string) => p.trim())
              .filter(Boolean)
          : undefined;
      output(
        await service.export({
          paths: selectedPaths,
          type,
          maxChars: Number(maxChars),
          headAnchorPath: headAnchor,
        })
      );
    });
}
