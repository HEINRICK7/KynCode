export type EvidenceLevel =
  | 'verified_code'
  | 'observed_runtime'
  | 'planned'
  | 'inferred'
  | 'inconsistent';

export interface EvidenceRecord {
  source: string;
  file?: string;
  line?: number;
  symbol?: string;
  digest?: string;
  note?: string;
}

export interface ArchNode {
  id: string;
  label: string;
  kind: string;
  layer: string;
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
  relation: string;
  label: string;
  reason: string;
  evidenceLevel: EvidenceLevel;
  evidence: EvidenceRecord[];
}

export interface ArchGraph {
  schemaVersion: 1;
  project: string;
  updatedAt: string;
  domains: Array<{ id: string; label: string; description: string }>;
  nodes: ArchNode[];
  edges: ArchEdge[];
}

export interface WorkflowStep {
  id: string;
  label: string;
  kind: string;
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
  outcome: string;
  label: string;
  evidenceLevel: EvidenceLevel;
  evidence: EvidenceRecord[];
}

export interface ArchWorkflow {
  id: string;
  name: string;
  category: string;
  status: string;
  summary: { business: string; technical: string };
  entryPoint: string;
  specIds: string[];
  knowledgeRefs: string[];
  steps: WorkflowStep[];
  transitions: WorkflowTransition[];
}

export interface ArchProposal {
  id: string;
  title: string;
  objective: string;
  workflowId?: string;
  specId?: string;
  baselineCommit?: string;
  createdAt: string;
  author: string;
  status: 'planned';
  summary: { business: string; technical: string };
  addNodes: ArchNode[];
  modifyNodes: Array<{ id: string; reason: string; files?: string[]; responsibility?: string }>;
  removeNodeIds: string[];
  addEdges: ArchEdge[];
}

export interface LayoutNodePosition {
  x: number;
  y: number;
  pinned: boolean;
}

export interface VerificationFinding {
  code: string;
  severity: 'error' | 'warning';
  targetId: string;
  message: string;
  file?: string;
}

export interface NodeLiveStatus {
  nodeId: string;
  impactStatus: string;
  modifiedInWorktree: boolean;
  qualityStatus: 'passed' | 'failed' | 'invalidated' | 'stale' | 'none';
  qualityRunIds: string[];
  inActiveContractScope: boolean;
  divergences: VerificationFinding[];
  knowledgeLinks: Array<{ path: string; title: string; reviewStatus: string }>;
  evidenceNote?: string;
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

export interface ImpactAnalysis {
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

export interface ControlContractRow {
  id: string;
  agent: string;
  attempt: number;
  status: string;
  usage: { tracked: boolean; tokens: number; costMicros: number };
  auditUnavailable?: boolean;
  audit?: { ready: boolean; blockers: string[] };
  evidenceState?: string;
  conflicts: unknown[];
}

export interface RuntimeBindingRow {
  id: string;
  provider: string;
  attempt: number;
  allowed: number;
  denied: number;
  reviewRequired: number;
  observedPosts: number;
  unmatched: number;
  reviews: Array<{ signed: boolean }>;
  status: string;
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
  layout: {
    schemaVersion: 1;
    updatedAt: string;
    views: Record<string, { nodes: Record<string, LayoutNodePosition> }>;
  };
  elkLayouts: Record<string, Record<string, { x: number; y: number }>>;
  effectiveLayouts: Record<string, Record<string, LayoutNodePosition>>;
  impact: ImpactAnalysis;
  proposalImpacts: Record<string, ImpactAnalysis>;
  scanCoverage: ArchScanCoverage;
  archVerify: {
    ok: boolean;
    divergences: VerificationFinding[];
    warnings: VerificationFinding[];
    summary: {
      nodesChecked: number;
      edgesChecked: number;
      divergencesCount: number;
      warningsCount: number;
    };
  };
  workflowVerify: {
    ok: boolean;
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
  };
  stacks: string[];
  manifests: string[];
  control: { generatedAt?: string; total: number; contracts: ControlContractRow[] };
  runtime: { bindings: RuntimeBindingRow[] };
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
    notes: Array<{
      path: string;
      noteId: string;
      title: string;
      type: string;
      reviewStatus: string;
      visibility: 'project' | 'private';
      sha256: string;
      excerpt?: string;
    }>;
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
    metrics: {
      coverage?: { workflowCoverageRatio?: number | null; approvedNotes?: number };
      obsolescence?: { staleNotes?: number; stalenessRatio?: number | null };
    } | null;
  };
  autonomous?: {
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
  };
}

export type ExplorerView = 'architecture' | 'workflows' | 'impact' | 'quality' | 'knowledge';
export type ExplorerMode = 'current' | 'planned' | 'compare';
export type ExplanationMode = 'business' | 'technical';
export type CompareFocus = 'before' | 'after' | 'compare';

export interface SelectedItem {
  kind: 'node' | 'step' | 'edge';
  id: string;
  title: string;
  subtitle: string;
  evidenceLevel: EvidenceLevel;
  responsibility: string;
  businessText?: string;
  technicalText?: string;
  inputs?: string[];
  outputs?: string[];
  businessRules?: string[];
  files?: string[];
  symbols?: string[];
  tests?: string[];
  evidence?: EvidenceRecord[];
  liveStatus?: NodeLiveStatus;
  connectedEdges?: Array<{ direction: 'in' | 'out'; label: string; target: string; level: string }>;
  reason?: string;
}
