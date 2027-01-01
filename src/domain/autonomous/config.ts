// Pure unified autonomous harness configuration schema and routing logic (no Node/FS imports).
import { assertContextText } from '../context/retrieval.js';

export const PIPELINE_STAGE_IDS = [
  'spec_domain_docs',
  'domain_core',
  'adapters_contracts',
  'client_frontend_e2e',
] as const;
export type PipelineStageId = (typeof PIPELINE_STAGE_IDS)[number];

export const ARCH_PRESETS = ['hexagonal', 'modular-monolith', 'feature-sliced', 'custom'] as const;
export type ArchPreset = (typeof ARCH_PRESETS)[number];

export const MEMORY_HOOK_KINDS = ['onSessionCompact', 'onCheckpoint', 'onGateFailure'] as const;
export type MemoryHookKind = (typeof MEMORY_HOOK_KINDS)[number];

export const ALLOWED_COMMAND_PROGRAMS = new Set([
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'python',
  'python3',
  'pytest',
  'go',
  'cargo',
  'rustc',
  'mix',
  'dotnet',
  'mvn',
  'gradle',
  'make',
  'tsc',
  'eslint',
  'vitest',
]);

export interface SafeCommandSpec {
  id: string;
  program: string;
  args: string[];
  timeoutMs: number;
}

export interface ArchGuardRule {
  name: string;
  from: string;
  disallow: string[];
  allowOnly?: string[];
}

export interface DomainCoverageConfig {
  enabled: boolean;
  format: 'lcov' | 'coverage-summary-json' | 'jacoco-xml';
  reportPath: string;
  domainGlobs: string[];
  minLinePct: number;
}

export interface MutationGateConfig {
  enabled: boolean;
  tool: 'stryker-json' | 'pit-xml';
  reportPath: string;
  domainGlobs: string[];
  minScorePct: number;
}

export interface ContractsConfig {
  triggerPaths: string[];
  protectedPaths: string[];
  openApiSpecPath?: string | null;
  specGenerator: SafeCommandSpec | null;
  clientGenerator: SafeCommandSpec | null;
}

export interface WorkspaceSpec {
  id: string;
  path: string;
  dependsOn: string[];
  verifyCommands: SafeCommandSpec[];
}

export interface StageRouteSpec {
  preferredAgent: string;
  modelTier: 'reasoning' | 'balanced' | 'fast';
  rationale: string;
}

export interface KynUnifiedConfig {
  $schema?: string;
  schemaVersion: 1;
  execution: {
    autonomousMode: boolean;
    maxAutoFixRetries: number;
    rollbackOnFailure: boolean;
    requireHumanMergeReview: true;
  };
  memory: {
    dir: string;
    hooks: MemoryHookKind[];
  };
  architecture: {
    preset: ArchPreset;
    sourceRoot: string;
    domainDocsPath: string;
    forbidCycles: boolean;
    rules: ArchGuardRule[];
    frontendGeneratedPaths: string[];
    frontendModelPaths: string[];
  };
  gates: {
    tier1: SafeCommandSpec[];
    tier2: SafeCommandSpec[];
    tier3: SafeCommandSpec[];
    domainCoverage: DomainCoverageConfig | null;
    mutation?: MutationGateConfig | null;
  };
  contracts: ContractsConfig | null;
  monorepo: {
    workspaces: WorkspaceSpec[];
  };
  router: Record<PipelineStageId, StageRouteSpec>;
}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SENSITIVE_RE =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|id_(?:rsa|ed25519|ecdsa)|credentials(?:\..*)?|secrets?(?:\..*)?)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string
) {
  const extra = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (extra.length) {
    throw new Error(`Unknown field(s) in ${label}: ${extra.join(', ')}.`);
  }
}

export function validateSafeRelativePath(raw: unknown, field: string, allowGlob = false): string {
  if (typeof raw !== 'string') throw new Error(`Invalid ${field}: expected string.`);
  const trimmed = raw.trim().replace(/\\/g, '/');
  if (
    !trimmed ||
    trimmed.length > 240 ||
    trimmed.startsWith('/') ||
    /^[a-z]:/i.test(trimmed) ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    throw new Error(`Invalid ${field}: must be a safe relative path.`);
  }
  const normalized = trimmed.replace(/\/+$/, '');
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || SENSITIVE_RE.test(part)) {
      throw new Error(`Unsafe segment in ${field}: ${trimmed}.`);
    }
    if (!allowGlob && /[*?[\]{}]/.test(part)) {
      throw new Error(`Wildcard not allowed in ${field}: ${trimmed}.`);
    }
  }
  return normalized;
}

export function validateSafeCommand(input: unknown, field: string): SafeCommandSpec {
  if (!isRecord(input)) throw new Error(`Invalid ${field}: expected object.`);
  rejectUnknownKeys(input, ['id', 'program', 'args', 'timeoutMs'], field);
  if (typeof input.id !== 'string' || !SLUG_RE.test(input.id)) {
    throw new Error(`Invalid ${field}.id: expected slug.`);
  }
  if (typeof input.program !== 'string' || !ALLOWED_COMMAND_PROGRAMS.has(input.program)) {
    throw new Error(
      `Unsupported program in ${field}: "${String(input.program)}". Use an allowlisted executable without a shell.`
    );
  }
  if (!Array.isArray(input.args) || input.args.length > 32) {
    throw new Error(`Invalid ${field}.args: expected array up to 32 items.`);
  }
  const args = input.args.map((arg) => {
    if (typeof arg !== 'string' || arg.length > 1000 || /[\x00-\x1f\x7f]/.test(arg)) {
      throw new Error(`Invalid argument in ${field}.args.`);
    }
    assertContextText(arg);
    return arg;
  });
  const timeoutMs = input.timeoutMs === undefined ? 60000 : Number(input.timeoutMs);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
    throw new Error(`Invalid ${field}.timeoutMs: expected 100..300000.`);
  }
  return { id: input.id, program: input.program, args, timeoutMs };
}

function validateRule(input: unknown, index: number): ArchGuardRule {
  if (!isRecord(input)) throw new Error(`Invalid architecture.rules[${index}].`);
  rejectUnknownKeys(
    input,
    ['name', 'from', 'disallow', 'allowOnly'],
    `architecture.rules[${index}]`
  );
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) {
    throw new Error(`Invalid architecture.rules[${index}].name.`);
  }
  assertContextText(input.name);
  const from = validateSafeRelativePath(input.from, `architecture.rules[${index}].from`, true);
  if (!Array.isArray(input.disallow) || input.disallow.length > 40) {
    throw new Error(`Invalid architecture.rules[${index}].disallow.`);
  }
  const disallow = input.disallow.map((d) => {
    if (typeof d !== 'string' || !d.trim() || d.length > 240) {
      throw new Error(`Invalid disallow pattern in architecture.rules[${index}].`);
    }
    if (d.startsWith('external:')) return d.trim();
    return validateSafeRelativePath(d, `architecture.rules[${index}].disallow`, true);
  });
  let allowOnly: string[] | undefined;
  if (input.allowOnly !== undefined) {
    if (!Array.isArray(input.allowOnly) || input.allowOnly.length > 40) {
      throw new Error(`Invalid architecture.rules[${index}].allowOnly.`);
    }
    allowOnly = input.allowOnly.map((a) =>
      validateSafeRelativePath(a, `architecture.rules[${index}].allowOnly`, true)
    );
  }
  return {
    name: input.name.trim(),
    from,
    disallow,
    ...(allowOnly !== undefined ? { allowOnly } : {}),
  };
}

export function defaultStageRoutes(): Record<PipelineStageId, StageRouteSpec> {
  return {
    spec_domain_docs: {
      preferredAgent: 'codex',
      modelTier: 'reasoning',
      rationale:
        'Ubiquitous language, invariants and bounded-context modeling need deep reasoning.',
    },
    domain_core: {
      preferredAgent: 'codex',
      modelTier: 'reasoning',
      rationale:
        'Pure domain aggregates, value objects and TDD invariants benefit from strongest model.',
    },
    adapters_contracts: {
      preferredAgent: 'claude',
      modelTier: 'balanced',
      rationale:
        'Adapters, repositories and OpenAPI schemas balance precision with fast iteration.',
    },
    client_frontend_e2e: {
      preferredAgent: 'antigravity',
      modelTier: 'fast',
      rationale:
        'Generated client mapping, UI wiring and Playwright E2E iterate quickly with strict Tier 3 gates.',
    },
  };
}

export function defaultUnifiedConfig(
  preset: ArchPreset = 'hexagonal',
  autonomousMode = false
): KynUnifiedConfig {
  return {
    schemaVersion: 1,
    execution: {
      autonomousMode,
      maxAutoFixRetries: 3,
      rollbackOnFailure: true,
      requireHumanMergeReview: true,
    },
    memory: {
      dir: '.kyncode/memory',
      hooks: [...MEMORY_HOOK_KINDS],
    },
    architecture: {
      preset,
      sourceRoot: 'src',
      domainDocsPath: 'docs/domain',
      forbidCycles: true,
      rules: [],
      frontendGeneratedPaths: [],
      frontendModelPaths: [],
    },
    gates: {
      tier1: [],
      tier2: [],
      tier3: [],
      domainCoverage: null,
      mutation: null,
    },
    contracts: null,
    monorepo: {
      workspaces: [],
    },
    router: defaultStageRoutes(),
  };
}

function validateCommandList(value: unknown, field: string): SafeCommandSpec[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new Error(`Invalid ${field}: expected array up to 20 commands.`);
  }
  const commands = value.map((item, i) => validateSafeCommand(item, `${field}[${i}]`));
  if (new Set(commands.map((c) => c.id)).size !== commands.length) {
    throw new Error(`Duplicate command id in ${field}.`);
  }
  return commands;
}

function validateDomainCoverage(input: unknown): DomainCoverageConfig | null {
  if (input === undefined || input === null) return null;
  if (!isRecord(input)) throw new Error('Invalid gates.domainCoverage.');
  rejectUnknownKeys(
    input,
    ['enabled', 'format', 'reportPath', 'domainGlobs', 'minLinePct'],
    'gates.domainCoverage'
  );
  if (typeof input.enabled !== 'boolean') throw new Error('Invalid domainCoverage.enabled.');
  if (
    input.format !== 'lcov' &&
    input.format !== 'coverage-summary-json' &&
    input.format !== 'jacoco-xml'
  ) {
    throw new Error('Invalid domainCoverage.format.');
  }
  const reportPath = validateSafeRelativePath(input.reportPath, 'domainCoverage.reportPath');
  if (
    !Array.isArray(input.domainGlobs) ||
    !input.domainGlobs.length ||
    input.domainGlobs.length > 20
  ) {
    throw new Error('Invalid domainCoverage.domainGlobs.');
  }
  const domainGlobs = input.domainGlobs.map((g) =>
    validateSafeRelativePath(g, 'domainCoverage.domainGlobs', true)
  );
  const minLinePct = Number(input.minLinePct);
  if (!Number.isFinite(minLinePct) || minLinePct < 0 || minLinePct > 100) {
    throw new Error('Invalid domainCoverage.minLinePct: expected 0..100.');
  }
  return { enabled: input.enabled, format: input.format, reportPath, domainGlobs, minLinePct };
}

function validateMutationGate(input: unknown): MutationGateConfig | null {
  if (input === undefined || input === null) return null;
  if (!isRecord(input)) throw new Error('Invalid gates.mutation.');
  rejectUnknownKeys(
    input,
    ['enabled', 'tool', 'reportPath', 'domainGlobs', 'minScorePct'],
    'gates.mutation'
  );
  if (typeof input.enabled !== 'boolean') throw new Error('Invalid mutation.enabled.');
  if (input.tool !== 'stryker-json' && input.tool !== 'pit-xml') {
    throw new Error('Invalid mutation.tool: expected stryker-json or pit-xml.');
  }
  const reportPath = validateSafeRelativePath(input.reportPath, 'mutation.reportPath');
  if (
    !Array.isArray(input.domainGlobs) ||
    !input.domainGlobs.length ||
    input.domainGlobs.length > 20
  ) {
    throw new Error('Invalid mutation.domainGlobs.');
  }
  const domainGlobs = input.domainGlobs.map((g) =>
    validateSafeRelativePath(g, 'mutation.domainGlobs', true)
  );
  const minScorePct = Number(input.minScorePct);
  if (!Number.isFinite(minScorePct) || minScorePct < 0 || minScorePct > 100) {
    throw new Error('Invalid mutation.minScorePct: expected 0..100.');
  }
  return { enabled: input.enabled, tool: input.tool, reportPath, domainGlobs, minScorePct };
}

function validateContracts(input: unknown): ContractsConfig | null {
  if (input === undefined || input === null) return null;
  if (!isRecord(input)) throw new Error('Invalid contracts config.');
  rejectUnknownKeys(
    input,
    ['triggerPaths', 'protectedPaths', 'openApiSpecPath', 'specGenerator', 'clientGenerator'],
    'contracts'
  );
  if (!Array.isArray(input.triggerPaths) || input.triggerPaths.length > 40) {
    throw new Error('Invalid contracts.triggerPaths.');
  }
  if (!Array.isArray(input.protectedPaths) || input.protectedPaths.length > 40) {
    throw new Error('Invalid contracts.protectedPaths.');
  }
  return {
    triggerPaths: input.triggerPaths.map((p) =>
      validateSafeRelativePath(p, 'contracts.triggerPaths', true)
    ),
    protectedPaths: input.protectedPaths.map((p) =>
      validateSafeRelativePath(p, 'contracts.protectedPaths', true)
    ),
    ...(input.openApiSpecPath !== undefined && input.openApiSpecPath !== null
      ? {
          openApiSpecPath: validateSafeRelativePath(
            input.openApiSpecPath,
            'contracts.openApiSpecPath'
          ),
        }
      : { openApiSpecPath: null }),
    specGenerator:
      input.specGenerator === null || input.specGenerator === undefined
        ? null
        : validateSafeCommand(input.specGenerator, 'contracts.specGenerator'),
    clientGenerator:
      input.clientGenerator === null || input.clientGenerator === undefined
        ? null
        : validateSafeCommand(input.clientGenerator, 'contracts.clientGenerator'),
  };
}

function validateWorkspaces(input: unknown): WorkspaceSpec[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 40) {
    throw new Error('Invalid monorepo.workspaces.');
  }
  const workspaces = input.map((raw, i) => {
    if (!isRecord(raw)) throw new Error(`Invalid monorepo.workspaces[${i}].`);
    rejectUnknownKeys(
      raw,
      ['id', 'path', 'dependsOn', 'verifyCommands'],
      `monorepo.workspaces[${i}]`
    );
    if (typeof raw.id !== 'string' || !SLUG_RE.test(raw.id)) {
      throw new Error(`Invalid monorepo.workspaces[${i}].id.`);
    }
    const path = validateSafeRelativePath(raw.path, `monorepo.workspaces[${i}].path`);
    const dependsOn = Array.isArray(raw.dependsOn)
      ? [...new Set(raw.dependsOn.map((d) => String(d).trim()).filter(Boolean))]
      : [];
    return {
      id: raw.id,
      path,
      dependsOn,
      verifyCommands: validateCommandList(
        raw.verifyCommands,
        `monorepo.workspaces[${i}].verifyCommands`
      ),
    };
  });
  if (new Set(workspaces.map((w) => w.id)).size !== workspaces.length) {
    throw new Error('Duplicate workspace id in monorepo.workspaces.');
  }
  return workspaces;
}

export function validateUnifiedConfig(input: unknown): KynUnifiedConfig {
  if (!isRecord(input)) throw new Error('Invalid KynCode config: expected JSON object.');
  rejectUnknownKeys(
    input,
    [
      '$schema',
      'schemaVersion',
      'execution',
      'memory',
      'architecture',
      'gates',
      'contracts',
      'monorepo',
      'router',
    ],
    'config'
  );
  if (input.schemaVersion !== 1) throw new Error('Unsupported config schemaVersion (expected 1).');
  const schemaRef =
    input.$schema === undefined
      ? undefined
      : (() => {
          if (
            typeof input.$schema !== 'string' ||
            !input.$schema.trim() ||
            input.$schema.length > 300
          ) {
            throw new Error('Invalid $schema field.');
          }
          assertContextText(input.$schema);
          return input.$schema.trim();
        })();

  const execRaw = isRecord(input.execution) ? input.execution : {};
  rejectUnknownKeys(
    execRaw,
    ['autonomousMode', 'maxAutoFixRetries', 'rollbackOnFailure', 'requireHumanMergeReview'],
    'execution'
  );
  if (execRaw.requireHumanMergeReview === false) {
    throw new Error('Security invariant violation: requireHumanMergeReview cannot be disabled.');
  }
  const maxAutoFixRetries =
    execRaw.maxAutoFixRetries === undefined ? 3 : Number(execRaw.maxAutoFixRetries);
  if (!Number.isSafeInteger(maxAutoFixRetries) || maxAutoFixRetries < 1 || maxAutoFixRetries > 10) {
    throw new Error('Invalid execution.maxAutoFixRetries: expected 1..10.');
  }

  const memRaw = isRecord(input.memory) ? input.memory : {};
  rejectUnknownKeys(memRaw, ['dir', 'hooks'], 'memory');
  const hooks =
    memRaw.hooks === undefined
      ? [...MEMORY_HOOK_KINDS]
      : Array.isArray(memRaw.hooks)
        ? memRaw.hooks.map((h) => {
            if (!(MEMORY_HOOK_KINDS as readonly string[]).includes(String(h))) {
              throw new Error(`Unknown memory hook: ${String(h)}.`);
            }
            return h as MemoryHookKind;
          })
        : (() => {
            throw new Error('Invalid memory.hooks: expected array.');
          })();

  const archRaw = isRecord(input.architecture) ? input.architecture : {};
  rejectUnknownKeys(
    archRaw,
    [
      'preset',
      'sourceRoot',
      'domainDocsPath',
      'forbidCycles',
      'rules',
      'frontendGeneratedPaths',
      'frontendModelPaths',
    ],
    'architecture'
  );
  const preset = (archRaw.preset ?? 'hexagonal') as string;
  if (!(ARCH_PRESETS as readonly string[]).includes(preset)) {
    throw new Error(`Unknown architecture.preset: ${preset}.`);
  }
  const rulesRaw = archRaw.rules === undefined ? [] : archRaw.rules;
  if (!Array.isArray(rulesRaw) || rulesRaw.length > 50) {
    throw new Error('Invalid architecture.rules.');
  }

  const gatesRaw = isRecord(input.gates) ? input.gates : {};
  rejectUnknownKeys(gatesRaw, ['tier1', 'tier2', 'tier3', 'domainCoverage', 'mutation'], 'gates');

  const monoRaw = isRecord(input.monorepo) ? input.monorepo : {};
  rejectUnknownKeys(monoRaw, ['workspaces'], 'monorepo');

  const defaults = defaultStageRoutes();
  const routerRaw = isRecord(input.router) ? input.router : {};
  rejectUnknownKeys(routerRaw, PIPELINE_STAGE_IDS, 'router');
  const router = { ...defaults };
  for (const stage of PIPELINE_STAGE_IDS) {
    if (routerRaw[stage] === undefined) continue;
    const entry = routerRaw[stage];
    if (!isRecord(entry)) throw new Error(`Invalid router.${stage}.`);
    rejectUnknownKeys(entry, ['preferredAgent', 'modelTier', 'rationale'], `router.${stage}`);
    if (
      typeof entry.preferredAgent !== 'string' ||
      !entry.preferredAgent.trim() ||
      entry.preferredAgent.length > 64
    ) {
      throw new Error(`Invalid router.${stage}.preferredAgent.`);
    }
    if (
      entry.modelTier !== 'reasoning' &&
      entry.modelTier !== 'balanced' &&
      entry.modelTier !== 'fast'
    ) {
      throw new Error(`Invalid router.${stage}.modelTier.`);
    }
    if (
      typeof entry.rationale !== 'string' ||
      !entry.rationale.trim() ||
      entry.rationale.length > 300
    ) {
      throw new Error(`Invalid router.${stage}.rationale.`);
    }
    assertContextText(entry.rationale);
    router[stage] = {
      preferredAgent: entry.preferredAgent.trim(),
      modelTier: entry.modelTier,
      rationale: entry.rationale.trim(),
    };
  }

  return {
    ...(schemaRef !== undefined ? { $schema: schemaRef } : {}),
    schemaVersion: 1,
    execution: {
      autonomousMode: Boolean(execRaw.autonomousMode ?? false),
      maxAutoFixRetries,
      rollbackOnFailure:
        execRaw.rollbackOnFailure === undefined ? true : Boolean(execRaw.rollbackOnFailure),
      requireHumanMergeReview: true,
    },
    memory: {
      dir:
        memRaw.dir === undefined
          ? '.kyncode/memory'
          : validateSafeRelativePath(memRaw.dir, 'memory.dir'),
      hooks: [...new Set(hooks)],
    },
    architecture: {
      preset: preset as ArchPreset,
      sourceRoot:
        archRaw.sourceRoot === undefined
          ? 'src'
          : archRaw.sourceRoot === '.'
            ? '.'
            : validateSafeRelativePath(archRaw.sourceRoot, 'architecture.sourceRoot'),
      domainDocsPath:
        archRaw.domainDocsPath === undefined
          ? 'docs/domain'
          : validateSafeRelativePath(archRaw.domainDocsPath, 'architecture.domainDocsPath'),
      forbidCycles: archRaw.forbidCycles === undefined ? true : Boolean(archRaw.forbidCycles),
      rules: rulesRaw.map(validateRule),
      frontendGeneratedPaths: Array.isArray(archRaw.frontendGeneratedPaths)
        ? archRaw.frontendGeneratedPaths.map((p) =>
            validateSafeRelativePath(p, 'architecture.frontendGeneratedPaths', true)
          )
        : [],
      frontendModelPaths: Array.isArray(archRaw.frontendModelPaths)
        ? archRaw.frontendModelPaths.map((p) =>
            validateSafeRelativePath(p, 'architecture.frontendModelPaths', true)
          )
        : [],
    },
    gates: {
      tier1: validateCommandList(gatesRaw.tier1, 'gates.tier1'),
      tier2: validateCommandList(gatesRaw.tier2, 'gates.tier2'),
      tier3: validateCommandList(gatesRaw.tier3, 'gates.tier3'),
      domainCoverage: validateDomainCoverage(gatesRaw.domainCoverage),
      mutation: validateMutationGate(gatesRaw.mutation),
    },
    contracts: validateContracts(input.contracts),
    monorepo: {
      workspaces: validateWorkspaces(monoRaw.workspaces),
    },
    router,
  };
}

export function resolveStageRoute(
  config: KynUnifiedConfig,
  stage: PipelineStageId
): StageRouteSpec {
  return config.router[stage];
}
