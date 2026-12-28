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

export function ed25519PublicKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{59}=$/.test(value))
    throw new Error('Invalid Ed25519 public key encoding.');
  return value;
}

export function ed25519Signature(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(value))
    throw new Error('Invalid Ed25519 signature encoding.');
  return value;
}

export function assertLearningHumanReviewer(reviewer: string): string {
  const validated = label(reviewer, 128);
  if (
    /^(?:agent:|bot:|ai:|llm:|assistant(?:$|[:._-])|codex(?:$|[:._-])|claude(?:$|[:._-])|opencode(?:$|[:._-])|orca(?:$|[:._-])|antigravity(?:$|[:._-])|gemini(?:$|[:._-])|gpt(?:$|[:._-])|copilot(?:$|[:._-])|cursor(?:$|[:._-]))/i.test(
      validated
    )
  ) {
    throw new Error('Self-approval forbidden: agent identities cannot review learning proposals.');
  }
  return validated;
}

export interface LearningReviewerBinding {
  schemaVersion: 1;
  id: string;
  projectId: string;
  reviewer: string;
  publicKey: string;
  keyFingerprint: string;
  registeredAt: string;
}

export function validateLearningReviewerBinding(input: unknown): LearningReviewerBinding {
  const v = exactObject(input, [
    'schemaVersion',
    'id',
    'projectId',
    'reviewer',
    'publicKey',
    'keyFingerprint',
    'registeredAt',
  ]);
  if (v.schemaVersion !== 1) throw new Error('Invalid learning reviewer binding schema.');
  return {
    schemaVersion: 1,
    id: validateId(v.id),
    projectId: digest(v.projectId),
    reviewer: assertLearningHumanReviewer(String(v.reviewer)),
    publicKey: ed25519PublicKey(v.publicKey),
    keyFingerprint: digest(v.keyFingerprint),
    registeredAt: instant(v.registeredAt),
  };
}

export function learningReviewChallengePayload(input: {
  projectId: string;
  worktreeId: string;
  proposalId: string;
  decision: 'accept' | 'dismiss';
  reviewer: string;
  reviewerPublicKey: string;
  note: string;
  recordedAt: string;
}) {
  return [
    'kyncode:learning-review-signature:v1',
    input.projectId,
    input.worktreeId,
    input.proposalId,
    input.decision,
    input.reviewer,
    input.reviewerPublicKey,
    input.note,
    input.recordedAt,
  ] as const;
}

export interface LearningReview {
  schemaVersion: 2;
  id: string;
  projectId: string;
  worktreeId: string;
  recordedAt: string;
  proposalId: string;
  decision: 'accept' | 'dismiss';
  reviewer: string;
  reviewerPublicKey: string;
  challenge: string;
  signature: string;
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
  const v = exactObject(input, [
    ...recordKeys,
    'proposalId',
    'decision',
    'reviewer',
    'reviewerPublicKey',
    'challenge',
    'signature',
    'note',
  ]);
  if (v.schemaVersion !== 2 || (v.decision !== 'accept' && v.decision !== 'dismiss'))
    throw new Error(
      'Invalid or unsigned learning review; schemaVersion 2 with Ed25519 signature is required.'
    );
  return {
    schemaVersion: 2,
    id: validateId(v.id),
    projectId: digest(v.projectId),
    worktreeId: digest(v.worktreeId),
    recordedAt: instant(v.recordedAt),
    proposalId: digest(v.proposalId),
    decision: v.decision,
    reviewer: assertLearningHumanReviewer(String(v.reviewer)),
    reviewerPublicKey: ed25519PublicKey(v.reviewerPublicKey),
    challenge: digest(v.challenge),
    signature: ed25519Signature(v.signature),
    note: shortText(v.note),
  };
}
