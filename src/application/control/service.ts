import type { HarnessService } from '../harness/service.js';
import type { QualityService, RecordStore, QualityScope } from '../quality/service.js';
import { validateId } from '../../domain/memory/checkpoint.js';
import { digest, integer, shortText } from '../../domain/shared/record-validation.js';
import {
  budgetState,
  decide,
  overlaps,
  needsDesignReview,
  validateAction,
  validateContract,
  validateDesignChecklist,
  validateEvidence,
  validatePolicy,
  type Contract,
  type Evidence,
  type Finding,
} from '../../domain/control/model.js';

export interface ControlWorkspace {
  baseline(): Promise<{ baseline: string; branch: string; snapshot: string }>;
  inspect(contract: Contract): Promise<{ snapshot: string; paths: string[]; findings: Finding[] }>;
  snapshot(): Promise<string>;
  targetSafe(path: string): Promise<boolean>;
  assertBaseline(contract: Contract): Promise<void>;
}
export class ControlService {
  constructor(
    private readonly contracts: RecordStore<Contract>,
    private readonly evidence: RecordStore<Evidence>,
    private readonly scope: QualityScope,
    private readonly workspace: ControlWorkspace,
    private readonly harness: Pick<HarnessService, 'list' | 'status'>,
    private readonly quality: Pick<QualityService, 'status' | 'auditHistory'>,
    private readonly hash: (value: unknown) => string,
    private readonly id: (namespace: string, key: unknown) => string,
    private readonly now: () => string
  ) {}
  async list() {
    const records = (await this.contracts.list()).map(validateContract);
    if (
      records.some(
        (c) => c.projectId !== this.scope.projectId || c.id !== this.id('contract', c.harnessId)
      )
    )
      throw new Error('Invalid contract identity or scope.');
    return records;
  }
  async forHarness(id: string) {
    validateId(id);
    return (await this.list()).find((c) => c.harnessId === id);
  }
  async auditHistory() {
    return {
      contracts: await this.list(),
      evidence: (await this.evidence.list()).map(validateEvidence),
    };
  }
  private async load(id: string) {
    validateId(id);
    const contract = (await this.list()).find((c) => c.id === id);
    if (!contract) throw new Error('Contract not found.');
    if (contract.worktreeId !== this.scope.worktreeId)
      throw new Error('Contract belongs to another worktree.');
    const run = await this.harness.status(contract.harnessId);
    if (
      run.specId !== contract.specId ||
      run.worktreeId !== contract.worktreeId ||
      run.projectId !== contract.projectId
    )
      throw new Error('Contract/harness identity mismatch.');
    const evidence = (await this.evidence.list())
      .map(validateEvidence)
      .filter((e) => e.contractId === id);
    const reports = evidence
      .filter((e) => e.kind === 'usage')
      .sort((a, b) => a.attempt - b.attempt || a.sequence - b.sequence);
    const last = new Map<number, (typeof reports)[number]>();
    for (const r of reports) {
      const previous = last.get(r.attempt);
      if (
        r.attempt > run.attempt ||
        r.sequence !== (previous?.sequence ?? 0) + 1 ||
        r.id !== this.id('usage', [id, r.attempt, r.sequence]) ||
        (previous && (r.tokens < previous.tokens || r.costMicros < previous.costMicros))
      )
        throw new Error('Invalid cumulative usage history.');
      last.set(r.attempt, r);
    }
    for (const e of evidence)
      if (
        e.kind !== 'usage' &&
        (e.attempt > run.attempt || e.id !== this.id(e.kind, [id, e.attempt, e.digest]))
      )
        throw new Error('Invalid approval receipt identity.');
    const budget = budgetState(contract.policy, run.attempt, reports);
    return { contract, run, evidence, reports, budget };
  }
  async create(harnessId: string, input: unknown) {
    const policy = validatePolicy(input);
    const run = await this.harness.status(harnessId);
    if (
      run.effectiveStatus !== 'running' ||
      run.worktreeId !== this.scope.worktreeId ||
      run.attempt !== 1
    )
      throw new Error('Bind a contract in the owning worktree during the first running attempt.');
    const baseline = await this.workspace.baseline();
    if (baseline.snapshot !== run.attemptSnapshot)
      throw new Error('Workspace changed since harness start. Start a new clean attempt.');
    const contract = validateContract({
      id: this.id('contract', harnessId),
      harnessId,
      specId: run.specId,
      ...this.scope,
      baseline: baseline.baseline,
      branch: baseline.branch,
      createdAt: this.now(),
      policy,
    });
    await this.contracts.append(contract);
    return contract;
  }
  private async conflicts(contract: Contract) {
    const runs = await this.harness.list();
    return (await this.list())
      .filter(
        (other) =>
          other.id !== contract.id &&
          runs.some(
            (r) =>
              r.runId === other.harnessId && !['completed', 'cancelled'].includes(r.effectiveStatus)
          ) &&
          contract.policy.writes.some((a) => other.policy.writes.some((b) => overlaps(a, b)))
      )
      .map((other) => ({ contractId: other.id, worktreeId: other.worktreeId }))
      .sort((a, b) => a.contractId.localeCompare(b.contractId));
  }
  async check(id: string, input: unknown) {
    const action = validateAction(input);
    const { contract, run, evidence, budget } = await this.load(id);
    await this.workspace.assertBaseline(contract);
    let verdict = decide(contract.policy, action);
    const reasons: string[] = [];
    if (verdict === 'deny') reasons.push('policy_denied');
    if (run.effectiveStatus !== 'running') reasons.push('harness_not_running');
    if (budget.exhausted) reasons.push('budget_exhausted');
    if (budget.tracked && budget.missing.some((a) => a < run.attempt))
      reasons.push('missing_prior_usage');
    if (action.kind === 'write' && (await this.conflicts(contract)).length)
      reasons.push('overlapping_write_scope');
    if (
      (action.kind === 'read' || action.kind === 'write') &&
      !(await this.workspace.targetSafe(action.target))
    )
      reasons.push('unsafe_or_ignored_target');
    if (reasons.length) verdict = 'deny';
    const snapshot = await this.workspace.snapshot();
    const approvalDigest = this.hash(['action', contract, run.attempt, snapshot, action]);
    const approved =
      verdict === 'review' &&
      evidence.some(
        (e) => e.kind === 'action' && e.attempt === run.attempt && e.digest === approvalDigest
      );
    return {
      contractId: id,
      attempt: run.attempt,
      verdict: approved ? ('allow' as const) : verdict,
      requiresApproval: verdict === 'review' && !approved,
      reasons,
      approvalDigest,
      approved,
      snapshot,
      budget,
      execution: 'not_performed' as const,
    };
  }
  async approveAction(id: string, input: unknown, expected: string, note: string) {
    const result = await this.check(id, input);
    if (result.verdict !== 'review' || result.approvalDigest !== digest(expected))
      throw new Error('Action review is unavailable or stale.');
    return this.recordApproval(id, result.attempt, 'action', expected, note);
  }
  private async recordApproval(
    id: string,
    attempt: number,
    kind: 'action' | 'delivery' | 'design',
    expected: string,
    note: string,
    checklist?: unknown
  ) {
    const e = validateEvidence({
      id: this.id(kind, [id, attempt, expected]),
      contractId: id,
      attempt,
      kind,
      digest: expected,
      note: shortText(note, 500),
      ...(kind === 'design' ? { checklist: validateDesignChecklist(checklist) } : {}),
      at: this.now(),
    });
    await this.evidence.append(e);
    return e;
  }
  async usage(id: string, tokens: number, costMicros: number, reportedAttempt?: number) {
    const { run, reports } = await this.load(id);
    if (['completed', 'cancelled'].includes(run.effectiveStatus))
      throw new Error('Terminal contract cannot receive usage.');
    const attempt =
      reportedAttempt === undefined ? run.attempt : integer(reportedAttempt, 1, run.attempt);
    const previous = reports.filter((e) => e.attempt === attempt).at(-1);
    integer(tokens, 0, 1_000_000_000_000);
    integer(costMicros, 0, 1_000_000_000_000);
    if (previous && (tokens < previous.tokens || costMicros < previous.costMicros))
      throw new Error('Usage must be cumulative and nondecreasing.');
    const sequence = (previous?.sequence ?? 0) + 1;
    const receipt = validateEvidence({
      id: this.id('usage', [id, attempt, sequence]),
      contractId: id,
      attempt,
      kind: 'usage',
      sequence,
      tokens,
      costMicros,
      at: this.now(),
    });
    await this.evidence.append(receipt);
    return receipt;
  }
  async audit(id: string) {
    const { contract, run, evidence, budget } = await this.load(id);
    const scan = await this.workspace.inspect(contract);
    const conflicts = await this.conflicts(contract);
    const quality = await this.quality.status(contract.specId);
    if ((await this.workspace.snapshot()) !== scan.snapshot)
      throw new Error('Workspace changed during contract audit; retry.');
    const reviewDigest = this.hash([
      'delivery',
      contract,
      run.attempt,
      scan.snapshot,
      quality.run?.id ?? null,
      quality.completion?.id ?? null,
      budget,
      conflicts,
      scan.findings,
    ]);
    const reviewed = evidence.some(
      (e) => e.kind === 'delivery' && e.attempt === run.attempt && e.digest === reviewDigest
    );
    const designReviewed = evidence.some(
      (e) => e.kind === 'design' && e.attempt === run.attempt && e.digest === reviewDigest
    );
    const blockers: string[] = [];
    if (run.effectiveStatus !== 'running') blockers.push('harness_not_running');
    if (scan.findings.length) blockers.push('scope_or_security_findings');
    if (conflicts.length) blockers.push('overlapping_active_write_scope');
    if (budget.exceeded) blockers.push('budget_exceeded');
    if (budget.tracked && budget.missing.length) blockers.push('missing_usage_reports');
    if (
      quality.state !== 'done' ||
      quality.run?.worktreeId !== contract.worktreeId ||
      quality.run.finishedAt < run.attemptStartedAt ||
      !quality.completion ||
      quality.completion.worktreeId !== contract.worktreeId ||
      quality.completion.createdAt < run.attemptStartedAt
    )
      blockers.push('current_completed_spec_required');
    const reviewBlockers = [...blockers];
    if (!reviewed) blockers.push('delivery_review_required');
    const designRequired = needsDesignReview(contract.policy, scan.paths);
    if (designRequired && !designReviewed) blockers.push('design_review_required');
    return {
      contractId: id,
      harnessId: run.runId,
      attempt: run.attempt,
      snapshot: scan.snapshot,
      changedPaths: scan.paths,
      findings: scan.findings,
      conflicts,
      budget,
      quality: {
        state: quality.state,
        runId: quality.run?.id ?? null,
        completionId: quality.completion?.id ?? null,
      },
      reviewDigest,
      reviewed,
      designReviewed,
      designRequired,
      reviewBlockers,
      blockers,
      ready: blockers.length === 0,
    };
  }
  async review(
    id: string,
    kind: 'delivery' | 'design',
    expected: string,
    note: string,
    checklist?: unknown
  ) {
    if (kind !== 'delivery' && kind !== 'design')
      throw new Error('Review kind must be delivery or design.');
    const audit = await this.audit(id);
    if (audit.reviewBlockers.length || audit.reviewDigest !== digest(expected))
      throw new Error('Review is stale or blocked: ' + audit.reviewBlockers.join(', '));
    return this.recordApproval(id, audit.attempt, kind, expected, note, checklist);
  }
  async requireFinish(harnessId: string, qualityRunId: string) {
    const contract = await this.forHarness(harnessId);
    if (!contract) return;
    const audit = await this.audit(contract.id);
    if (!audit.ready || audit.quality.runId !== qualityRunId)
      throw new Error(
        'Contract blocks harness completion: ' +
          (audit.blockers.join(', ') || 'quality run mismatch')
      );
  }
  async history(id: string) {
    const { contract, run, evidence, budget } = await this.load(id);
    return {
      contract,
      harness: {
        id: run.runId,
        status: run.effectiveStatus,
        attempt: run.attempt,
        evidenceState: run.evidenceState,
      },
      budget,
      evidence: evidence.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)),
    };
  }
  async report() {
    const quality = await this.quality.auditHistory();
    const runs = await this.harness.list();
    const evidence = (await this.evidence.list()).map(validateEvidence);
    const records = await this.list();
    const contracts = await Promise.all(
      records.map(async (c) => {
        const run = runs.find((r) => r.runId === c.harnessId);
        const items = evidence.filter((e) => e.contractId === c.id);
        const usage = budgetState(
          c.policy,
          run?.attempt ?? 0,
          items.filter((e) => e.kind === 'usage').sort((a, b) => a.sequence - b.sequence)
        );
        let audit: Awaited<ReturnType<ControlService['audit']>> | null = null;
        let auditUnavailable = false;
        if (c.worktreeId === this.scope.worktreeId && run?.effectiveStatus === 'running') {
          try {
            audit = await this.audit(c.id);
          } catch {
            auditUnavailable = true;
          }
        }
        return {
          id: c.id,
          harnessId: c.harnessId,
          specId: c.specId,
          agent: run?.agent ?? null,
          worktreeId: c.worktreeId,
          status: run?.effectiveStatus ?? 'unavailable',
          attempt: run?.attempt ?? null,
          usage,
          conflicts: await this.conflicts(c),
          approvals: items.filter((e) => e.kind !== 'usage').length,
          evidenceState:
            run?.status === 'completed'
              ? (await this.harness.status(c.harnessId)).evidenceState
              : 'not_completed',
          audit,
          auditUnavailable,
        };
      })
    );
    return {
      generatedAt: this.now(),
      projectId: this.scope.projectId,
      worktreeId: this.scope.worktreeId,
      total: contracts.length,
      harnessRuns: runs.length,
      qualityHistory: {
        specifications: quality.specs.length,
        runs: quality.runs.length,
        completions: quality.completions.length,
      },
      contracts,
    };
  }
}
