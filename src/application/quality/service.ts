import { validateId, validateWorkflow } from '../../domain/memory/checkpoint.js';
import {
  type Specification,
  type QualityRun,
  type Completion,
  type Gate,
  type GateResult,
  validateSpecDraft,
  validateSpecification,
  validateQualityConfig,
  validateRun,
  validateCompletion,
  validateGateResult,
  covers,
  allPassed,
} from '../../domain/quality/model.js';

export interface RecordStore<T> {
  list(): Promise<T[]>;
  append(record: T): Promise<void>;
}
export interface QualityWorkspace {
  readConfig(): Promise<unknown>;
  snapshot(): Promise<string>;
  runGate(gate: Gate): Promise<GateResult>;
}
export interface QualityStores {
  specs: RecordStore<Specification>;
  runs: RecordStore<QualityRun>;
  completions: RecordStore<Completion>;
}
export interface QualityScope {
  projectId: string;
  worktreeId: string;
}

export class QualityService {
  constructor(
    private readonly stores: QualityStores,
    private readonly scope: QualityScope,
    private readonly workspace: QualityWorkspace,
    private readonly hash: (value: unknown) => string,
    private readonly newId: () => string,
    private readonly now: () => string
  ) {}

  private async scoped<T extends { id: string; projectId: string }>(
    store: RecordStore<T>,
    validate: (v: unknown) => T
  ): Promise<T[]> {
    const records = (await store.list()).map(validate);
    if (
      new Set(records.map((r) => r.id)).size !== records.length ||
      records.some((r) => r.projectId !== this.scope.projectId)
    )
      throw new Error('Invalid quality record identity or project scope.');
    return records;
  }
  /** Historical evidence only; never claim current approval from this read. */
  async auditHistory() {
    const specs = await this.scoped(this.stores.specs, validateSpecification);
    const runs = await this.scoped(this.stores.runs, validateRun);
    const completions = await this.scoped(this.stores.completions, validateCompletion);
    return { specs, runs, completions };
  }
  async list(workflow?: string) {
    if (workflow !== undefined) validateWorkflow(workflow);
    return (await this.scoped(this.stores.specs, validateSpecification)).filter(
      (s) => workflow === undefined || s.workflow === workflow
    );
  }
  async show(id: string) {
    validateId(id, 'spec ID');
    const spec = (await this.list()).find((s) => s.id === id);
    if (!spec) throw new Error('Specification not found in this project.');
    return spec;
  }
  async create(input: unknown) {
    const spec = validateSpecification({
      schemaVersion: 1,
      id: this.newId(),
      projectId: this.scope.projectId,
      createdAt: this.now(),
      ...validateSpecDraft(input),
    });
    await this.stores.specs.append(spec);
    return spec;
  }
  async plan(id: string) {
    const spec = await this.show(id);
    const config = validateQualityConfig(await this.workspace.readConfig());
    covers(spec, config);
    const specDigest = this.hash(spec),
      configDigest = this.hash(config),
      snapshot = await this.workspace.snapshot();
    const approvalDigest = this.hash({
      specDigest,
      configDigest,
      snapshot,
      worktreeId: this.scope.worktreeId,
    });
    return {
      spec,
      config,
      specDigest,
      configDigest,
      snapshot,
      approvalDigest,
      worktreeId: this.scope.worktreeId,
    };
  }
  async run(id: string, approvalDigest: string) {
    const plan = await this.plan(id);
    if (approvalDigest !== plan.approvalDigest)
      throw new Error('Plan approval digest mismatch; review kyn quality plan again.');
    const results: GateResult[] = [];
    let after: string | null = plan.snapshot,
      invalidReason: QualityRun['invalidReason'] = null;
    for (const gate of plan.config.gates) {
      const result = validateGateResult(await this.workspace.runGate(gate));
      if (result.gateId !== gate.id) throw new Error('Unexpected gate result identity.');
      results.push(result);
      try {
        after = await this.workspace.snapshot();
      } catch {
        after = null;
        invalidReason = 'snapshot_unavailable';
        break;
      }
      if (after !== plan.snapshot) {
        invalidReason = 'workspace_changed';
        break;
      }
      // All gates are required; after failure, retain the partial evidence and do not run more commands.
      if (result.status !== 'passed') break;
    }
    const record = validateRun({
      schemaVersion: 1,
      id: this.newId(),
      specId: id,
      ...this.scope,
      specDigest: plan.specDigest,
      configDigest: plan.configDigest,
      before: plan.snapshot,
      after,
      gateIds: plan.config.gates.map((g) => g.id),
      results,
      invalidReason,
      finishedAt: this.now(),
    });
    await this.stores.runs.append(record);
    return record;
  }
  async history(id: string) {
    await this.show(id);
    return (await this.scoped(this.stores.runs, validateRun))
      .filter((r) => r.specId === id)
      .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt) || a.id.localeCompare(b.id));
  }
  private matches(run: QualityRun, plan: Awaited<ReturnType<QualityService['plan']>>): boolean {
    return (
      run.worktreeId === this.scope.worktreeId &&
      run.specDigest === plan.specDigest &&
      run.configDigest === plan.configDigest &&
      run.before === plan.snapshot &&
      JSON.stringify(run.gateIds) === JSON.stringify(plan.config.gates.map((g) => g.id))
    );
  }
  private async completed(id: string, runId: string) {
    return (await this.scoped(this.stores.completions, validateCompletion)).find(
      (c) => c.specId === id && c.runId === runId && c.worktreeId === this.scope.worktreeId
    );
  }
  async status(id: string) {
    const spec = await this.show(id);
    const history = await this.history(id);
    if (!history.length) return { spec, state: 'planned' as const, run: null, completion: null };
    const plan = await this.plan(id);
    const run = history.filter((r) => this.matches(r, plan)).at(-1);
    if (!run) return { spec, state: 'stale' as const, run: null, completion: null };
    if (!allPassed(run)) return { spec, state: 'blocked' as const, run, completion: null };
    const completion = await this.completed(id, run.id);
    return {
      spec,
      state: completion ? ('done' as const) : ('ready' as const),
      run,
      completion: completion ?? null,
    };
  }
  async finish(id: string, runId: string) {
    validateId(runId, 'run ID');
    const history = await this.history(id);
    const run = history.find((r) => r.id === runId);
    if (!run) throw new Error('Run not found for this specification.');
    if (run.worktreeId !== this.scope.worktreeId)
      throw new Error('Approval requires a run in this worktree.');
    const plan = await this.plan(id);
    if (!this.matches(run, plan))
      throw new Error('Run evidence is stale; revalidate the current workspace.');
    if (history.filter((r) => this.matches(r, plan)).at(-1)?.id !== run.id)
      throw new Error('Choose the latest run for the current workspace.');
    if (!allPassed(run))
      throw new Error('Cannot finish: every required gate must pass on an unchanged workspace.');
    const previous = await this.completed(id, runId);
    if (previous) return previous;
    const completion = validateCompletion({
      schemaVersion: 1,
      id: this.newId(),
      specId: id,
      runId,
      ...this.scope,
      createdAt: this.now(),
    });
    await this.stores.completions.append(completion);
    return completion;
  }
}
