// Pure Project Explorer domain (v0.12.0): architecture graphs, functional workflows,
// persistent manual layouts, planned feature proposals and evidence-linked contracts.
// Zero Node.js APIs, zero network, zero React, zero elkjs.
import { assertContextText } from '../context/retrieval.js';
import { digest, exactObject, instant, shortText } from '../shared/record-validation.js';

export const EVIDENCE_LEVELS = [
  'verified_code',
  'observed_runtime',
  'planned',
  'inferred',
  'inconsistent',
] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export const ARCH_LAYERS = [
  'presentation',
  'application',
  'domain',
  'infrastructure',
  'frontend',
  'backend',
  'worker',
  'database',
  'queue',
  'external',
  'test',
  'config',
  'other',
] as const;
export type ArchLayer = (typeof ARCH_LAYERS)[number];

export const ARCH_NODE_KINDS = [
  'module',
  'service',
  'component',
  'repository',
  'endpoint',
  'worker',
  'queue',
  'database',
  'external',
  'policy',
  'test-suite',
  'other',
] as const;
export type ArchNodeKind = (typeof ARCH_NODE_KINDS)[number];

export const ARCH_EDGE_RELATIONS = [
  'http_call',
  'import',
  'service_domain',
  'db_access',
  'queue_publish',
  'queue_consume',
  'external_sdk',
  'test_covers',
  'knowledge_ref',
  'triggers',
  'depends_on',
] as const;
export type ArchEdgeRelation = (typeof ARCH_EDGE_RELATIONS)[number];

export const WORKFLOW_CATEGORIES = [
  'auth',
  'business',
  'user_journey',
  'frontend_backend',
  'async_worker',
  'webhook_api',
  'data_pipeline',
  'governance',
  'other',
] as const;
export type WorkflowCategory = (typeof WORKFLOW_CATEGORIES)[number];

export const WORKFLOW_STATUSES = ['implemented', 'planned', 'partial', 'inconsistent'] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export const WORKFLOW_STEP_KINDS = [
  'trigger',
  'action',
  'decision',
  'integration',
  'persistence',
  'async',
  'output',
  'failure',
  'recovery',
] as const;
export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];

export const WORKFLOW_OUTCOMES = [
  'success',
  'decision_yes',
  'decision_no',
  'failure',
  'recovery',
  'async',
] as const;
export type WorkflowOutcome = (typeof WORKFLOW_OUTCOMES)[number];

export const EXPLORER_LIMITS = {
  maxDomains: 64,
  maxNodes: 400,
  maxEdges: 1200,
  maxWorkflows: 64,
  maxStepsPerWorkflow: 80,
  maxTransitionsPerWorkflow: 160,
  maxProposals: 100,
  maxFilesPerNode: 80,
  maxSymbolsPerNode: 120,
  maxEvidenceRefs: 40,
  maxTextChars: 2000,
} as const;

export function explorerId(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value)) {
    throw new Error(`Invalid explorer ${field}: expected safe identifier.`);
  }
  return value;
}

export function slugId(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,80}$/.test(value)) {
    throw new Error(`Invalid explorer ${field}: expected lowercase slug.`);
  }
  return value;
}

const SENSITIVE_SEGMENT =
  /^(?:\.env(?:\.|$)|\.git$|\.ssh$|\.aws$|\.npmrc$|credentials?(?:[._-]|$)|secrets?(?:[._-]|$)|passwords?(?:[._-]|$)|tokens?(?:[._-]|$)|api[_-]?keys?(?:[._-]|$)|private[_-]?keys?(?:[._-]|$)|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|kdbx)$)/i;

export function validateSafeRepoPath(value: unknown, field = 'path'): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${field}: expected relative string.`);
  const normalized = value.replace(/\\/g, '/');
  if (
    !normalized ||
    normalized.length > 260 ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    /[\x00-\x1f\x7f]/.test(normalized)
  ) {
    throw new Error(`Unsafe ${field}: must be a relative repository path.`);
  }
  const parts = normalized.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || part === '.' || part === '..') {
      throw new Error(`Unsafe ${field}: path traversal or empty segment rejected.`);
    }
    if (SENSITIVE_SEGMENT.test(part)) {
      throw new Error(`Sensitive ${field} rejected.`);
    }
    if (part.startsWith('.') && !(i === 0 && part === '.kyncode')) {
      throw new Error(`Hidden ${field} segment rejected.`);
    }
  }
  return normalized;
}

function safeText(value: unknown, max: number, field: string): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${field}: expected string.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) {
    throw new Error(`Invalid ${field}: length must be 1..${max}.`);
  }
  assertContextText(trimmed);
  return trimmed;
}

function optionalSafeText(value: unknown, max: number, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return safeText(value, max, field);
}

function oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`Invalid ${field}: expected one of ${allowed.join(', ')}.`);
  }
  return value as T[number];
}

function stringList(
  value: unknown,
  maxItems: number,
  itemCheck: (item: unknown) => string,
  field: string
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error(`Invalid ${field}: expected array up to ${maxItems} items.`);
  }
  return [...new Set(value.map(itemCheck))];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export interface EvidenceRecord {
  source: string;
  file?: string;
  line?: number;
  symbol?: string;
  digest?: string;
  note?: string;
}

export function validateEvidenceRecord(input: unknown): EvidenceRecord {
  if (!isObject(input)) throw new Error('Invalid evidence record.');
  const allowed = ['source', 'file', 'line', 'symbol', 'digest', 'note'];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in evidence record.');
  }
  const source = safeText(input.source, 160, 'evidence.source');
  const file = input.file === undefined ? undefined : validateSafeRepoPath(input.file, 'file');
  let line: number | undefined;
  if (input.line !== undefined) {
    if (!Number.isSafeInteger(input.line) || (input.line as number) < 1) {
      throw new Error('Invalid evidence.line: expected positive integer.');
    }
    line = input.line as number;
  }
  const symbol = optionalSafeText(input.symbol, 160, 'evidence.symbol');
  const evDigest = input.digest === undefined ? undefined : digest(input.digest);
  const note = optionalSafeText(input.note, 400, 'evidence.note');
  return {
    source,
    ...(file !== undefined ? { file } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(symbol !== undefined ? { symbol } : {}),
    ...(evDigest !== undefined ? { digest: evDigest } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}

function validateEvidenceList(input: unknown): EvidenceRecord[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > EXPLORER_LIMITS.maxEvidenceRefs) {
    throw new Error(`Invalid evidence list: max ${EXPLORER_LIMITS.maxEvidenceRefs} items.`);
  }
  return input.map(validateEvidenceRecord);
}

export interface ArchDomain {
  id: string;
  label: string;
  description: string;
}

export interface ArchNode {
  id: string;
  label: string;
  kind: ArchNodeKind;
  layer: ArchLayer;
  domain: string;
  responsibility: string;
  businessSummary?: string;
  technicalSummary?: string;
  technology?: string;
  files: string[];
  symbols: string[];
  tests: string[];
  specIds: string[];
  knowledgeRefs: string[];
  verificationState: EvidenceLevel;
  evidence: EvidenceRecord[];
}

export interface ArchEdge {
  id: string;
  from: string;
  to: string;
  relation: ArchEdgeRelation;
  label: string;
  reason: string;
  evidenceLevel: EvidenceLevel;
  evidence: EvidenceRecord[];
}

export interface ArchGraph {
  schemaVersion: 1;
  project: string;
  updatedAt: string;
  domains: ArchDomain[];
  nodes: ArchNode[];
  edges: ArchEdge[];
}

export function validateArchNode(input: unknown): ArchNode {
  if (!isObject(input)) throw new Error('Invalid architecture node.');
  const allowed = [
    'id',
    'label',
    'kind',
    'layer',
    'domain',
    'responsibility',
    'businessSummary',
    'technicalSummary',
    'technology',
    'files',
    'symbols',
    'tests',
    'specIds',
    'knowledgeRefs',
    'verificationState',
    'evidence',
  ];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in architecture node.');
  }
  const knowledgeRefs = stringList(
    input.knowledgeRefs,
    40,
    (p) => {
      const safe = validateSafeRepoPath(p, 'knowledgeRef');
      if (!safe.endsWith('.md')) throw new Error('Knowledge reference must be a .md path.');
      return safe;
    },
    'knowledgeRefs'
  );
  return {
    id: explorerId(input.id, 'node.id'),
    label: safeText(input.label, 120, 'node.label'),
    kind: oneOf(input.kind, ARCH_NODE_KINDS, 'node.kind'),
    layer: oneOf(input.layer, ARCH_LAYERS, 'node.layer'),
    domain: slugId(input.domain, 'node.domain'),
    responsibility: safeText(input.responsibility, 600, 'node.responsibility'),
    ...(input.businessSummary !== undefined
      ? { businessSummary: safeText(input.businessSummary, 800, 'node.businessSummary') }
      : {}),
    ...(input.technicalSummary !== undefined
      ? { technicalSummary: safeText(input.technicalSummary, 800, 'node.technicalSummary') }
      : {}),
    ...(input.technology !== undefined
      ? { technology: safeText(input.technology, 80, 'node.technology') }
      : {}),
    files: stringList(
      input.files,
      EXPLORER_LIMITS.maxFilesPerNode,
      (f) => validateSafeRepoPath(f, 'node.file'),
      'node.files'
    ),
    symbols: stringList(
      input.symbols,
      EXPLORER_LIMITS.maxSymbolsPerNode,
      (s) => safeText(s, 120, 'node.symbol'),
      'node.symbols'
    ),
    tests: stringList(
      input.tests,
      EXPLORER_LIMITS.maxFilesPerNode,
      (t) => validateSafeRepoPath(t, 'node.test'),
      'node.tests'
    ),
    specIds: stringList(input.specIds, 40, (s) => explorerId(s, 'node.specId'), 'node.specIds'),
    knowledgeRefs,
    verificationState: oneOf(input.verificationState, EVIDENCE_LEVELS, 'node.verificationState'),
    evidence: validateEvidenceList(input.evidence),
  };
}

export function validateArchEdge(input: unknown): ArchEdge {
  if (!isObject(input)) throw new Error('Invalid architecture edge.');
  const allowed = ['id', 'from', 'to', 'relation', 'label', 'reason', 'evidenceLevel', 'evidence'];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in architecture edge.');
  }
  return {
    id: explorerId(input.id, 'edge.id'),
    from: explorerId(input.from, 'edge.from'),
    to: explorerId(input.to, 'edge.to'),
    relation: oneOf(input.relation, ARCH_EDGE_RELATIONS, 'edge.relation'),
    label: safeText(input.label, 120, 'edge.label'),
    reason: safeText(input.reason, 400, 'edge.reason'),
    evidenceLevel: oneOf(input.evidenceLevel, EVIDENCE_LEVELS, 'edge.evidenceLevel'),
    evidence: validateEvidenceList(input.evidence),
  };
}

export function validateArchGraph(input: unknown): ArchGraph {
  const v = exactObject(input, [
    'schemaVersion',
    'project',
    'updatedAt',
    'domains',
    'nodes',
    'edges',
  ]);
  if (v.schemaVersion !== 1) throw new Error('Unsupported arch.graph.json schemaVersion.');
  if (!Array.isArray(v.domains) || v.domains.length > EXPLORER_LIMITS.maxDomains) {
    throw new Error('Invalid domains list.');
  }
  if (!Array.isArray(v.nodes) || v.nodes.length > EXPLORER_LIMITS.maxNodes) {
    throw new Error('Invalid nodes list.');
  }
  if (!Array.isArray(v.edges) || v.edges.length > EXPLORER_LIMITS.maxEdges) {
    throw new Error('Invalid edges list.');
  }
  const domains: ArchDomain[] = v.domains.map((raw) => {
    const d = exactObject(raw, ['id', 'label', 'description']);
    return {
      id: slugId(d.id, 'domain.id'),
      label: safeText(d.label, 100, 'domain.label'),
      description: safeText(d.description, 400, 'domain.description'),
    };
  });
  const domainIds = new Set<string>();
  for (const d of domains) {
    if (domainIds.has(d.id)) throw new Error(`Duplicate domain ID: ${d.id}`);
    domainIds.add(d.id);
  }
  const nodes = v.nodes.map(validateArchNode);
  const nodeIds = new Set<string>();
  for (const n of nodes) {
    if (nodeIds.has(n.id)) throw new Error(`Duplicate node ID: ${n.id}`);
    if (!domainIds.has(n.domain)) {
      throw new Error(`Node "${n.id}" references unknown domain "${n.domain}".`);
    }
    nodeIds.add(n.id);
  }
  const edges = v.edges.map(validateArchEdge);
  const edgeIds = new Set<string>();
  for (const e of edges) {
    if (edgeIds.has(e.id)) throw new Error(`Duplicate edge ID: ${e.id}`);
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) {
      throw new Error(`Edge "${e.id}" references unknown node endpoint (${e.from} -> ${e.to}).`);
    }
    edgeIds.add(e.id);
  }
  return {
    schemaVersion: 1,
    project: safeText(v.project, 120, 'project'),
    updatedAt: instant(v.updatedAt),
    domains,
    nodes,
    edges,
  };
}

export interface WorkflowStep {
  id: string;
  label: string;
  kind: WorkflowStepKind;
  responsibility: string;
  businessExplanation: string;
  technicalExplanation: string;
  inputs: string[];
  outputs: string[];
  businessRules: string[];
  nodeId?: string;
  files: string[];
  symbols: string[];
  tests: string[];
  evidenceLevel: EvidenceLevel;
  evidence: EvidenceRecord[];
}

export interface WorkflowTransition {
  id: string;
  from: string;
  to: string;
  outcome: WorkflowOutcome;
  label: string;
  evidenceLevel: EvidenceLevel;
  evidence: EvidenceRecord[];
}

export interface ArchWorkflow {
  id: string;
  name: string;
  category: WorkflowCategory;
  status: WorkflowStatus;
  summary: {
    business: string;
    technical: string;
  };
  entryPoint: string;
  specIds: string[];
  knowledgeRefs: string[];
  steps: WorkflowStep[];
  transitions: WorkflowTransition[];
}

export interface ArchWorkflowsDocument {
  schemaVersion: 1;
  project: string;
  updatedAt: string;
  workflows: ArchWorkflow[];
}

export function validateWorkflowStep(input: unknown): WorkflowStep {
  if (!isObject(input)) throw new Error('Invalid workflow step.');
  const allowed = [
    'id',
    'label',
    'kind',
    'responsibility',
    'businessExplanation',
    'technicalExplanation',
    'inputs',
    'outputs',
    'businessRules',
    'nodeId',
    'files',
    'symbols',
    'tests',
    'evidenceLevel',
    'evidence',
  ];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in workflow step.');
  }
  return {
    id: explorerId(input.id, 'step.id'),
    label: safeText(input.label, 120, 'step.label'),
    kind: oneOf(input.kind, WORKFLOW_STEP_KINDS, 'step.kind'),
    responsibility: safeText(input.responsibility, 600, 'step.responsibility'),
    businessExplanation: safeText(input.businessExplanation, 1000, 'step.businessExplanation'),
    technicalExplanation: safeText(input.technicalExplanation, 1200, 'step.technicalExplanation'),
    inputs: stringList(input.inputs, 20, (x) => safeText(x, 200, 'step.input'), 'step.inputs'),
    outputs: stringList(input.outputs, 20, (x) => safeText(x, 200, 'step.output'), 'step.outputs'),
    businessRules: stringList(
      input.businessRules,
      20,
      (x) => safeText(x, 300, 'step.businessRule'),
      'step.businessRules'
    ),
    ...(input.nodeId !== undefined ? { nodeId: explorerId(input.nodeId, 'step.nodeId') } : {}),
    files: stringList(
      input.files,
      EXPLORER_LIMITS.maxFilesPerNode,
      (f) => validateSafeRepoPath(f, 'step.file'),
      'step.files'
    ),
    symbols: stringList(
      input.symbols,
      EXPLORER_LIMITS.maxSymbolsPerNode,
      (s) => safeText(s, 120, 'step.symbol'),
      'step.symbols'
    ),
    tests: stringList(
      input.tests,
      EXPLORER_LIMITS.maxFilesPerNode,
      (t) => validateSafeRepoPath(t, 'step.test'),
      'step.tests'
    ),
    evidenceLevel: oneOf(input.evidenceLevel, EVIDENCE_LEVELS, 'step.evidenceLevel'),
    evidence: validateEvidenceList(input.evidence),
  };
}

export function validateWorkflowTransition(input: unknown): WorkflowTransition {
  if (!isObject(input)) throw new Error('Invalid workflow transition.');
  const allowed = ['id', 'from', 'to', 'outcome', 'label', 'evidenceLevel', 'evidence'];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in workflow transition.');
  }
  return {
    id: explorerId(input.id, 'transition.id'),
    from: explorerId(input.from, 'transition.from'),
    to: explorerId(input.to, 'transition.to'),
    outcome: oneOf(input.outcome, WORKFLOW_OUTCOMES, 'transition.outcome'),
    label: safeText(input.label, 120, 'transition.label'),
    evidenceLevel: oneOf(input.evidenceLevel, EVIDENCE_LEVELS, 'transition.evidenceLevel'),
    evidence: validateEvidenceList(input.evidence),
  };
}

export function validateWorkflow(input: unknown): ArchWorkflow {
  if (!isObject(input)) throw new Error('Invalid workflow definition.');
  const allowed = [
    'id',
    'name',
    'category',
    'status',
    'summary',
    'entryPoint',
    'specIds',
    'knowledgeRefs',
    'steps',
    'transitions',
  ];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in workflow definition.');
  }
  const summaryObj = exactObject(input.summary, ['business', 'technical']);
  if (
    !Array.isArray(input.steps) ||
    input.steps.length === 0 ||
    input.steps.length > EXPLORER_LIMITS.maxStepsPerWorkflow
  ) {
    throw new Error('Workflow must define 1..80 steps.');
  }
  if (
    !Array.isArray(input.transitions) ||
    input.transitions.length > EXPLORER_LIMITS.maxTransitionsPerWorkflow
  ) {
    throw new Error('Invalid workflow transitions list.');
  }
  const steps = input.steps.map(validateWorkflowStep);
  const stepIds = new Set<string>();
  for (const s of steps) {
    if (stepIds.has(s.id)) throw new Error(`Duplicate workflow step ID: ${s.id}`);
    stepIds.add(s.id);
  }
  const entryPoint = explorerId(input.entryPoint, 'workflow.entryPoint');
  if (!stepIds.has(entryPoint)) {
    throw new Error(`Workflow entryPoint "${entryPoint}" does not match any step ID.`);
  }
  const transitions = input.transitions.map(validateWorkflowTransition);
  const trIds = new Set<string>();
  for (const t of transitions) {
    if (trIds.has(t.id)) throw new Error(`Duplicate workflow transition ID: ${t.id}`);
    if (!stepIds.has(t.from) || !stepIds.has(t.to)) {
      throw new Error(`Transition "${t.id}" references unknown step (${t.from} -> ${t.to}).`);
    }
    trIds.add(t.id);
  }
  return {
    id: slugId(input.id, 'workflow.id'),
    name: safeText(input.name, 140, 'workflow.name'),
    category: oneOf(input.category, WORKFLOW_CATEGORIES, 'workflow.category'),
    status: oneOf(input.status, WORKFLOW_STATUSES, 'workflow.status'),
    summary: {
      business: safeText(summaryObj.business, 1200, 'workflow.summary.business'),
      technical: safeText(summaryObj.technical, 1600, 'workflow.summary.technical'),
    },
    entryPoint,
    specIds: stringList(
      input.specIds,
      40,
      (s) => explorerId(s, 'workflow.specId'),
      'workflow.specIds'
    ),
    knowledgeRefs: stringList(
      input.knowledgeRefs,
      40,
      (p) => {
        const safe = validateSafeRepoPath(p, 'workflow.knowledgeRef');
        if (!safe.endsWith('.md')) throw new Error('Knowledge reference must be a .md path.');
        return safe;
      },
      'workflow.knowledgeRefs'
    ),
    steps,
    transitions,
  };
}

export function validateArchWorkflowsDocument(input: unknown): ArchWorkflowsDocument {
  const v = exactObject(input, ['schemaVersion', 'project', 'updatedAt', 'workflows']);
  if (v.schemaVersion !== 1) throw new Error('Unsupported arch.workflows.json schemaVersion.');
  if (!Array.isArray(v.workflows) || v.workflows.length > EXPLORER_LIMITS.maxWorkflows) {
    throw new Error('Invalid workflows list.');
  }
  const workflows = v.workflows.map(validateWorkflow);
  const ids = new Set<string>();
  for (const w of workflows) {
    if (ids.has(w.id)) throw new Error(`Duplicate workflow ID: ${w.id}`);
    ids.add(w.id);
  }
  return {
    schemaVersion: 1,
    project: safeText(v.project, 120, 'project'),
    updatedAt: instant(v.updatedAt),
    workflows,
  };
}

export interface LayoutNodePosition {
  x: number;
  y: number;
  pinned: boolean;
}

export interface LayoutView {
  nodes: Record<string, LayoutNodePosition>;
  viewport?: { x: number; y: number; zoom: number };
}

export interface ArchLayout {
  schemaVersion: 1;
  updatedAt: string;
  views: Record<string, LayoutView>;
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1_000_000) {
    throw new Error(`Invalid layout coordinate for ${field}.`);
  }
  return Math.round(value * 100) / 100;
}

export function validateArchLayout(input: unknown): ArchLayout {
  const v = exactObject(input, ['schemaVersion', 'updatedAt', 'views']);
  if (v.schemaVersion !== 1) throw new Error('Unsupported arch.layout.json schemaVersion.');
  if (!isObject(v.views)) throw new Error('Invalid layout views map.');
  const views: Record<string, LayoutView> = {};
  for (const [viewKey, rawView] of Object.entries(v.views)) {
    const safeKey = explorerId(viewKey, 'layout.viewKey');
    if (!isObject(rawView) || !isObject(rawView.nodes)) {
      throw new Error(`Invalid layout view "${safeKey}".`);
    }
    const nodes: Record<string, LayoutNodePosition> = {};
    for (const [nodeId, rawPos] of Object.entries(rawView.nodes)) {
      const safeNodeId = explorerId(nodeId, 'layout.nodeId');
      const pos = exactObject(rawPos, ['x', 'y', 'pinned']);
      if (typeof pos.pinned !== 'boolean') {
        throw new Error(`Invalid pinned boolean for ${safeNodeId}.`);
      }
      nodes[safeNodeId] = {
        x: finiteNumber(pos.x, `${safeNodeId}.x`),
        y: finiteNumber(pos.y, `${safeNodeId}.y`),
        pinned: pos.pinned,
      };
    }
    let viewport: LayoutView['viewport'];
    if (rawView.viewport !== undefined) {
      const vp = exactObject(rawView.viewport, ['x', 'y', 'zoom']);
      const zoom = finiteNumber(vp.zoom, `${safeKey}.viewport.zoom`);
      if (zoom <= 0.05 || zoom > 10) throw new Error('Invalid layout viewport zoom.');
      viewport = {
        x: finiteNumber(vp.x, `${safeKey}.viewport.x`),
        y: finiteNumber(vp.y, `${safeKey}.viewport.y`),
        zoom,
      };
    }
    views[safeKey] = { nodes, ...(viewport ? { viewport } : {}) };
  }
  return {
    schemaVersion: 1,
    updatedAt: instant(v.updatedAt),
    views,
  };
}

export interface ArchProposalModifyNode {
  id: string;
  reason: string;
  files?: string[];
  responsibility?: string;
}

export interface ArchProposal {
  schemaVersion: 1;
  id: string;
  title: string;
  objective: string;
  workflowId?: string;
  specId?: string;
  baselineCommit?: string;
  createdAt: string;
  author: string;
  status: 'planned';
  summary: {
    business: string;
    technical: string;
  };
  addNodes: ArchNode[];
  modifyNodes: ArchProposalModifyNode[];
  removeNodeIds: string[];
  addEdges: ArchEdge[];
  workflowChanges?: {
    addSteps?: WorkflowStep[];
    addTransitions?: WorkflowTransition[];
    modifyStepIds?: string[];
  };
}

export function validateArchProposal(input: unknown): ArchProposal {
  if (!isObject(input)) throw new Error('Invalid architecture proposal.');
  const allowed = [
    'schemaVersion',
    'id',
    'title',
    'objective',
    'workflowId',
    'specId',
    'baselineCommit',
    'createdAt',
    'author',
    'status',
    'summary',
    'addNodes',
    'modifyNodes',
    'removeNodeIds',
    'addEdges',
    'workflowChanges',
  ];
  if (Object.keys(input).some((k) => !allowed.includes(k))) {
    throw new Error('Unexpected field in architecture proposal.');
  }
  if (input.schemaVersion !== 1) throw new Error('Unsupported proposal schemaVersion.');
  if (input.status !== 'planned') {
    throw new Error('Architecture proposals must carry status "planned".');
  }
  const summaryObj = exactObject(input.summary, ['business', 'technical']);
  const addNodes = Array.isArray(input.addNodes)
    ? input.addNodes.map((n) => {
        const parsed = validateArchNode(n);
        // Proposals can NEVER claim planned nodes are already verified_code.
        return { ...parsed, verificationState: 'planned' as const };
      })
    : [];
  const addEdges = Array.isArray(input.addEdges)
    ? input.addEdges.map((e) => {
        const parsed = validateArchEdge(e);
        return { ...parsed, evidenceLevel: 'planned' as const };
      })
    : [];
  const modifyNodes: ArchProposalModifyNode[] = Array.isArray(input.modifyNodes)
    ? input.modifyNodes.map((raw) => {
        if (!isObject(raw)) throw new Error('Invalid modifyNodes entry.');
        return {
          id: explorerId(raw.id, 'modifyNode.id'),
          reason: safeText(raw.reason, 400, 'modifyNode.reason'),
          ...(raw.files !== undefined
            ? {
                files: stringList(
                  raw.files,
                  EXPLORER_LIMITS.maxFilesPerNode,
                  (f) => validateSafeRepoPath(f, 'modifyNode.file'),
                  'modifyNode.files'
                ),
              }
            : {}),
          ...(raw.responsibility !== undefined
            ? { responsibility: safeText(raw.responsibility, 600, 'modifyNode.responsibility') }
            : {}),
        };
      })
    : [];
  const removeNodeIds = stringList(
    input.removeNodeIds,
    100,
    (id) => explorerId(id, 'removeNodeId'),
    'removeNodeIds'
  );
  let workflowChanges: ArchProposal['workflowChanges'];
  if (input.workflowChanges !== undefined) {
    if (!isObject(input.workflowChanges)) throw new Error('Invalid workflowChanges.');
    workflowChanges = {
      ...(input.workflowChanges.addSteps !== undefined
        ? {
            addSteps: (input.workflowChanges.addSteps as unknown[]).map((s) => ({
              ...validateWorkflowStep(s),
              evidenceLevel: 'planned' as const,
            })),
          }
        : {}),
      ...(input.workflowChanges.addTransitions !== undefined
        ? {
            addTransitions: (input.workflowChanges.addTransitions as unknown[]).map((t) => ({
              ...validateWorkflowTransition(t),
              evidenceLevel: 'planned' as const,
            })),
          }
        : {}),
      ...(input.workflowChanges.modifyStepIds !== undefined
        ? {
            modifyStepIds: stringList(
              input.workflowChanges.modifyStepIds,
              40,
              (id) => explorerId(id, 'modifyStepId'),
              'modifyStepIds'
            ),
          }
        : {}),
    };
  }
  let baselineCommit: string | undefined;
  if (input.baselineCommit !== undefined) {
    if (
      typeof input.baselineCommit !== 'string' ||
      !/^[a-f0-9]{7,40}$/i.test(input.baselineCommit)
    ) {
      throw new Error('Invalid baselineCommit: expected Git SHA.');
    }
    baselineCommit = input.baselineCommit.toLowerCase();
  }
  return {
    schemaVersion: 1,
    id: slugId(input.id, 'proposal.id'),
    title: safeText(input.title, 160, 'proposal.title'),
    objective: safeText(input.objective, 600, 'proposal.objective'),
    ...(input.workflowId !== undefined
      ? { workflowId: slugId(input.workflowId, 'proposal.workflowId') }
      : {}),
    ...(input.specId !== undefined ? { specId: explorerId(input.specId, 'proposal.specId') } : {}),
    ...(baselineCommit !== undefined ? { baselineCommit } : {}),
    createdAt: instant(input.createdAt),
    author: shortText(input.author, 120),
    status: 'planned',
    summary: {
      business: safeText(summaryObj.business, 1200, 'proposal.summary.business'),
      technical: safeText(summaryObj.technical, 1600, 'proposal.summary.technical'),
    },
    addNodes,
    modifyNodes,
    removeNodeIds,
    addEdges,
    ...(workflowChanges ? { workflowChanges } : {}),
  };
}

export interface DiscoveredModule {
  path: string;
  layer: ArchLayer;
  domain: string;
  kind: ArchNodeKind;
  stack: string;
  symbols: string[];
  sha256: string;
}

export interface DiscoveredRelation {
  fromFile: string;
  toTarget: string;
  relation: ArchEdgeRelation;
  line: number;
  label: string;
  evidenceLevel: 'verified_code' | 'inferred';
}

export interface ArchScanCoverage {
  totalSourceFiles: number;
  scannedFiles: number;
  truncatedFiles: number;
  skippedSymlinks: number;
  skippedUnreadable: number;
  truncatedSuggestedNodes: number;
  truncatedSuggestedEdges: number;
  truncatedNodeFiles: number;
  astSupportedStacks: string[];
  nonAstFilesCount: number;
  warnings: string[];
}

export interface ArchScanResult {
  schemaVersion: 1;
  scannedAt: string;
  authority: 'none';
  scannerIsProposal: true;
  stacks: string[];
  manifests: string[];
  fileCount: number;
  skippedCount: number;
  coverage: ArchScanCoverage;
  modules: DiscoveredModule[];
  relations: DiscoveredRelation[];
  suggestedGraph: ArchGraph;
}

export interface VerificationFinding {
  code:
    | 'missing_file'
    | 'missing_symbol'
    | 'unverified_symbols'
    | 'partial_symbol_verification'
    | 'changed_file_digest'
    | 'unverified_edge'
    | 'missing_node_ref'
    | 'broken_transition'
    | 'unreachable_step'
    | 'stale_knowledge_ref'
    | 'missing_knowledge_ref'
    | 'unmapped_module';
  severity: 'error' | 'warning';
  targetId: string;
  message: string;
  file?: string;
}

export interface ArchVerificationReport {
  schemaVersion: 1;
  ok: boolean;
  checkedAt: string;
  divergences: VerificationFinding[];
  warnings: VerificationFinding[];
  summary: {
    nodesChecked: number;
    edgesChecked: number;
    divergencesCount: number;
    warningsCount: number;
  };
}

export interface WorkflowVerificationReport {
  schemaVersion: 1;
  ok: boolean;
  checkedAt: string;
  divergences: VerificationFinding[];
  warnings: VerificationFinding[];
  workflows: Array<{
    id: string;
    name: string;
    ok: boolean;
    stepsChecked: number;
    divergencesCount: number;
    warningsCount: number;
  }>;
  summary: {
    workflowsChecked: number;
    divergencesCount: number;
    warningsCount: number;
  };
}

export interface GitWorktreeDiff {
  branch: string;
  headCommit: string;
  baselineCommit: string;
  baselineValid: boolean;
  baselineWarning?: string;
  dirtyFiles: string[];
  addedFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  renamedFiles: Array<{ from: string; to: string }>;
}

export type ImpactStatus =
  | 'unchanged'
  | 'planned_implemented'
  | 'planned_partial'
  | 'planned_missing'
  | 'planned_modified'
  | 'planned_removed'
  | 'unplanned_addition'
  | 'unplanned_modification'
  | 'broken_reference';

export interface NodeLiveStatus {
  nodeId: string;
  impactStatus: ImpactStatus;
  modifiedInWorktree: boolean;
  qualityStatus: 'passed' | 'failed' | 'invalidated' | 'stale' | 'none';
  qualityRunIds: string[];
  inActiveContractScope: boolean;
  divergences: VerificationFinding[];
  knowledgeLinks: Array<{ path: string; title: string; reviewStatus: string }>;
  evidenceNote?: string;
}

export interface ImpactAnalysis {
  schemaVersion: 1;
  generatedAt: string;
  branch: string;
  headCommit: string;
  baselineCommit: string;
  baselineValid: boolean;
  baselineWarning?: string;
  proposalId: string | null;
  dirtyFiles: string[];
  addedFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  renamedFiles: Array<{ from: string; to: string }>;
  plannedImplemented: string[];
  plannedPartial: string[];
  plannedMissing: string[];
  plannedModified: string[];
  plannedRemoved: string[];
  unplannedAdditions: string[];
  unplannedModifications: string[];
  brokenReferences: string[];
  impactedWorkflowIds: string[];
  nodeStatuses: Record<string, NodeLiveStatus>;
}

export interface ExplorerKnowledgeNoteSummary {
  path: string;
  noteId: string;
  title: string;
  type: string;
  reviewStatus: string;
  visibility: 'project' | 'private';
  sha256: string;
  excerpt?: string;
}

export interface ExplorerAutonomousSummary {
  configPresent: boolean;
  preset: string;
  archGuard: {
    ok: boolean;
    violationCount: number;
    cycleCount: number;
    violations: Array<{
      rule: string;
      kind: string;
      fromFile: string;
      toTarget: string;
      message: string;
    }>;
  };
  pipelines: Array<{
    id: string;
    name: string;
    status: string;
    currentStage: string | null;
    checkpoints: number;
    isolatedCount: number;
    readyForHumanMergeReview: boolean;
  }>;
  memorySummary: {
    decisions: number;
    conventions: number;
    gateFailures: number;
  };
  boundedContextDiffs?: Array<{
    context: string;
    files: string[];
    violationCount: number;
  }>;
  latestDomainCoveragePct?: number | null;
  domainCoverageDeltaPct?: number | null;
  reviewActionsEnabled?: boolean;
}

export interface ExplorerSnapshot {
  schemaVersion: 1;
  generatedAt: string;
  project: string;
  liveMode: boolean;
  graphSource: 'committed' | 'scanner_preview';
  authority: 'none';
  graph: ArchGraph;
  workflows: ArchWorkflow[];
  proposals: ArchProposal[];
  selectedProposalId: string | null;
  layout: ArchLayout;
  elkLayouts: Record<string, Record<string, { x: number; y: number }>>;
  effectiveLayouts: Record<string, Record<string, LayoutNodePosition>>;
  impact: ImpactAnalysis;
  proposalImpacts: Record<string, ImpactAnalysis>;
  scanCoverage: ArchScanCoverage;
  archVerify: ArchVerificationReport;
  workflowVerify: WorkflowVerificationReport;
  stacks: string[];
  manifests: string[];
  control: unknown;
  runtime: unknown;
  quality: {
    specs: number;
    runs: number;
    passed: number;
    failed: number;
    invalidated: number;
    recentRuns: Array<{
      id: string;
      specId: string;
      finishedAt: string;
      passed: boolean;
      invalidReason: string | null;
    }>;
  };
  harness: Array<{
    runId: string;
    workflow: string;
    agent: string;
    status: string;
    effectiveStatus: string;
    attempt: number;
  }>;
  knowledge: {
    vaultInitialized: boolean;
    privateNotesOmitted: number;
    error?: string;
    notes: ExplorerKnowledgeNoteSummary[];
  };
  intelligence: {
    error?: string;
    patterns: Array<{
      patternId: string;
      kind: string;
      workflow: string;
      target: string;
      occurrences: number;
      recommendation: string;
    }>;
    metrics: unknown;
  };
  autonomous?: ExplorerAutonomousSummary;
}
