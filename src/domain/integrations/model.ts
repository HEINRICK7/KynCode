// Pure integration catalog, validation, skill adaptation and sync planning (no Node/FS imports).

export const OFFICIAL_AGENTS = ['codex', 'claude', 'kiro', 'antigravity'] as const;
export type OfficialAgentId = (typeof OFFICIAL_AGENTS)[number];

export const AGENT_PROFILES = [
  'generic',
  'codex',
  'claude',
  'kiro',
  'antigravity',
  'opencode',
  'orca',
] as const;
export type AgentProfileId = (typeof AGENT_PROFILES)[number];

export const CENTRAL_SKILLS = [
  'kyncode',
  'kyncode-governance',
  'kyncode-explorer',
  'kyncode-design-review',
] as const;
export type CentralSkillId = (typeof CENTRAL_SKILLS)[number];

export type IntegrationScope = 'project' | 'user' | 'all';
export type SkillTargetId = OfficialAgentId | 'shared';
export type SkillDirScope = 'project' | 'user';

export const MANAGED_SKILL_MANIFEST_FILE = '.kyncode-skill.json';

export const CANONICAL_BRIDGE_PATHS = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.kiro/steering/kyncode.md',
] as const;
export type BridgePath = (typeof CANONICAL_BRIDGE_PATHS)[number];

export interface AgentIntegrationSpec {
  id: OfficialAgentId;
  displayName: string;
  profile: AgentProfileId;
  bridges: readonly BridgePath[];
  projectSkillsDir: string;
  userSkillsDir: string;
  sharedUserSkillsDir: string | null;
  hooksInspectPath: string;
  cliCommands: readonly string[];
  runtimeGatewaySupported: boolean;
  instructionNote: string;
}

export const AGENT_INTEGRATION_SPECS: Record<OfficialAgentId, AgentIntegrationSpec> = {
  codex: {
    id: 'codex',
    displayName: 'Codex',
    profile: 'codex',
    bridges: ['AGENTS.md'],
    projectSkillsDir: '.codex/skills',
    userSkillsDir: '.codex/skills',
    sharedUserSkillsDir: '.agents/skills',
    hooksInspectPath: '.codex/hooks.json',
    cliCommands: ['codex'],
    runtimeGatewaySupported: true,
    instructionNote: 'AGENTS.md + .codex/skills (and shared ~/.agents/skills)',
  },
  claude: {
    id: 'claude',
    displayName: 'Claude Code',
    profile: 'claude',
    bridges: ['CLAUDE.md'],
    projectSkillsDir: '.claude/skills',
    userSkillsDir: '.claude/skills',
    sharedUserSkillsDir: null,
    hooksInspectPath: '.claude/settings.json',
    cliCommands: ['claude'],
    runtimeGatewaySupported: true,
    instructionNote: 'CLAUDE.md + .claude/skills',
  },
  kiro: {
    id: 'kiro',
    displayName: 'Kiro',
    profile: 'kiro',
    bridges: ['.kiro/steering/kyncode.md', 'AGENTS.md'],
    projectSkillsDir: '.kiro/skills',
    userSkillsDir: '.kiro/skills',
    sharedUserSkillsDir: null,
    hooksInspectPath: '.kiro/hooks/orca-agent-status.json',
    cliCommands: ['kiro-cli', 'kiro'],
    runtimeGatewaySupported: false,
    instructionNote: '.kiro/steering/kyncode.md (inclusion: always) + AGENTS.md + .kiro/skills',
  },
  antigravity: {
    id: 'antigravity',
    displayName: 'Antigravity',
    profile: 'antigravity',
    bridges: ['GEMINI.md', 'AGENTS.md'],
    projectSkillsDir: '.agents/skills',
    userSkillsDir: '.gemini/config/skills',
    sharedUserSkillsDir: '.agents/skills',
    hooksInspectPath: '.gemini/config/hooks.json',
    cliCommands: ['agy'],
    runtimeGatewaySupported: false,
    instructionNote: 'GEMINI.md + AGENTS.md + .agents/skills (global ~/.gemini/config/skills)',
  },
};

export interface ManagedSkillManifest {
  schemaVersion: 1;
  managedBy: 'kyncode';
  skillId: CentralSkillId;
  target: SkillTargetId;
  kyncodeVersion: string;
  files: Record<string, string>;
}

export interface DesiredSkillFile {
  relativePath: string;
  content: string;
  sha256: string;
}

export interface ExistingSkillDirState {
  kind: 'missing' | 'directory' | 'symlink' | 'non_directory';
  hasSymlink: boolean;
  manifest: ManagedSkillManifest | null;
  invalidManifest: boolean;
  files: Record<string, string>;
}

export type SkillSyncStatus =
  | 'create'
  | 'update'
  | 'up_to_date'
  | 'modified_locally'
  | 'unmanaged_conflict'
  | 'symlink_refused';

export function isOfficialAgentId(value: string): value is OfficialAgentId {
  return (OFFICIAL_AGENTS as readonly string[]).includes(value);
}

export function isCentralSkillId(value: string): value is CentralSkillId {
  return (CENTRAL_SKILLS as readonly string[]).includes(value);
}

export function isSkillTargetId(value: string): value is SkillTargetId {
  return value === 'shared' || isOfficialAgentId(value);
}

export function parseOfficialAgents(value?: string): OfficialAgentId[] {
  if (value === undefined || value.trim() === '' || value.trim().toLowerCase() === 'all') {
    return [...OFFICIAL_AGENTS];
  }
  const tokens = value.split(',').map((item) => item.trim().toLowerCase());
  const selected: OfficialAgentId[] = [];
  for (const token of tokens) {
    if (!token || !isOfficialAgentId(token)) {
      throw new Error(
        `Unknown official agent "${token}". Supported values: all, ${OFFICIAL_AGENTS.join(', ')}.`
      );
    }
    if (!selected.includes(token)) selected.push(token);
  }
  if (!selected.length) {
    throw new Error(`Select at least one official agent: ${OFFICIAL_AGENTS.join(', ')}.`);
  }
  return selected;
}

export function parseIntegrationScope(value?: string): IntegrationScope {
  if (value === undefined || value.trim() === '') return 'project';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'project' || normalized === 'user' || normalized === 'all') {
    return normalized;
  }
  throw new Error(`Unknown integration scope "${value}". Supported values: project, user, all.`);
}

export function bridgesForAgents(agents: readonly OfficialAgentId[]): BridgePath[] {
  const needed = new Set<BridgePath>();
  for (const agent of agents) {
    for (const bridge of AGENT_INTEGRATION_SPECS[agent].bridges) {
      needed.add(bridge);
    }
  }
  return CANONICAL_BRIDGE_PATHS.filter((path) => needed.has(path));
}

export function validateSkillRelativePath(rel: string): string {
  if (
    typeof rel !== 'string' ||
    !rel.length ||
    rel.length > 200 ||
    rel.startsWith('/') ||
    /[\\:\x00-\x1f\x7f]/.test(rel)
  ) {
    throw new Error('Skill relative path must be a safe POSIX relative path.');
  }
  const segments = rel.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw new Error(`Unsafe skill relative path segment: ${rel}`);
    }
  }
  return rel;
}

export function validateManagedManifest(raw: unknown): ManagedSkillManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    obj.schemaVersion !== 1 ||
    obj.managedBy !== 'kyncode' ||
    typeof obj.skillId !== 'string' ||
    !isCentralSkillId(obj.skillId) ||
    typeof obj.target !== 'string' ||
    !isSkillTargetId(obj.target) ||
    typeof obj.kyncodeVersion !== 'string' ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(obj.kyncodeVersion) ||
    !obj.files ||
    typeof obj.files !== 'object' ||
    Array.isArray(obj.files)
  ) {
    return null;
  }
  const files: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj.files as Record<string, unknown>)) {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return null;
    try {
      validateSkillRelativePath(key);
    } catch {
      return null;
    }
    files[key] = value;
  }
  return {
    schemaVersion: 1,
    managedBy: 'kyncode',
    skillId: obj.skillId,
    target: obj.target,
    kyncodeVersion: obj.kyncodeVersion,
    files,
  };
}

export function adaptSkillMarkdown(
  skillId: CentralSkillId,
  target: SkillTargetId,
  markdown: string
): string {
  const base = markdown.endsWith('\n') ? markdown : markdown + '\n';
  const marker = `<!-- kyncode:adapter skill=${skillId} target=${target} -->`;
  if (target === 'shared') {
    return [
      base.trimEnd(),
      '',
      marker,
      '## Native Agent Integration (shared `.agents/skills`)',
      '',
      '- Use this skill across clients discovering `.agents/skills/` (Codex, Antigravity, Orca).',
      '- Select your real profile with `kyn prepare --task "<task>" --agent <codex|antigravity|claude|kiro|orca|opencode|generic>` and `kyn harness start --agent <profile>`.',
      '- Always run `kyn --version`, `kyn --help`, and `kyn doctor` first to discover the installed version and commands.',
      '- Keep Project Explorer visual maps in sync: `kyn arch scan` (read-only proposal) -> `kyn arch propose` before structural edits -> `kyn arch apply` / `kyn workflow apply` after edits -> `kyn arch verify` & `kyn workflow verify`.',
      '- Preserve existing host hooks and manual permissions. Never enable bypass flags or self-approve reviews.',
      '',
    ].join('\n');
  }
  const spec = AGENT_INTEGRATION_SPECS[target];
  const runtimeNote = spec.runtimeGatewaySupported
    ? `Native Runtime gateway adapter exists for \`${spec.id}\` (opt-in via \`kyn runtime bind\`); preserve existing \`~/${spec.hooksInspectPath}\` entries.`
    : `Native Runtime hook gateway is not currently implemented for \`${spec.id}\`; rely on cooperative contracts, quality gates, and host permissions while preserving \`~/${spec.hooksInspectPath}\`.`;
  return [
    base.trimEnd(),
    '',
    marker,
    `## Native Agent Integration (${spec.displayName})`,
    '',
    `- **Profile:** pass \`--agent ${spec.profile}\` to \`kyn prepare\` and \`kyn harness start\`.`,
    `- **Native paths:** ${spec.instructionNote}.`,
    `- **Discovery:** run \`kyn --version\`, \`kyn --help\`, and \`kyn doctor --agents ${spec.id}\` before editing.`,
    '- **Project Explorer:** treat `kyn arch scan` as a read-only proposal, register structural changes with `kyn arch propose`, update `.kyncode/arch.{graph,workflows}.json` from real code evidence via `kyn arch apply` / `kyn workflow apply`, and verify with `kyn arch verify && kyn workflow verify`.',
    `- **Hooks & permissions:** ${runtimeNote} Never enable unrestricted/bypass permission flags or overwrite existing host hooks.`,
    '',
  ].join('\n');
}

export function planSkillSync(
  desiredFiles: readonly DesiredSkillFile[],
  expected: { skillId: CentralSkillId; target: SkillTargetId; kyncodeVersion: string },
  existing: ExistingSkillDirState,
  adoptUnmanaged: boolean
): SkillSyncStatus {
  if (existing.kind === 'symlink' || existing.hasSymlink) return 'symlink_refused';
  if (existing.kind === 'missing') return 'create';
  if (existing.kind === 'non_directory') return 'unmanaged_conflict';
  const manifest = existing.manifest;
  if (
    !manifest ||
    existing.invalidManifest ||
    manifest.skillId !== expected.skillId ||
    manifest.target !== expected.target
  ) {
    return adoptUnmanaged ? 'update' : 'unmanaged_conflict';
  }
  const desiredByPath = new Map(desiredFiles.map((file) => [file.relativePath, file.sha256]));
  for (const [rel, previousSha] of Object.entries(manifest.files)) {
    const currentSha = existing.files[rel];
    if (
      currentSha !== undefined &&
      currentSha !== previousSha &&
      currentSha !== desiredByPath.get(rel)
    ) {
      return 'modified_locally';
    }
  }
  for (const [rel, desiredSha] of desiredByPath.entries()) {
    const currentSha = existing.files[rel];
    const previousSha = manifest.files[rel];
    if (
      currentSha !== undefined &&
      currentSha !== desiredSha &&
      previousSha !== undefined &&
      currentSha !== previousSha
    ) {
      return 'modified_locally';
    }
    if (currentSha !== undefined && previousSha === undefined && currentSha !== desiredSha) {
      return 'modified_locally';
    }
  }
  const manifestKeys = Object.keys(manifest.files).sort();
  const desiredKeys = [...desiredByPath.keys()].sort();
  const sameKeySet =
    manifestKeys.length === desiredKeys.length &&
    manifestKeys.every((key, index) => key === desiredKeys[index]);
  const allMatch =
    sameKeySet &&
    manifest.kyncodeVersion === expected.kyncodeVersion &&
    desiredFiles.every((file) => existing.files[file.relativePath] === file.sha256);
  return allMatch ? 'up_to_date' : 'update';
}
