// Pure cumulative Intelligence Engine domain (v0.11.0): correlation, recurring patterns,
// metrics, knowledge promotion drafts, knowledge validity audit and preventive advice.
// Zero network, zero LLM, zero automatic policy changes, zero private-note leakage.
import {
  buildIndex,
  extractTerms,
  rankPassages,
  type ContextDocument,
} from '../context/retrieval.js';
import type { Contract, Evidence } from '../control/model.js';
import { replay, type HarnessEvent } from '../harness/model.js';
import {
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_NOTICE,
  validateKnowledgeRelativePath,
  type KnowledgeDeclaredStatus,
  type KnowledgeNoteType,
  type KnowledgeProposalDraft,
  type KnowledgeProvenance,
  type KnowledgeReviewStatus,
  type KnowledgeVisibility,
} from '../knowledge/model.js';
import { validateId, validateWorkflow } from '../memory/checkpoint.js';
import {
  allPassed,
  type Completion,
  type QualityRun,
  type Specification,
} from '../quality/model.js';
import {
  digest,
  exactObject,
  identifier,
  instant,
  integer,
  label,
  shortText,
} from '../shared/record-validation.js';

export const INTELLIGENCE_LIMITATIONS = [
  'Historical receipts, not proof of root cause or current process state.',
  'Agent cohorts differ; recurrence counts are not causal or performance rankings.',
  'Knowledge notes and promotions are untrusted reference data and never modify policies or authorize actions.',
  'Private notes remain opaque (counted only when omitted) and are never exported or cross-shared.',
] as const;

export const INTELLIGENCE_PATTERN_KINDS = [
  'recurring_gate_failure',
  'recurring_harness_interruption',
  'recurring_quality_invalidation',
  'recurring_control_blocker',
  'recurring_knowledge_staleness',
] as const;

export type IntelligencePatternKind = (typeof INTELLIGENCE_PATTERN_KINDS)[number];

export interface IntelligenceKnowledgeNoteMeta {
  path: string;
  noteId: string;
  title: string;
  type: KnowledgeNoteType;
  declaredStatus: KnowledgeDeclaredStatus;
  reviewStatus: KnowledgeReviewStatus;
  reviewReceiptId: string | null;
  visibility: KnowledgeVisibility;
  isProposal: boolean;
  tags: string[];
  provenance: KnowledgeProvenance[];
  sha256: string;
  bytes: number;
  content?: string;
}

export interface IntelligenceEvidenceInput {
  specs: Specification[];
  runs: QualityRun[];
  completions: Completion[];
  histories: HarnessEvent[][];
  contracts: Contract[];
  contractEvidence: Evidence[];
  controlBlockersByContract?: Record<string, string[]>;
  vaultInitialized: boolean;
  vaultId: string | null;
  knowledgeNotes: IntelligenceKnowledgeNoteMeta[];
  privateNotesOmitted: number;
  promotions: KnowledgePromotionRecord[];
  repoFileDigests?: ReadonlyMap<string, string | null>;
}

export interface EvidenceRef {
  kind:
    | 'quality-run'
    | 'spec'
    | 'harness-run'
    | 'harness-event'
    | 'control-contract'
    | 'knowledge-note';
  ref?: string;
  path?: string;
  digest?: string;
}

export interface IntelligencePattern {
  patternId: string;
  patternKey: string;
  evidenceDigest: string;
  kind: IntelligencePatternKind;
  workflow: string;
  target: string;
  occurrences: number;
  evidenceIds: string[];
  provenance: EvidenceRef[];
  correlated: {
    specIds: string[];
    harnessRunIds: string[];
    contractIds: string[];
    worktreeIds: string[];
    relatedApprovedNotes: string[];
    relatedStaleNotes: string[];
  };
  recommendation: string;
  promoted: boolean;
  promotionId: string | null;
  policyChanged: false;
}

export interface KnowledgePromotionRecord {
  schemaVersion: 1;
  id: string;
  projectId: string;
  vaultId: string;
  worktreeId: string;
  createdAt: string;
  patternId: string;
  patternKey: string;
  kind: IntelligencePatternKind;
  workflow: string;
  target: string;
  evidenceDigest: string;
  proposalId: string;
  noteId: string;
  path: string;
}

export function validateKnowledgePromotionRecord(input: unknown): KnowledgePromotionRecord {
  const v = exactObject(input, [
    'schemaVersion',
    'id',
    'projectId',
    'vaultId',
    'worktreeId',
    'createdAt',
    'patternId',
    'patternKey',
    'kind',
    'workflow',
    'target',
    'evidenceDigest',
    'proposalId',
    'noteId',
    'path',
  ]);
  if (v.schemaVersion !== 1) throw new Error('Invalid knowledge promotion record schema.');
  if (
    typeof v.kind !== 'string' ||
    !INTELLIGENCE_PATTERN_KINDS.includes(v.kind as IntelligencePatternKind)
  ) {
    throw new Error('Invalid intelligence pattern kind.');
  }
  const path = validateKnowledgeRelativePath(v.path);
  if (!path.startsWith('propostas/')) throw new Error('Promotion note must live in propostas/.');
  return {
    schemaVersion: 1,
    id: validateId(v.id),
    projectId: digest(v.projectId),
    vaultId: digest(v.vaultId),
    worktreeId: digest(v.worktreeId),
    createdAt: instant(v.createdAt),
    patternId: digest(v.patternId),
    patternKey: shortText(v.patternKey, 400),
    kind: v.kind as IntelligencePatternKind,
    workflow: validateWorkflow(v.workflow),
    target: shortText(v.target, 200),
    evidenceDigest: digest(v.evidenceDigest),
    proposalId: validateId(v.proposalId),
    noteId: identifier(v.noteId),
    path,
  };
}

function roundRatio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10000) / 10000;
}

function noteMatchesTerms(note: IntelligenceKnowledgeNoteMeta, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  const hay = extractTerms([note.path, note.noteId, note.title, ...note.tags].join(' '));
  const haySet = new Set(hay);
  return terms.some((t) => haySet.has(t));
}

export function correlateIntelligence(
  input: IntelligenceEvidenceInput,
  options: {
    projectId: string;
    now: string;
    workflow?: string;
    minOccurrences?: number;
    hash: (value: unknown) => string;
  }
) {
  instant(options.now);
  if (options.workflow !== undefined) validateWorkflow(options.workflow);
  const minOccurrences = integer(options.minOccurrences ?? 2, 1, 50);

  const specsById = new Map(input.specs.map((s) => [s.id, s]));
  const runsById = new Map(input.runs.map((r) => [r.id, r]));
  const histories = input.histories.map((events) => ({ events, state: replay(events) }));
  const harnessesById = new Map(histories.map((h) => [h.state.runId, h]));
  const harnessesBySpec = new Map<string, typeof histories>();
  for (const h of histories) {
    const list = harnessesBySpec.get(h.state.specId) ?? [];
    list.push(h);
    harnessesBySpec.set(h.state.specId, list);
  }
  const contractsByHarness = new Map<string, Contract>();
  for (const c of input.contracts) contractsByHarness.set(c.harnessId, c);

  // Never include private notes in pattern correlations.
  const projectNotes = input.knowledgeNotes.filter((n) => n.visibility === 'project');
  const promotionsByKey = new Map(input.promotions.map((p) => [p.patternKey, p]));

  const selectedSpecs = input.specs.filter(
    (s) => options.workflow === undefined || s.workflow === options.workflow
  );
  const specIds = new Set(selectedSpecs.map((s) => s.id));
  const selectedRuns = input.runs.filter((r) => specIds.has(r.specId));
  const selectedHistories = histories.filter((h) => specIds.has(h.state.specId));
  const selectedContracts = input.contracts.filter((c) => specIds.has(c.specId));

  const patterns: IntelligencePattern[] = [];

  const pushPattern = (params: {
    kind: IntelligencePatternKind;
    workflow: string;
    target: string;
    evidenceIds: string[];
    provenance: EvidenceRef[];
    specIds: string[];
    harnessRunIds: string[];
    contractIds: string[];
    worktreeIds: string[];
    recommendation: string;
  }) => {
    const uniqueEvidenceIds = [...new Set(params.evidenceIds)].sort();
    if (uniqueEvidenceIds.length < minOccurrences) return;
    const patternKey = JSON.stringify([params.kind, params.workflow, params.target]);
    const evidenceDigest = options.hash([options.projectId, patternKey, uniqueEvidenceIds]);
    const patternId = options.hash(['kyncode:intelligence-pattern:v1', patternKey, evidenceDigest]);
    const terms = extractTerms(`${params.workflow} ${params.target}`);
    const related = projectNotes.filter((n) => noteMatchesTerms(n, terms));
    const promo = promotionsByKey.get(patternKey) ?? null;

    // Deduplicate provenance deterministically and cap at 20 (Knowledge proposal provenance limit).
    const provSeen = new Set<string>();
    const provenance: EvidenceRef[] = [];
    for (const ref of params.provenance) {
      const key = JSON.stringify(ref);
      if (provSeen.has(key)) continue;
      provSeen.add(key);
      provenance.push(ref);
      if (provenance.length >= 20) break;
    }

    patterns.push({
      patternId,
      patternKey,
      evidenceDigest,
      kind: params.kind,
      workflow: params.workflow,
      target: params.target,
      occurrences: uniqueEvidenceIds.length,
      evidenceIds: uniqueEvidenceIds,
      provenance,
      correlated: {
        specIds: [...new Set(params.specIds)].sort(),
        harnessRunIds: [...new Set(params.harnessRunIds)].sort(),
        contractIds: [...new Set(params.contractIds)].sort(),
        worktreeIds: [...new Set(params.worktreeIds)].sort(),
        relatedApprovedNotes: related
          .filter((n) => n.reviewStatus === 'approved')
          .map((n) => n.path)
          .sort(),
        relatedStaleNotes: related
          .filter((n) => n.reviewStatus === 'stale' || n.reviewStatus === 'revoked')
          .map((n) => n.path)
          .sort(),
      },
      recommendation: params.recommendation,
      promoted: promo !== null,
      promotionId: promo?.id ?? null,
      policyChanged: false,
    });
  };

  // 1. Recurring gate failures (grouped by workflow + configDigest + gateId).
  const gateBuckets = new Map<
    string,
    {
      workflow: string;
      target: string;
      runIds: string[];
      specIds: string[];
      harnessIds: string[];
      contractIds: string[];
      worktreeIds: string[];
      prov: EvidenceRef[];
    }
  >();
  for (const run of selectedRuns) {
    if (run.invalidReason !== null) continue;
    const spec = specsById.get(run.specId);
    if (!spec) continue;
    for (const result of run.results) {
      if (result.status === 'passed') continue;
      const target = `${run.configDigest.slice(0, 12)}:${result.gateId}`;
      const bucketKey = `${spec.workflow}\0${run.configDigest}\0${result.gateId}`;
      const bucket = gateBuckets.get(bucketKey) ?? {
        workflow: spec.workflow,
        target,
        runIds: [],
        specIds: [],
        harnessIds: [],
        contractIds: [],
        worktreeIds: [],
        prov: [],
      };
      bucket.runIds.push(run.id);
      bucket.specIds.push(spec.id);
      bucket.worktreeIds.push(run.worktreeId);
      bucket.prov.push({ kind: 'quality-run', ref: run.id, digest: run.before });
      for (const h of harnessesBySpec.get(spec.id) ?? []) {
        bucket.harnessIds.push(h.state.runId);
        const c = contractsByHarness.get(h.state.runId);
        if (c) bucket.contractIds.push(c.id);
      }
      gateBuckets.set(bucketKey, bucket);
    }
  }
  for (const b of gateBuckets.values()) {
    pushPattern({
      kind: 'recurring_gate_failure',
      workflow: b.workflow,
      target: b.target,
      evidenceIds: b.runIds,
      provenance: b.prov,
      specIds: b.specIds,
      harnessRunIds: b.harnessIds,
      contractIds: b.contractIds,
      worktreeIds: b.worktreeIds,
      recommendation:
        'Investigate the recurring gate failure across referenced valid receipts. Reproduce locally, add a targeted regression test, and propose a reviewed lesson/runbook without weakening the gate.',
    });
  }

  // 2. Recurring harness interruptions (failed/paused events per workflow).
  const harnessBuckets = new Map<
    string,
    {
      eventIds: string[];
      specIds: string[];
      harnessIds: string[];
      contractIds: string[];
      worktreeIds: string[];
      prov: EvidenceRef[];
    }
  >();
  for (const h of selectedHistories) {
    for (const ev of h.events) {
      if (ev.type !== 'failed' && ev.type !== 'paused') continue;
      const bucket = harnessBuckets.get(h.state.workflow) ?? {
        eventIds: [],
        specIds: [],
        harnessIds: [],
        contractIds: [],
        worktreeIds: [],
        prov: [],
      };
      bucket.eventIds.push(ev.id);
      bucket.specIds.push(h.state.specId);
      bucket.harnessIds.push(h.state.runId);
      bucket.worktreeIds.push(h.state.worktreeId);
      bucket.prov.push({ kind: 'harness-event', ref: ev.id });
      const c = contractsByHarness.get(h.state.runId);
      if (c) bucket.contractIds.push(c.id);
      harnessBuckets.set(h.state.workflow, bucket);
    }
  }
  for (const [flow, b] of harnessBuckets) {
    pushPattern({
      kind: 'recurring_harness_interruption',
      workflow: flow,
      target: 'harness',
      evidenceIds: b.eventIds,
      provenance: b.prov,
      specIds: b.specIds,
      harnessRunIds: b.harnessIds,
      contractIds: b.contractIds,
      worktreeIds: b.worktreeIds,
      recommendation:
        'Review referenced interruption events and checkpoints to isolate repeatable workflow/scope friction before updating instructions or tooling via human review.',
    });
  }

  // 3. Recurring quality invalidations per workflow.
  const invalidBuckets = new Map<
    string,
    { runIds: string[]; specIds: string[]; worktreeIds: string[]; prov: EvidenceRef[] }
  >();
  for (const run of selectedRuns) {
    if (run.invalidReason === null) continue;
    const spec = specsById.get(run.specId);
    if (!spec) continue;
    const bucket = invalidBuckets.get(spec.workflow) ?? {
      runIds: [],
      specIds: [],
      worktreeIds: [],
      prov: [],
    };
    bucket.runIds.push(run.id);
    bucket.specIds.push(spec.id);
    bucket.worktreeIds.push(run.worktreeId);
    bucket.prov.push({ kind: 'quality-run', ref: run.id });
    invalidBuckets.set(spec.workflow, bucket);
  }
  for (const [flow, b] of invalidBuckets) {
    pushPattern({
      kind: 'recurring_quality_invalidation',
      workflow: flow,
      target: 'snapshot-invalidation',
      evidenceIds: b.runIds,
      provenance: b.prov,
      specIds: b.specIds,
      harnessRunIds: [],
      contractIds: [],
      worktreeIds: b.worktreeIds,
      recommendation:
        'Check for concurrent edits or external indexers mutating worktrees during gate runs; capture a clean recovery runbook after human review.',
    });
  }

  // 4. Recurring Agent Control blockers per (workflow, blockerKind).
  const blockerBuckets = new Map<
    string,
    {
      workflow: string;
      blocker: string;
      contractIds: string[];
      specIds: string[];
      harnessIds: string[];
      worktreeIds: string[];
      prov: EvidenceRef[];
    }
  >();
  const blockerMap = input.controlBlockersByContract ?? {};
  for (const contract of selectedContracts) {
    const spec = specsById.get(contract.specId);
    const harness = harnessesById.get(contract.harnessId);
    if (!spec) continue;
    for (const blocker of blockerMap[contract.id] ?? []) {
      const key = `${spec.workflow}\0${blocker}`;
      const bucket = blockerBuckets.get(key) ?? {
        workflow: spec.workflow,
        blocker,
        contractIds: [],
        specIds: [],
        harnessIds: [],
        worktreeIds: [],
        prov: [],
      };
      bucket.contractIds.push(contract.id);
      bucket.specIds.push(spec.id);
      if (harness) bucket.harnessIds.push(harness.state.runId);
      bucket.worktreeIds.push(contract.worktreeId);
      bucket.prov.push({ kind: 'control-contract', ref: contract.id });
      blockerBuckets.set(key, bucket);
    }
  }
  for (const b of blockerBuckets.values()) {
    pushPattern({
      kind: 'recurring_control_blocker',
      workflow: b.workflow,
      target: b.blocker,
      evidenceIds: b.contractIds,
      provenance: b.prov,
      specIds: b.specIds,
      harnessRunIds: b.harnessIds,
      contractIds: b.contractIds,
      worktreeIds: b.worktreeIds,
      recommendation:
        'Investigate repeated Agent Control blockers for this workflow (scope overlap, missing usage reports, or policy denials). Document preventive checks without relaxing contracts.',
    });
  }

  // 5. Knowledge staleness linked to workflows (only non-private notes).
  const staleProjectNotes = projectNotes.filter(
    (n) => n.reviewStatus === 'stale' || n.reviewStatus === 'revoked'
  );
  if (staleProjectNotes.length > 0) {
    const workflows = [...new Set(selectedSpecs.map((s) => s.workflow))].sort();
    for (const flow of workflows) {
      const matching = staleProjectNotes.filter((n) => noteMatchesTerms(n, extractTerms(flow)));
      if (matching.length >= minOccurrences) {
        pushPattern({
          kind: 'recurring_knowledge_staleness',
          workflow: flow,
          target: 'knowledge-validity',
          evidenceIds: matching.map((n) => n.path),
          provenance: matching.map((n) => ({
            kind: 'knowledge-note',
            path: n.path,
            digest: n.sha256,
          })),
          specIds: selectedSpecs.filter((s) => s.workflow === flow).map((s) => s.id),
          harnessRunIds: [],
          contractIds: [],
          worktreeIds: [],
          recommendation:
            'Re-review stale or revoked knowledge notes linked to this workflow before relying on them in future tasks.',
        });
      }
    }
  }

  patterns.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      a.workflow.localeCompare(b.workflow) ||
      a.target.localeCompare(b.target)
  );

  // Quick run status check to keep TypeScript aware of runsById usage for metrics sanity.
  const validPassed = selectedRuns.filter((r) => r.invalidReason === null && allPassed(r)).length;
  let invalidEvidenceNotePaths: Set<string> | undefined;
  if (input.vaultInitialized && input.vaultId) {
    const audit = auditKnowledgeCorpus({
      projectId: options.projectId,
      vaultId: input.vaultId,
      now: options.now,
      notes: input.knowledgeNotes,
      privateNotesOmitted: input.privateNotesOmitted,
      specs: input.specs,
      runs: input.runs,
      histories: input.histories,
      contracts: input.contracts,
      repoFileDigests: input.repoFileDigests ?? new Map(),
    });
    invalidEvidenceNotePaths = new Set(audit.invalidEvidence.map((e) => e.path));
  }
  const metrics = computeIntelligenceMetrics(input, patterns, {
    workflow: options.workflow,
    validPassedRuns: validPassed,
    invalidatedRuns: selectedRuns.filter((r) => r.invalidReason !== null).length,
    totalRuns: selectedRuns.length,
    totalSpecs: selectedSpecs.length,
    runsById,
    invalidEvidenceNotePaths,
  });

  return {
    schemaVersion: 1 as const,
    asOf: options.now,
    projectId: options.projectId,
    workflow: options.workflow ?? null,
    minOccurrences,
    authority: 'none' as const,
    policyChanged: false as const,
    patterns,
    metrics,
    limitations: [...INTELLIGENCE_LIMITATIONS],
  };
}

export function computeIntelligenceMetrics(
  input: IntelligenceEvidenceInput,
  patterns: readonly IntelligencePattern[],
  context?: {
    workflow?: string;
    validPassedRuns?: number;
    invalidatedRuns?: number;
    totalRuns?: number;
    totalSpecs?: number;
    runsById?: Map<string, QualityRun>;
    invalidEvidenceNotePaths?: ReadonlySet<string>;
  }
) {
  const projectNotes = input.knowledgeNotes.filter((n) => n.visibility === 'project');
  const approvedNotes = projectNotes.filter((n) => n.reviewStatus === 'approved');
  const staleNotes = projectNotes.filter((n) => n.reviewStatus === 'stale');
  const revokedNotes = projectNotes.filter((n) => n.reviewStatus === 'revoked');
  const unreviewedNotes = projectNotes.filter((n) => n.reviewStatus === 'unreviewed');
  const pendingProposals = projectNotes.filter(
    (n) => n.isProposal && n.reviewStatus !== 'approved'
  );
  const workflowsWithEvidence = [
    ...new Set(
      input.specs
        .filter((s) => context?.workflow === undefined || s.workflow === context.workflow)
        .map((s) => s.workflow)
    ),
  ].sort();
  const workflowsWithApprovedKnowledge = workflowsWithEvidence.filter((flow) => {
    const terms = extractTerms(flow);
    return approvedNotes.some((n) => noteMatchesTerms(n, terms));
  });

  const byKind: Record<IntelligencePatternKind, number> = {
    recurring_gate_failure: 0,
    recurring_harness_interruption: 0,
    recurring_quality_invalidation: 0,
    recurring_control_blocker: 0,
    recurring_knowledge_staleness: 0,
  };
  for (const p of patterns) byKind[p.kind]++;

  const approvedPaths = new Set(approvedNotes.map((n) => n.path));
  const approvedPromotions = input.promotions.filter((p) => approvedPaths.has(p.path)).length;
  const notesWithInvalidEvidence = context?.invalidEvidenceNotePaths?.size ?? 0;
  const reviewedPool = approvedNotes.length + staleNotes.length + revokedNotes.length;
  const obsoleteCount = staleNotes.length + revokedNotes.length;

  return {
    recurrence: {
      totalPatterns: patterns.length,
      byKind,
      totalPromotions: input.promotions.length,
      approvedPromotions,
    },
    coverage: {
      vaultInitialized: input.vaultInitialized,
      totalProjectNotes: projectNotes.length,
      privateNotesOmitted: input.privateNotesOmitted,
      approvedNotes: approvedNotes.length,
      unreviewedNotes: unreviewedNotes.length,
      pendingProposals: pendingProposals.length,
      workflowsWithEvidence: workflowsWithEvidence.length,
      workflowsWithApprovedKnowledge: workflowsWithApprovedKnowledge.length,
      workflowCoverageRatio: roundRatio(
        workflowsWithApprovedKnowledge.length,
        workflowsWithEvidence.length
      ),
    },
    obsolescence: {
      staleNotes: staleNotes.length,
      revokedNotes: revokedNotes.length,
      notesWithInvalidEvidence,
      stalenessRatio: roundRatio(staleNotes.length, reviewedPool),
      obsolescenceRatio: roundRatio(obsoleteCount, reviewedPool),
    },
    evidence: {
      specifications: context?.totalSpecs ?? input.specs.length,
      qualityRuns: context?.totalRuns ?? input.runs.length,
      validPassedRuns:
        context?.validPassedRuns ??
        input.runs.filter((r) => r.invalidReason === null && allPassed(r)).length,
      invalidatedRuns:
        context?.invalidatedRuns ?? input.runs.filter((r) => r.invalidReason !== null).length,
      harnessRuns: input.histories.length,
      contracts: input.contracts.length,
    },
  };
}

export function buildPromotionProposalDraft(input: {
  pattern: IntelligencePattern;
  id?: string;
  type?: KnowledgeNoteType;
  author?: string;
  authorRole?: 'agent' | 'human';
}): KnowledgeProposalDraft {
  const { pattern } = input;
  const id = input.id
    ? identifier(input.id)
    : identifier(`intel-${pattern.patternId.slice(0, 12)}`);
  const type = input.type ?? 'lesson';
  const author = input.author ? label(input.author, 128) : 'agent:kyncode-intelligence';
  const authorRole = input.authorRole ?? 'agent';
  const title = shortText(
    `${pattern.workflow}: ${pattern.kind.replaceAll('_', ' ')} (${pattern.target})`.slice(0, 160),
    160
  );
  const summary = shortText(
    `Recorrência detectada (${pattern.occurrences} ocorrências) em ${pattern.workflow}/${pattern.target}; revisar evidências antes de promover.`,
    400
  );
  const bodyLines = [
    `# ${title}`,
    '',
    '## Evidências correlacionadas',
    '',
    `- Tipo de padrão: \`${pattern.kind}\``,
    `- Workflow: \`${pattern.workflow}\``,
    `- Alvo: \`${pattern.target}\``,
    `- Ocorrências independentes: ${pattern.occurrences}`,
    `- Digest das evidências: \`${pattern.evidenceDigest}\``,
    '',
    '### IDs de evidência',
    ...pattern.evidenceIds.map((eid) => `- \`${eid}\``),
    '',
    '## Ação recomendada para revisão humana',
    '',
    pattern.recommendation,
    '',
    '## Limitações',
    '',
    '- Proposta gerada deterministicamente a partir de recibos históricos; não é causa-raiz comprovada.',
    '- Não altera `.kyncode/governance.md` nem autoriza comandos automaticamente.',
    '- Exige revisão humana independente assinada via Ed25519 antes de ser usada como conhecimento aprovado.',
    '',
  ];
  const tags = [
    'intelligence',
    pattern.kind.replaceAll('_', '-'),
    pattern.workflow.toLowerCase().slice(0, 48),
  ];
  const provenance: KnowledgeProvenance[] = pattern.provenance.slice(0, 20).map((p) => ({
    kind: p.kind,
    ...(p.ref !== undefined ? { ref: p.ref } : {}),
    ...(p.path !== undefined ? { path: p.path } : {}),
    ...(p.digest !== undefined ? { digest: p.digest } : {}),
  }));
  return {
    id,
    type,
    title,
    visibility: 'project',
    author,
    authorRole,
    summary,
    body: bodyLines.join('\n'),
    tags,
    provenance,
  };
}

export function auditKnowledgeCorpus(input: {
  projectId: string;
  vaultId: string;
  now: string;
  notes: readonly IntelligenceKnowledgeNoteMeta[];
  privateNotesOmitted: number;
  specs: readonly Specification[];
  runs: readonly QualityRun[];
  histories: readonly HarnessEvent[][];
  contracts: readonly Contract[];
  repoFileDigests: ReadonlyMap<string, string | null>;
}) {
  instant(input.now);
  const specIds = new Set(input.specs.map((s) => s.id));
  const runsById = new Map(input.runs.map((r) => [r.id, r]));
  const harnessRunIds = new Set<string>();
  const harnessEventIds = new Set<string>();
  for (const events of input.histories) {
    if (events.length === 0) continue;
    harnessRunIds.add(replay(events).runId);
    for (const ev of events) harnessEventIds.add(ev.id);
  }
  const contractIds = new Set(input.contracts.map((c) => c.id));
  const projectNotes = input.notes.filter((n) => n.visibility === 'project');
  const noteByPath = new Map(projectNotes.map((n) => [n.path, n]));

  const invalidEvidence: Array<{
    path: string;
    reason: string;
    ref?: string;
    provenancePath?: string;
  }> = [];
  const invalidPaths = new Set<string>();
  const reviewNeeded: Array<{
    path: string;
    priority: 'high' | 'medium' | 'low';
    reasons: string[];
  }> = [];

  for (const note of projectNotes) {
    const reasons: string[] = [];
    if (note.reviewStatus === 'stale') reasons.push('stale_approval');
    if (note.reviewStatus === 'revoked') reasons.push('revoked_approval');
    if (note.reviewStatus === 'unreviewed') reasons.push('unreviewed');
    if (note.declaredStatus === 'accepted' && note.reviewStatus !== 'approved') {
      reasons.push('declared_accepted_without_receipt');
    }
    if (note.isProposal && note.reviewStatus !== 'approved') {
      reasons.push('pending_proposal');
    }

    for (const prov of note.provenance) {
      if (prov.kind === 'quality-run' && prov.ref) {
        const run = runsById.get(prov.ref);
        if (!run) {
          invalidEvidence.push({ path: note.path, reason: 'missing_quality_run', ref: prov.ref });
          invalidPaths.add(note.path);
          reasons.push('missing_quality_run');
        } else if (run.invalidReason !== null) {
          invalidEvidence.push({
            path: note.path,
            reason: 'invalidated_quality_run',
            ref: prov.ref,
          });
          invalidPaths.add(note.path);
          reasons.push('invalidated_quality_run');
        }
      } else if (prov.kind === 'spec' && prov.ref && !specIds.has(prov.ref)) {
        invalidEvidence.push({ path: note.path, reason: 'missing_spec', ref: prov.ref });
        invalidPaths.add(note.path);
        reasons.push('missing_spec');
      } else if (prov.kind === 'harness-run' && prov.ref && !harnessRunIds.has(prov.ref)) {
        invalidEvidence.push({ path: note.path, reason: 'missing_harness_run', ref: prov.ref });
        invalidPaths.add(note.path);
        reasons.push('missing_harness_run');
      } else if (prov.kind === 'harness-event' && prov.ref && !harnessEventIds.has(prov.ref)) {
        invalidEvidence.push({ path: note.path, reason: 'missing_harness_event', ref: prov.ref });
        invalidPaths.add(note.path);
        reasons.push('missing_harness_event');
      } else if (prov.kind === 'control-contract' && prov.ref && !contractIds.has(prov.ref)) {
        invalidEvidence.push({
          path: note.path,
          reason: 'missing_control_contract',
          ref: prov.ref,
        });
        invalidPaths.add(note.path);
        reasons.push('missing_control_contract');
      } else if (prov.kind === 'knowledge-note' && prov.path) {
        const target = noteByPath.get(prov.path);
        if (!target) {
          invalidEvidence.push({
            path: note.path,
            reason: 'missing_referenced_note',
            provenancePath: prov.path,
          });
          invalidPaths.add(note.path);
          reasons.push('missing_referenced_note');
        } else if (prov.digest && target.sha256 !== prov.digest) {
          invalidEvidence.push({
            path: note.path,
            reason: 'changed_referenced_note_digest',
            provenancePath: prov.path,
          });
          invalidPaths.add(note.path);
          reasons.push('changed_referenced_note_digest');
        }
      } else if (prov.path && input.repoFileDigests.has(prov.path)) {
        const actualDigest = input.repoFileDigests.get(prov.path);
        if (actualDigest === null) {
          invalidEvidence.push({
            path: note.path,
            reason: 'missing_repo_file',
            provenancePath: prov.path,
          });
          invalidPaths.add(note.path);
          reasons.push('missing_repo_file');
        } else if (prov.digest && actualDigest !== prov.digest) {
          invalidEvidence.push({
            path: note.path,
            reason: 'changed_provenance_digest',
            provenancePath: prov.path,
          });
          invalidPaths.add(note.path);
          reasons.push('changed_provenance_digest');
        }
      }
    }

    if (reasons.length > 0) {
      const uniqueReasons = [...new Set(reasons)].sort();
      const priority: 'high' | 'medium' | 'low' =
        uniqueReasons.includes('stale_approval') ||
        (note.reviewStatus === 'approved' && invalidPaths.has(note.path))
          ? 'high'
          : uniqueReasons.includes('revoked_approval') ||
              uniqueReasons.includes('declared_accepted_without_receipt') ||
              invalidPaths.has(note.path)
            ? 'medium'
            : 'low';
      reviewNeeded.push({ path: note.path, priority, reasons: uniqueReasons });
    }
  }

  const priorityOrder = { high: 0, medium: 1, low: 2 } as const;
  reviewNeeded.sort(
    (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.path.localeCompare(b.path)
  );

  const staleNotes = projectNotes
    .filter((n) => n.reviewStatus === 'stale')
    .map((n) => n.path)
    .sort();
  const revokedNotes = projectNotes
    .filter((n) => n.reviewStatus === 'revoked')
    .map((n) => n.path)
    .sort();
  const unreviewedNotes = projectNotes
    .filter((n) => n.reviewStatus === 'unreviewed')
    .map((n) => n.path)
    .sort();
  const declaredAcceptedWithoutReceipt = projectNotes
    .filter((n) => n.declaredStatus === 'accepted' && n.reviewStatus !== 'approved')
    .map((n) => n.path)
    .sort();
  const pendingProposals = projectNotes
    .filter((n) => n.isProposal && n.reviewStatus !== 'approved')
    .map((n) => n.path)
    .sort();
  const approvedCount = projectNotes.filter((n) => n.reviewStatus === 'approved').length;
  const reviewedPool = approvedCount + staleNotes.length + revokedNotes.length;

  return {
    schemaVersion: 1 as const,
    auditedAt: input.now,
    projectId: input.projectId,
    vaultId: input.vaultId,
    authority: 'none' as const,
    policyChanged: false as const,
    notesMutated: false as const,
    summary: {
      totalProjectNotes: projectNotes.length,
      privateNotesOmitted: input.privateNotesOmitted,
      approved: approvedCount,
      stale: staleNotes.length,
      revoked: revokedNotes.length,
      unreviewed: unreviewedNotes.length,
      pendingProposals: pendingProposals.length,
      invalidEvidenceCount: invalidEvidence.length,
      stalenessRatio: roundRatio(staleNotes.length, reviewedPool),
      obsolescenceRatio: roundRatio(staleNotes.length + revokedNotes.length, reviewedPool),
    },
    staleNotes,
    revokedNotes,
    unreviewedNotes,
    declaredAcceptedWithoutReceipt,
    pendingProposals,
    invalidEvidence,
    reviewNeeded,
    limitations: [...INTELLIGENCE_LIMITATIONS],
  };
}

export function buildPreventiveAdvice(input: {
  projectId: string;
  now: string;
  task: string;
  workflow?: string;
  patterns: readonly IntelligencePattern[];
  notes: readonly IntelligenceKnowledgeNoteMeta[];
  privateNotesOmitted: number;
  maxResults?: number;
  maxChars?: number;
}) {
  instant(input.now);
  if (
    typeof input.task !== 'string' ||
    !input.task.trim() ||
    extractTerms(input.task).length === 0
  ) {
    throw new Error('Provide a preventive advice --task with searchable terms.');
  }
  const maxResults = integer(input.maxResults ?? 5, 1, 10);
  const maxChars = integer(
    input.maxChars ?? KNOWLEDGE_LIMITS.defaultOutputChars,
    200,
    KNOWLEDGE_LIMITS.maxOutputChars
  );
  const taskTerms = extractTerms(input.task);

  const projectNotes = input.notes.filter((n) => n.visibility === 'project');
  const approvedDocs: ContextDocument[] = [];
  const metaByPath = new Map<string, IntelligenceKnowledgeNoteMeta>();
  for (const note of projectNotes) {
    if (note.reviewStatus !== 'approved' || note.content === undefined) continue;
    metaByPath.set(note.path, note);
    approvedDocs.push({ path: note.path, content: note.content, sha256: note.sha256 });
  }

  const index = buildIndex(approvedDocs);
  const ranked = rankPassages(index, input.task);
  const matchingStaleWarnings = projectNotes
    .filter(
      (n) =>
        (n.reviewStatus === 'stale' || n.reviewStatus === 'revoked') &&
        noteMatchesTerms(n, taskTerms)
    )
    .map((n) => ({
      path: n.path,
      title: n.title,
      reviewStatus: n.reviewStatus,
      warning: 'Note is stale or revoked; do not rely on it without renewed human Ed25519 review.',
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const matchingPatterns = input.patterns
    .filter((p) => {
      if (input.workflow !== undefined && p.workflow === input.workflow) return true;
      const pTerms = extractTerms(`${p.workflow} ${p.target} ${p.kind.replaceAll('_', ' ')}`);
      const pSet = new Set(pTerms);
      return taskTerms.some((t) => pSet.has(t));
    })
    .slice(0, maxResults)
    .map((p) => ({
      patternId: p.patternId,
      kind: p.kind,
      workflow: p.workflow,
      target: p.target,
      occurrences: p.occurrences,
      promoted: p.promoted,
      recommendation: p.recommendation,
      relatedApprovedNotes: p.correlated.relatedApprovedNotes,
    }));

  const baseEnvelope = {
    schemaVersion: 1 as const,
    generatedAt: input.now,
    projectId: input.projectId,
    workflow: input.workflow ?? null,
    task: shortText(input.task, 400),
    authority: 'none' as const,
    untrustedData: true as const,
    policyChanged: false as const,
    notice: KNOWLEDGE_NOTICE,
    privateNotesOmitted: input.privateNotesOmitted,
    recurringWarnings: matchingPatterns,
    staleWarnings: matchingStaleWarnings,
    limitations: [...INTELLIGENCE_LIMITATIONS],
  };

  type ApprovedAdvice = {
    path: string;
    noteId: string;
    title: string;
    type: KnowledgeNoteType;
    reviewStatus: 'approved';
    reviewReceiptId: string | null;
    sha256: string;
    startLine: number;
    endLine: number;
    score: number;
    matchedTerms: string[];
    provenance: KnowledgeProvenance[];
    excerpt: string;
  };

  const buildPayload = (items: ApprovedAdvice[], budgetOmitted: number) => {
    let responseChars = 0;
    let payload = {
      ...baseEnvelope,
      approvedGuidance: items,
      omitted: {
        budget: budgetOmitted,
        irrelevantApproved: index.length - ranked.length,
        private: input.privateNotesOmitted,
      },
      budget: {
        maxChars,
        responseChars,
        budgetScope: 'full-json-response' as const,
      },
    };
    for (let i = 0; i < 4; i++) {
      const len = JSON.stringify(payload, null, 2).length;
      if (len === responseChars) break;
      responseChars = len;
      payload = {
        ...baseEnvelope,
        approvedGuidance: items,
        omitted: {
          budget: budgetOmitted,
          irrelevantApproved: index.length - ranked.length,
          private: input.privateNotesOmitted,
        },
        budget: {
          maxChars,
          responseChars,
          budgetScope: 'full-json-response' as const,
        },
      };
    }
    return { payload, length: JSON.stringify(payload, null, 2).length };
  };

  const empty = buildPayload([], 0);
  if (empty.length > maxChars) {
    throw new Error(
      'Preventive advice budget (maxChars) cannot fit mandatory response metadata; increase --max-chars.'
    );
  }

  const chosen: ApprovedAdvice[] = [];
  let budgetOmitted = 0;
  for (const cand of ranked.slice(0, maxResults)) {
    const meta = metaByPath.get(cand.path)!;
    const item: ApprovedAdvice = {
      path: cand.path,
      noteId: meta.noteId,
      title: meta.title,
      type: meta.type,
      reviewStatus: 'approved',
      reviewReceiptId: meta.reviewReceiptId,
      sha256: cand.sha256,
      startLine: cand.startLine,
      endLine: cand.endLine,
      score: cand.score,
      matchedTerms: cand.matchedTerms,
      provenance: meta.provenance,
      excerpt: cand.content,
    };
    const trial = buildPayload([...chosen, item], budgetOmitted);
    if (trial.length > maxChars) {
      budgetOmitted++;
      continue;
    }
    chosen.push(item);
  }

  return buildPayload(chosen, budgetOmitted).payload;
}
