import type { RecordStore, QualityScope } from '../quality/service.js';
import type { HarnessService } from '../harness/service.js';
import type { ControlService } from '../control/service.js';
import { validateAction } from '../../domain/control/model.js';
import { validateId } from '../../domain/memory/checkpoint.js';
import {
  parseHook,
  proposedActions,
  provider,
  sessionId,
  validateApproval,
  validateBinding,
  validateRequest,
  validateRuntimeEvent,
  type Binding,
  type HookEvent,
  type ReviewRequest,
  type RuntimeEvent,
  type SignedApproval,
} from '../../domain/runtime/model.js';

export interface RuntimeWorkspace {
  root: string;
  assertCwd(path: string): Promise<void>;
  resolvePath(path: string, cwd: string): string;
}
export interface SignatureVerifier {
  verify(publicKey: string, message: string, signature: string): boolean;
}
interface Stores {
  bindings: RecordStore<Binding>;
  requests: RecordStore<ReviewRequest>;
  approvals: RecordStore<SignedApproval>;
  events: RecordStore<RuntimeEvent>;
}
export class RuntimeService {
  constructor(
    private readonly stores: Stores,
    private readonly scope: QualityScope,
    private readonly workspace: RuntimeWorkspace,
    private readonly control: Pick<ControlService, 'history' | 'check' | 'audit'>,
    private readonly harness: Pick<HarnessService, 'status'>,
    private readonly signatures: SignatureVerifier,
    private readonly hash: (value: unknown) => string,
    private readonly id: (namespace: string, key: unknown) => string,
    private readonly newId: () => string,
    private readonly now: () => string
  ) {}
  async bindings() {
    const rows = (await this.stores.bindings.list()).map(validateBinding);
    if (
      rows.some(
        (b) =>
          b.projectId !== this.scope.projectId ||
          b.id !== this.id('runtime-binding', [b.contractId, b.attempt])
      )
    )
      throw new Error('Invalid runtime binding identity.');
    return rows;
  }
  private async owned(id: string) {
    validateId(id);
    const b = (await this.bindings()).find((b) => b.id === id);
    if (!b || b.worktreeId !== this.scope.worktreeId)
      throw new Error('Runtime binding not found in this worktree.');
    const history = await this.control.history(b.contractId);
    if (
      history.contract.harnessId !== b.harnessId ||
      history.contract.worktreeId !== b.worktreeId ||
      history.contract.projectId !== b.projectId
    )
      throw new Error('Runtime contract identity mismatch.');
    return { binding: b, history };
  }
  async bind(contractId: string, kind: unknown, session: unknown, publicKey: string) {
    const p = provider(kind);
    const history = await this.control.history(contractId);
    const run = await this.harness.status(history.contract.harnessId);
    if (
      run.effectiveStatus !== 'running' ||
      history.contract.worktreeId !== this.scope.worktreeId ||
      ![p, 'orca', 'generic'].includes(run.agent)
    )
      throw new Error('Runtime binding requires a matching active contract and provider.');
    const binding = validateBinding({
      id: this.id('runtime-binding', [contractId, run.attempt]),
      contractId,
      harnessId: run.runId,
      ...this.scope,
      attempt: run.attempt,
      provider: p,
      sessionHash: this.hash(['native-session', p, sessionId(session)]),
      publicKey,
      createdAt: this.now(),
    });
    await this.stores.bindings.append(binding);
    return binding;
  }
  async configuration(id: string) {
    const { binding, history } = await this.owned(id);
    if (history.harness.attempt !== binding.attempt || history.harness.status !== 'running')
      throw new Error('Runtime binding is no longer active.');
    return binding;
  }
  private requestKey(
    b: Binding,
    purpose: ReviewRequest['purpose'],
    actionHash: string,
    planDigest: string
  ) {
    return {
      id: this.id('runtime-request', [b.id, purpose, actionHash, planDigest]),
      challenge: this.hash(['kyncode:runtime-signature:v1', b, purpose, actionHash, planDigest]),
    };
  }
  private async request(
    b: Binding,
    purpose: ReviewRequest['purpose'],
    actionHash: string,
    planDigest: string
  ) {
    const identity = this.requestKey(b, purpose, actionHash, planDigest);
    const current = (await this.stores.requests.list())
      .map(validateRequest)
      .find((r) => r.id === identity.id);
    if (current) {
      if (
        current.bindingId !== b.id ||
        current.purpose !== purpose ||
        current.actionHash !== actionHash ||
        current.planDigest !== planDigest ||
        current.challenge !== identity.challenge
      )
        throw new Error('Invalid runtime request.');
      return current;
    }
    const row = validateRequest({
      ...identity,
      bindingId: b.id,
      purpose,
      actionHash,
      planDigest,
      createdAt: this.now(),
    });
    try {
      await this.stores.requests.append(row);
    } catch (error) {
      const concurrent = (await this.stores.requests.list())
        .map(validateRequest)
        .find(
          (r) =>
            r.id === identity.id &&
            r.bindingId === b.id &&
            r.purpose === purpose &&
            r.challenge === identity.challenge &&
            r.actionHash === actionHash &&
            r.planDigest === planDigest
        );
      if (!concurrent) throw error;
      return concurrent;
    }
    return row;
  }
  private async accepted(b: Binding, r: ReviewRequest) {
    const key = this.requestKey(b, r.purpose, r.actionHash, r.planDigest);
    if (r.bindingId !== b.id || r.id !== key.id || r.challenge !== key.challenge)
      throw new Error('Invalid review request identity.');
    const approval = (await this.stores.approvals.list())
      .map(validateApproval)
      .find((a) => a.requestId === r.id);
    if (!approval) return false;
    if (
      approval.id !== this.id('runtime-approval', r.id) ||
      !this.signatures.verify(b.publicKey, r.challenge, approval.signature)
    )
      throw new Error('Invalid signed approval.');
    return true;
  }
  private async receipt(
    b: Binding,
    event: HookEvent,
    outcome: RuntimeEvent['outcome'],
    reason: string,
    actionHash: string | null = null,
    requestId: string | null = null,
    snapshot: string | null = null
  ) {
    const row = validateRuntimeEvent({
      id: this.newId(),
      bindingId: b.id,
      at: this.now(),
      event: event.name,
      outcome,
      tool: event.tool,
      callHash: event.call === null ? null : this.hash(['call', b.id, event.call]),
      actionHash,
      snapshot,
      requestId,
      reason,
    });
    await this.stores.events.append(row);
    return { outcome, reason, requestId, receiptId: row.id };
  }
  async hook(id: string, input: unknown) {
    const { binding: b, history } = await this.owned(id);
    const event = parseHook(input);
    if (this.hash(['native-session', b.provider, event.session]) !== b.sessionHash)
      throw new Error('Native session does not match binding.');
    await this.workspace.assertCwd(event.cwd);
    if (event.toolCwd) await this.workspace.assertCwd(event.toolCwd);
    if (history.harness.attempt !== b.attempt || history.harness.status !== 'running')
      return this.receipt(b, event, 'deny', 'inactive_attempt');
    if (event.remote || event.child || event.reviewOnly)
      return this.receipt(
        b,
        event,
        event.name === 'PostToolUse' || event.name === 'PostToolUseFailure' ? 'unmatched' : 'deny',
        'unsupported_context'
      );
    if (event.name === 'PostToolUse' || event.name === 'PostToolUseFailure') {
      const callHash = this.hash(['call', b.id, event.call]);
      let actionHash: string;
      try {
        const postActions = proposedActions(
          b.provider,
          { ...event, name: 'PreToolUse' },
          this.workspace.root,
          this.workspace.resolvePath
        );
        actionHash = this.hash(['runtime-actions', postActions]);
      } catch {
        return this.receipt(b, event, 'unmatched', 'post_action_unrecognized');
      }
      const known = (await this.stores.events.list())
        .map(validateRuntimeEvent)
        .some(
          (e) =>
            e.bindingId === b.id &&
            e.event === 'PreToolUse' &&
            e.outcome === 'allow' &&
            e.callHash === callHash &&
            e.tool === event.tool &&
            e.actionHash === actionHash
        );
      return this.receipt(
        b,
        event,
        known ? 'observed' : 'unmatched',
        known ? 'post_observed' : 'no_matching_preflight',
        actionHash
      );
    }
    if (event.name !== 'PreToolUse')
      return this.receipt(b, event, 'observed', 'lifecycle_observed');
    let actions;
    try {
      actions = proposedActions(b.provider, event, this.workspace.root, this.workspace.resolvePath);
    } catch {
      return this.receipt(b, event, 'deny', 'unsupported_or_unsafe_tool');
    }
    const actionHash = this.hash(['runtime-actions', actions]);
    const checks = [];
    for (const action of actions) checks.push(await this.control.check(b.contractId, action));
    if (
      checks.some((c) => c.attempt !== b.attempt || c.verdict === 'deny') ||
      new Set(checks.map((c) => c.snapshot)).size !== 1
    )
      return this.receipt(b, event, 'deny', 'contract_denied_or_stale', actionHash);
    const reviews = checks.filter((c) => c.verdict === 'review' || c.approved);
    if (reviews.length) {
      if (actions.length !== 1 || reviews.length !== 1)
        return this.receipt(b, event, 'deny', 'ambiguous_review', actionHash);
      const r = await this.request(b, 'command', actionHash, reviews[0].approvalDigest);
      if (!(await this.accepted(b, r)))
        return this.receipt(
          b,
          event,
          'review',
          'signed_review_required',
          actionHash,
          r.id,
          checks[0].snapshot
        );
      return this.receipt(
        b,
        event,
        'allow',
        'signed_review_verified',
        actionHash,
        r.id,
        checks[0].snapshot
      );
    }
    return this.receipt(
      b,
      event,
      'allow',
      'contract_allowed',
      actionHash,
      null,
      checks[0].snapshot
    );
  }
  private async loadRequest(id: string) {
    validateId(id);
    const r = (await this.stores.requests.list()).map(validateRequest).find((x) => x.id === id);
    if (!r) throw new Error('Review request not found.');
    const { binding: b, history } = await this.owned(r.bindingId);
    const key = this.requestKey(b, r.purpose, r.actionHash, r.planDigest);
    if (
      r.id !== key.id ||
      r.challenge !== key.challenge ||
      history.harness.attempt !== b.attempt ||
      history.harness.status !== 'running'
    )
      throw new Error('Review request is invalid or inactive.');
    return { r, b };
  }
  async challenge(id: string, input: unknown) {
    const { r, b } = await this.loadRequest(id);
    if (r.purpose !== 'command') throw new Error('Use delivery-request for delivery approval.');
    const action = validateAction(input);
    if (this.hash(['runtime-actions', [action]]) !== r.actionHash)
      throw new Error('Review action does not match pending request.');
    const check = await this.control.check(b.contractId, action);
    if (
      check.approvalDigest !== r.planDigest ||
      check.attempt !== b.attempt ||
      !(check.verdict === 'review' || check.approved)
    )
      throw new Error('Review request is stale or denied.');
    return r.challenge;
  }
  async deliveryRequest(id: string, expected: string) {
    const b = await this.configuration(id);
    const audit = await this.control.audit(b.contractId);
    if (!audit.ready || audit.reviewDigest !== expected || audit.attempt !== b.attempt)
      throw new Error('Delivery review is stale or blocked.');
    return this.request(
      b,
      'delivery',
      this.hash(['runtime-delivery', b.contractId, await this.deliveryEvidence(b)]),
      audit.reviewDigest
    );
  }
  async approve(id: string, signature: string) {
    const { r, b } = await this.loadRequest(id);
    const a = validateApproval({
      id: this.id('runtime-approval', r.id),
      requestId: r.id,
      signature,
      createdAt: this.now(),
    });
    if (!this.signatures.verify(b.publicKey, r.challenge, a.signature))
      throw new Error('Signature does not match the bound reviewer key.');
    await this.stores.approvals.append(a);
    return a;
  }
  async report() {
    const bindings = await this.bindings();
    const events = (await this.stores.events.list()).map(validateRuntimeEvent);
    const requests = (await this.stores.requests.list()).map(validateRequest);
    return {
      generatedAt: this.now(),
      bindings: await Promise.all(
        bindings.map(async (b) => {
          const history = await this.harness.status(b.harnessId);
          const rows = events.filter((e) => e.bindingId === b.id);
          const reviews = await Promise.all(
            requests
              .filter((r) => r.bindingId === b.id)
              .map(async (r) => ({
                id: r.id,
                purpose: r.purpose,
                actionHash: r.actionHash,
                createdAt: r.createdAt,
                signed: await this.accepted(b, r),
              }))
          );
          return {
            id: b.id,
            contractId: b.contractId,
            provider: b.provider,
            attempt: b.attempt,
            worktreeId: b.worktreeId,
            currentAttempt: history.attempt,
            status: history.effectiveStatus,
            allowed: rows.filter((e) => e.event === 'PreToolUse' && e.outcome === 'allow').length,
            denied: rows.filter((e) => e.outcome === 'deny').length,
            reviewRequired: rows.filter((e) => e.outcome === 'review').length,
            observedPosts: rows.filter(
              (e) =>
                ['PostToolUse', 'PostToolUseFailure'].includes(e.event) && e.outcome === 'observed'
            ).length,
            unmatched: rows.filter((e) => e.outcome === 'unmatched').length,
            reviews,
            lastEventAt:
              rows
                .map((e) => e.at)
                .sort()
                .at(-1) ?? null,
          };
        })
      ),
    };
  }
  async history(id: string) {
    const { binding } = await this.owned(id);
    return {
      binding,
      events: (await this.stores.events.list())
        .map(validateRuntimeEvent)
        .filter((e) => e.bindingId === id)
        .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)),
    };
  }
  private async deliveryEvidence(binding: Binding) {
    const events = (await this.stores.events.list())
      .map(validateRuntimeEvent)
      .filter((e) => e.bindingId === binding.id);
    if (
      events.some((e) => e.outcome === 'unmatched') ||
      !events.some((e) => e.event === 'PostToolUse' && e.outcome === 'observed')
    )
      throw new Error(
        'Runtime delivery requires matched successful hook evidence and no unmatched post events.'
      );
    return this.hash([
      'runtime-delivery-evidence',
      events
        .filter((e) => ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(e.event))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ]);
  }
  async requireFinish(harnessId: string, required = false) {
    const bindings = (await this.bindings()).filter((b) => b.harnessId === harnessId);
    if (!bindings.length) {
      if (required) throw new Error('Project requires a native runtime binding for delivery.');
      return;
    }
    const run = await this.harness.status(harnessId);
    const binding = bindings.find((b) => b.attempt === run.attempt);
    if (!binding)
      throw new Error('Runtime-enabled harness requires a binding for the current attempt.');
    const evidence = await this.deliveryEvidence(binding);
    const audit = await this.control.audit(binding.contractId);
    if (!audit.ready || audit.attempt !== binding.attempt)
      throw new Error('Current contract delivery review required.');
    const actionHash = this.hash(['runtime-delivery', binding.contractId, evidence]);
    const key = this.requestKey(binding, 'delivery', actionHash, audit.reviewDigest);
    const request = (await this.stores.requests.list())
      .map(validateRequest)
      .find((r) => r.id === key.id);
    if (!request || !(await this.accepted(binding, request)))
      throw new Error('Runtime delivery requires a signed current delivery approval.');
  }
}
