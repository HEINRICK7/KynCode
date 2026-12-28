import { validateId } from '../memory/checkpoint.js';
import {
  exactObject,
  digest,
  instant,
  integer,
  label,
  shortText,
} from '../shared/record-validation.js';

export interface UsageDraft {
  harnessId: string;
  attempt: number;
  source: 'provider_report' | 'operator_report';
  reference: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicrosUsd: number | null;
}
export interface UsageRecord extends UsageDraft {
  schemaVersion: 1;
  id: string;
  projectId: string;
  worktreeId: string;
  recordedAt: string;
}
export interface LearningReview {
  schemaVersion: 1;
  id: string;
  projectId: string;
  worktreeId: string;
  recordedAt: string;
  proposalId: string;
  decision: 'accept' | 'dismiss';
  note: string;
}
const usageKeys = [
  'harnessId',
  'attempt',
  'source',
  'reference',
  'model',
  'inputTokens',
  'outputTokens',
  'costMicrosUsd',
];
const recordKeys = ['schemaVersion', 'id', 'projectId', 'worktreeId', 'recordedAt'];
function nullableMeasurement(value: unknown, max: number): number | null {
  return value === null ? null : integer(value, 0, max);
}
export function validateUsageDraft(input: unknown): UsageDraft {
  const v = exactObject(input, usageKeys);
  if (v.source !== 'provider_report' && v.source !== 'operator_report')
    throw new Error('Unknown usage source.');
  const inputTokens = nullableMeasurement(v.inputTokens, 1e9),
    outputTokens = nullableMeasurement(v.outputTokens, 1e9),
    costMicrosUsd = nullableMeasurement(v.costMicrosUsd, 1e12);
  if (
    (inputTokens === null) !== (outputTokens === null) ||
    (inputTokens === null && costMicrosUsd === null)
  )
    throw new Error('Provide both token counts or neither, and at least one measurement.');
  return {
    harnessId: validateId(v.harnessId),
    attempt: integer(v.attempt, 1, 10),
    source: v.source,
    reference: label(v.reference),
    model: label(v.model),
    inputTokens,
    outputTokens,
    costMicrosUsd,
  };
}
export function validateUsage(input: unknown): UsageRecord {
  const v = exactObject(input, [...recordKeys, ...usageKeys]);
  if (v.schemaVersion !== 1) throw new Error('Unsupported usage schema.');
  const draft = Object.fromEntries(usageKeys.map((key) => [key, v[key]]));
  return {
    ...validateUsageDraft(draft),
    schemaVersion: 1,
    id: validateId(v.id),
    projectId: digest(v.projectId),
    worktreeId: digest(v.worktreeId),
    recordedAt: instant(v.recordedAt),
  };
}
export function validateReview(input: unknown): LearningReview {
  const v = exactObject(input, [...recordKeys, 'proposalId', 'decision', 'note']);
  if (v.schemaVersion !== 1 || (v.decision !== 'accept' && v.decision !== 'dismiss'))
    throw new Error('Invalid learning review.');
  return {
    schemaVersion: 1,
    id: validateId(v.id),
    projectId: digest(v.projectId),
    worktreeId: digest(v.worktreeId),
    recordedAt: instant(v.recordedAt),
    proposalId: digest(v.proposalId),
    decision: v.decision,
    note: shortText(v.note),
  };
}
