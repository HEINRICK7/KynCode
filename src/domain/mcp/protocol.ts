// Pure MCP (2025-03-26) JSON-RPC 2.0 protocol types and typed tool catalog (no Node imports).

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  mutating: boolean;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'kyn_status',
    description: 'Return KynCode version, unified config status and project summary (read-only).',
    mutating: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'kyn_arch_guard',
    description: 'Enforce declarative architecture boundaries, presets and cycle prohibition.',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        preset: {
          type: 'string',
          enum: ['hexagonal', 'modular-monolith', 'feature-sliced', 'custom'],
        },
        sourceRoot: { type: 'string' },
        checkCycles: { type: 'boolean' },
      },
    },
  },
  {
    name: 'kyn_arch_scan',
    description: 'Discover project modules, stacks, manifests and AST relations (read-only).',
    mutating: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'kyn_arch_verify',
    description: 'Verify .kyncode/arch.graph.json against live code files, symbols and digests.',
    mutating: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'kyn_domain_check',
    description: 'Validate docs/domain/ glossary definitions, conflicts and missing contexts.',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        touched: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'kyn_memory_recall',
    description: 'Search local Markdown memory journal via deterministic BM25 (authority: none).',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string' },
        category: { type: 'string', enum: ['decision', 'convention', 'gate-failure'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        maxChars: { type: 'integer', minimum: 200, maximum: 100000 },
      },
    },
  },
  {
    name: 'kyn_memory_remember',
    description:
      'Append a sanitized decision, convention or gate-failure entry to .kyncode/memory/.',
    mutating: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['category', 'title', 'summary'],
      properties: {
        category: { type: 'string', enum: ['decision', 'convention', 'gate-failure'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        rationale: { type: 'string' },
        boundedContext: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'kyn_contracts_check',
    description: 'Check contract sync lockfile for backend trigger drift and AI manual edits.',
    mutating: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'kyn_contracts_diff',
    description: 'Run semantic OpenAPI 3.x breaking-change diff against the baseline snapshot.',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        basePath: { type: 'string' },
        currentPath: { type: 'string' },
      },
    },
  },
  {
    name: 'kyn_gates_plan',
    description: 'List configured tiered quality gates without executing any commands.',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tier: { type: 'string', enum: ['1', '2', '3', 'all'] },
      },
    },
  },
  {
    name: 'kyn_gates_run',
    description: 'Execute allowlisted tiered quality gates and store a sanitized receipt.',
    mutating: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tier: { type: 'string', enum: ['1', '2', '3', 'all'] },
      },
    },
  },
  {
    name: 'kyn_runner_affected',
    description: 'Compute directly and transitively affected monorepo workspaces.',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        base: { type: 'string' },
        all: { type: 'boolean' },
      },
    },
  },
  {
    name: 'kyn_pipeline_status',
    description: 'List or inspect staged autonomous pipeline state, checkpoints and rollbacks.',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string' },
      },
    },
  },
  {
    name: 'kyn_router_plan',
    description:
      'Recommend agent profile and model tier per stage (optional ROI data-driven mode).',
    mutating: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        stage: {
          type: 'string',
          enum: ['spec_domain_docs', 'domain_core', 'adapters_contracts', 'client_frontend_e2e'],
        },
        dataDriven: { type: 'boolean' },
      },
    },
  },
  {
    name: 'kyn_metrics_report',
    description: 'Aggregate local ROI metrics (violations blocked, rollbacks, per-agent rework).',
    mutating: false,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
];

export function buildMcpClientConfig(
  nodeExecPath: string,
  cliEntryPath: string,
  projectRoot: string,
  readOnly: boolean
) {
  const args = [cliEntryPath, 'mcp', 'serve', '--project', projectRoot];
  if (readOnly) args.push('--read-only');
  return {
    mcpServers: {
      kyncode: {
        command: nodeExecPath,
        args,
      },
    },
  };
}
