import { validateId } from '../../domain/memory/checkpoint.js';
import {
  replay,
  statusAt,
  validateHarnessEvent,
  type HarnessEvent,
  type HarnessState,
  type OrcaObservation,
} from '../../domain/harness/model.js';
import type { RecordStore, QualityScope, QualityService } from '../quality/service.js';
import type { MemoryService } from '../memory/service.js';

type Quality = Pick<QualityService, 'plan' | 'status'>;
type Memory = Pick<MemoryService, 'show'>;
interface StartInput {
  specId: string;
  agent: string;
  session: string;
  maxAttempts: number;
  timeoutMinutes: number;
  checkpointId?: string;
}
export class HarnessService {
  constructor(
    private readonly store: RecordStore<HarnessEvent>,
    private readonly scope: QualityScope,
    private readonly quality: Quality,
    private readonly memory: Memory,
    private readonly newId: () => string,
    private readonly eventId: (runId: string, sequence: number) => string,
    private readonly now: () => string,
    private readonly beforeFinish?: (id: string, qualityRunId: string) => Promise<void>
  ) {}

  private async histories() {
    const groups = new Map<string, HarnessEvent[]>();
    const ids = new Set<string>();
    for (const raw of await this.store.list()) {
      const event = validateHarnessEvent(raw);
      if (
        event.projectId !== this.scope.projectId ||
        event.id !== this.eventId(event.runId, event.seq) ||
        ids.has(event.id)
      )
        throw new Error('Invalid harness record identity or project scope.');
      ids.add(event.id);
      const group = groups.get(event.runId) ?? [];
      group.push(event);
      groups.set(event.runId, group);
    }
    for (const events of groups.values()) {
      events.sort((a, b) => a.seq - b.seq);
      replay(events);
    }
    return groups;
  }
  private async load(id: string) {
    validateId(id, 'harness run ID');
    const events = (await this.histories()).get(id);
    if (!events) throw new Error('Harness run not found in this project.');
    return { events, state: replay(events) };
  }
  private owner(state: HarnessState) {
    if (state.worktreeId !== this.scope.worktreeId)
      throw new Error(
        'Harness belongs to another worktree; create a new run there using an explicit checkpoint.'
      );
  }
  private async checkpoint(id: string, workflow: string) {
    const record = await this.memory.show(id);
    if (record.workflow !== workflow || record.scope.projectId !== this.scope.projectId)
      throw new Error('Checkpoint belongs to a different workflow or project.');
    return record;
  }
  private async publish(
    id: string,
    previous: readonly HarnessEvent[],
    type: string,
    data: unknown
  ) {
    const seq = previous.length + 1;
    const event = validateHarnessEvent({
      schemaVersion: 1,
      id: this.eventId(id, seq),
      runId: id,
      seq,
      at: this.now(),
      ...this.scope,
      type,
      data,
    });
    const state = replay([...previous, event]);
    try {
      await this.store.append(event);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'EEXIST')
        throw new Error('Concurrent harness update; inspect current status and retry explicitly.');
      throw error;
    }
    return { ...state, effectiveStatus: statusAt(state, this.now()) };
  }
  async start(input: StartInput) {
    const plan = await this.quality.plan(input.specId); // Validate configuration and scope; no command execution.
    if (plan.worktreeId !== this.scope.worktreeId || plan.spec.projectId !== this.scope.projectId)
      throw new Error('Invalid harness specification scope.');
    if (input.checkpointId !== undefined)
      await this.checkpoint(input.checkpointId, plan.spec.workflow);
    return this.publish(this.newId(), [], 'started', {
      specId: plan.spec.id,
      workflow: plan.spec.workflow,
      agent: input.agent,
      session: input.session,
      maxAttempts: input.maxAttempts,
      timeoutMinutes: input.timeoutMinutes,
      snapshot: plan.snapshot,
      checkpointId: input.checkpointId ?? null,
    });
  }
  /** Validated immutable event groups for local analysis; no Orca or Git snapshot calls. */
  async auditHistory() {
    return [...(await this.histories()).values()];
  }
  async list() {
    return [...(await this.histories()).values()]
      .map((events) => {
        const state = replay(events);
        return { ...state, effectiveStatus: statusAt(state, this.now()) };
      })
      .sort((a, b) => b.lastEventAt.localeCompare(a.lastEventAt) || a.runId.localeCompare(b.runId));
  }
  async status(id: string) {
    const { events, state } = await this.load(id);
    let evidenceState: 'not_completed' | 'other_worktree' | 'current' | 'stale' | 'unavailable' =
      'not_completed';
    if (state.completion) {
      if (state.worktreeId !== this.scope.worktreeId) evidenceState = 'other_worktree';
      else {
        try {
          const result = await this.quality.status(state.specId);
          evidenceState =
            result.state === 'done' &&
            result.run?.id === state.completion.qualityRunId &&
            result.completion?.id === state.completion.completionId
              ? 'current'
              : 'stale';
        } catch {
          evidenceState = 'unavailable';
        }
      }
    }
    return { ...state, effectiveStatus: statusAt(state, this.now()), evidenceState, events };
  }
  async interrupt(id: string, type: 'paused' | 'failed', reason: string, checkpointId?: string) {
    const { events, state } = await this.load(id);
    this.owner(state);
    if (checkpointId !== undefined) {
      const record = await this.checkpoint(checkpointId, state.workflow);
      if (record.scope.worktreeId !== state.worktreeId || record.createdAt < state.attemptStartedAt)
        throw new Error(
          'Pause/failure checkpoint must be recorded in this worktree during the current attempt.'
        );
    }
    return this.publish(id, events, type, { reason, checkpointId: checkpointId ?? null });
  }
  async resume(id: string, checkpointId: string, session: string, confirmedStopped: boolean) {
    const { events, state } = await this.load(id);
    this.owner(state);
    if (!confirmedStopped)
      throw new Error('Confirm the previous agent is stopped before resuming.');
    await this.checkpoint(checkpointId, state.workflow);
    const plan = await this.quality.plan(state.specId);
    return this.publish(id, events, 'resumed', { checkpointId, session, snapshot: plan.snapshot });
  }
  async cancel(id: string, reason: string) {
    const { events, state } = await this.load(id);
    this.owner(state);
    return this.publish(id, events, 'cancelled', { reason });
  }
  async finish(id: string, qualityRunId: string) {
    const { events, state } = await this.load(id);
    this.owner(state);
    validateId(qualityRunId, 'quality run ID');
    await this.beforeFinish?.(id, qualityRunId);
    const result = await this.quality.status(state.specId);
    if (
      result.state !== 'done' ||
      result.run?.id !== qualityRunId ||
      !result.completion ||
      result.run.worktreeId !== state.worktreeId ||
      result.completion.worktreeId !== state.worktreeId ||
      result.run.finishedAt < state.attemptStartedAt ||
      result.completion.createdAt < state.attemptStartedAt
    )
      throw new Error(
        'Harness completion requires the current completed specification and quality receipt recorded during this attempt.'
      );
    return this.publish(id, events, 'completed', {
      qualityRunId,
      completionId: result.completion.id,
      snapshot: result.run.before,
    });
  }
  async observe(id: string, reader: (session: string) => Promise<OrcaObservation>) {
    const { events, state } = await this.load(id);
    this.owner(state);
    const status = statusAt(state, this.now());
    if (
      (status !== 'running' && status !== 'expired') ||
      !/^orca_session_id:[A-Za-z0-9._-]+$/.test(state.session)
    )
      throw new Error(
        'Observation requires an active or expired harness with an explicit Orca session ID.'
      );
    const observation = await reader(state.session);
    return this.publish(id, events, 'observed', { ...observation, session: state.session });
  }
  async context(id: string) {
    const { state } = await this.load(id);
    this.owner(state);
    if (statusAt(state, this.now()) !== 'running')
      throw new Error('Harness context requires a running attempt.');
    const quality = await this.quality.status(state.specId);
    const checkpoint = state.checkpointId
      ? await this.checkpoint(state.checkpointId, state.workflow)
      : null;
    return { state, quality, checkpoint };
  }
}
