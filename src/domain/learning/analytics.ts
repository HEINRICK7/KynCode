import { replay, statusAt, type HarnessEvent } from '../harness/model.js';
import {
  allPassed,
  type QualityRun,
  type Specification,
  type Completion,
} from '../quality/model.js';
import { validateWorkflow } from '../memory/checkpoint.js';
import { instant, integer } from '../shared/record-validation.js';
import type { UsageRecord } from './records.js';

export interface AuditInput {
  specs: Specification[];
  runs: QualityRun[];
  completions: Completion[];
  histories: HarnessEvent[][];
  usage: UsageRecord[];
}
interface Budgets {
  tokens?: number;
  costMicrosUsd?: number;
}
interface GateMetric {
  workflow: string;
  configDigest: string;
  gateId: string;
  executions: number;
  passed: number;
  failures: number;
  durationMs: number;
  failureRunIds: string[];
}
type Status = ReturnType<typeof statusAt>;
function budget(
  value: number | undefined,
  total: number | null,
  covered: number,
  attempts: number
) {
  if (value === undefined) return null;
  integer(value, 0, 4e15);
  return {
    limit: value,
    reportedTotal: total,
    status:
      total !== null && total > value
        ? 'reported_exceeded'
        : covered === attempts && attempts > 0
          ? 'within_reported'
          : 'unknown_incomplete',
  };
}
export function analyze(input: AuditInput, now: string, workflow?: string, budgets: Budgets = {}) {
  instant(now);
  if (workflow !== undefined) validateWorkflow(workflow);
  const specs = new Map(input.specs.map((spec) => [spec.id, spec]));
  const runs = new Map(input.runs.map((run) => [run.id, run]));
  if (specs.size !== input.specs.length || runs.size !== input.runs.length)
    throw new Error('Duplicate audit evidence identity.');
  for (const run of input.runs) {
    const spec = specs.get(run.specId);
    if (!spec || spec.projectId !== run.projectId)
      throw new Error('Quality run has no matching specification.');
  }
  for (const completion of input.completions) {
    const run = runs.get(completion.runId);
    if (
      !run ||
      run.specId !== completion.specId ||
      run.worktreeId !== completion.worktreeId ||
      run.projectId !== completion.projectId ||
      !allPassed(run)
    )
      throw new Error('Completion has no matching passing receipt.');
  }
  const histories = input.histories.map((events) => ({ events, state: replay(events) }));
  const harnesses = new Map(histories.map((h) => [h.state.runId, h]));
  if (harnesses.size !== histories.length) throw new Error('Duplicate harness audit identity.');
  for (const { state } of histories) {
    const spec = specs.get(state.specId);
    if (!spec || spec.workflow !== state.workflow || spec.projectId !== state.projectId)
      throw new Error('Harness has no matching specification.');
    if (state.completion) {
      const completion = input.completions.find((c) => c.id === state.completion?.completionId);
      if (
        !completion ||
        completion.runId !== state.completion.qualityRunId ||
        completion.specId !== state.specId ||
        completion.worktreeId !== state.worktreeId ||
        runs.get(completion.runId)?.before !== state.completion.snapshot
      )
        throw new Error('Harness completion has no matching historical receipt.');
    }
  }
  const usageSlots = new Set<string>();
  for (const record of input.usage) {
    const state = harnesses.get(record.harnessId)?.state;
    const slot = record.harnessId + ':' + record.attempt;
    if (
      usageSlots.has(slot) ||
      !state ||
      state.projectId !== record.projectId ||
      state.worktreeId !== record.worktreeId ||
      record.attempt > state.attempt ||
      (record.attempt === state.attempt && state.status === 'running')
    )
      throw new Error('Usage record has no unique closed attempt.');
    usageSlots.add(slot);
  }
  const selectedSpecs = input.specs.filter(
    (spec) => workflow === undefined || spec.workflow === workflow
  );
  const specIds = new Set(selectedSpecs.map((s) => s.id));
  const selectedRuns = input.runs.filter((run) => specIds.has(run.specId));
  const selectedHistories = histories.filter((h) => specIds.has(h.state.specId));
  const validRuns = selectedRuns.filter((run) => run.invalidReason === null);
  const gates = new Map<string, GateMetric>();
  for (const run of validRuns) {
    const flow = specs.get(run.specId)!.workflow;
    for (const result of run.results) {
      const key = JSON.stringify([flow, run.configDigest, result.gateId]);
      const m = gates.get(key) ?? {
        workflow: flow,
        configDigest: run.configDigest,
        gateId: result.gateId,
        executions: 0,
        passed: 0,
        failures: 0,
        durationMs: 0,
        failureRunIds: [],
      };
      m.executions++;
      m.durationMs += result.durationMs;
      if (result.status === 'passed') m.passed++;
      else {
        m.failures++;
        m.failureRunIds.push(run.id);
      }
      gates.set(key, m);
    }
  }
  const statuses: Record<Status, number> = {
    running: 0,
    paused: 0,
    failed: 0,
    completed: 0,
    cancelled: 0,
    expired: 0,
  };
  const byAgent = new Map<
    string,
    { agent: string; runs: number; attempts: number; historicalCompletions: number }
  >();
  const failureEvents = new Map<string, string[]>();
  let attempts = 0,
    reportedFailures = 0,
    pauses = 0,
    observations = 0;
  for (const { events, state } of selectedHistories) {
    statuses[statusAt(state, now)]++;
    attempts += state.attempt;
    const metric = byAgent.get(state.agent) ?? {
      agent: state.agent,
      runs: 0,
      attempts: 0,
      historicalCompletions: 0,
    };
    metric.runs++;
    metric.attempts += state.attempt;
    if (state.status === 'completed') metric.historicalCompletions++;
    byAgent.set(state.agent, metric);
    for (const event of events) {
      if (event.type === 'failed') {
        reportedFailures++;
        const ids = failureEvents.get(state.workflow) ?? [];
        ids.push(event.id);
        failureEvents.set(state.workflow, ids);
      } else if (event.type === 'paused') pauses++;
      else if (event.type === 'observed') observations++;
    }
  }
  const selectedIds = new Set(selectedHistories.map((h) => h.state.runId));
  const usage = input.usage.filter((r) => selectedIds.has(r.harnessId));
  const tokens = usage.filter((r) => r.inputTokens !== null),
    costs = usage.filter((r) => r.costMicrosUsd !== null);
  const reportedInputTokens = tokens.length
    ? tokens.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0)
    : null;
  const reportedOutputTokens = tokens.length
    ? tokens.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0)
    : null;
  const reportedCostMicrosUsd = costs.length
    ? costs.reduce((sum, r) => sum + (r.costMicrosUsd ?? 0), 0)
    : null;
  const totalTokens =
    reportedInputTokens === null || reportedOutputTokens === null
      ? null
      : reportedInputTokens + reportedOutputTokens;
  return {
    schemaVersion: 1,
    asOf: now,
    workflow: workflow ?? null,
    specifications: selectedSpecs.length,
    quality: {
      runs: selectedRuns.length,
      passed: validRuns.filter(allPassed).length,
      failed: validRuns.filter((run) => !allPassed(run)).length,
      invalidated: selectedRuns.length - validRuns.length,
      historicalCompletions: input.completions.filter((c) => specIds.has(c.specId)).length,
      gates: [...gates.values()]
        .map((m) => ({
          ...m,
          failureRunIds: [...m.failureRunIds].sort(),
          meanDurationMs: Math.round(m.durationMs / m.executions),
        }))
        .sort(
          (a, b) =>
            a.workflow.localeCompare(b.workflow) ||
            a.configDigest.localeCompare(b.configDigest) ||
            a.gateId.localeCompare(b.gateId)
        ),
    },
    harness: {
      runs: selectedHistories.length,
      attempts,
      retries: attempts - selectedHistories.length,
      reportedFailures,
      pauses,
      observations,
      statuses,
      byAgent: [...byAgent.values()].sort((a, b) => a.agent.localeCompare(b.agent)),
      failureEvents: [...failureEvents.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([workflow, ids]) => ({ workflow, evidenceIds: [...ids].sort() })),
    },
    usage: {
      attempts,
      records: usage.length,
      tokenAttempts: tokens.length,
      costAttempts: costs.length,
      reportedInputTokens,
      reportedOutputTokens,
      reportedCostMicrosUsd,
      sources: {
        provider_report: usage.filter((r) => r.source === 'provider_report').length,
        operator_report: usage.filter((r) => r.source === 'operator_report').length,
      },
      budgets: {
        tokens: budget(budgets.tokens, totalTokens, tokens.length, attempts),
        costMicrosUsd: budget(budgets.costMicrosUsd, reportedCostMicrosUsd, costs.length, attempts),
      },
    },
    limitations: [
      'Historical receipts, not current workspace approvals.',
      'Usage is explicitly supplied and unverified; missing measurements are not zero.',
      'Agent cohorts differ; no causal or performance ranking.',
    ],
  };
}
export function suggestions(report: ReturnType<typeof analyze>) {
  const result: {
    kind: 'recurring_gate_failure' | 'reported_agent_failure';
    workflow: string;
    target: string;
    evidenceIds: string[];
    recommendation: string;
  }[] = [];
  for (const gate of report.quality.gates)
    if (gate.failureRunIds.length >= 2)
      result.push({
        kind: 'recurring_gate_failure',
        workflow: gate.workflow,
        target: gate.configDigest + ':' + gate.gateId,
        evidenceIds: gate.failureRunIds,
        recommendation:
          'Investigate this gate across the referenced valid receipts. Reproduce the failure, add a targeted regression test and propose a reviewed correction; do not weaken the gate based on frequency alone.',
      });
  for (const failure of report.harness.failureEvents)
    if (failure.evidenceIds.length >= 2)
      result.push({
        kind: 'reported_agent_failure',
        workflow: failure.workflow,
        target: 'harness',
        evidenceIds: failure.evidenceIds,
        recommendation:
          'Review the recorded interruption checkpoints and identify a reproducible cause. Improve task scope, recovery instructions or tooling only after human review; reported interruptions are not proof of root cause.',
      });
  return result;
}
