import {
  AGENT_INTEGRATION_SPECS,
  AGENT_PROFILES,
  adaptSkillMarkdown,
  planSkillSync,
  type BridgePath,
  type CentralSkillId,
  type DesiredSkillFile,
  type ExistingSkillDirState,
  type IntegrationScope,
  type ManagedSkillManifest,
  type OfficialAgentId,
  type SkillDirScope,
  type SkillSyncStatus,
  type SkillTargetId,
} from '../../domain/integrations/model.js';
import {
  bootstrapGovernance,
  inspectGovernance,
  type ProjectFiles,
  type ProjectPath,
} from '../governance/workspace.js';

export interface SkillBundleFile {
  relativePath: string;
  content: string;
}

export interface SkillBundle {
  id: CentralSkillId;
  files: SkillBundleFile[];
}

export interface SkillSourcePort {
  root: string;
  version: string;
  loadAll(): Promise<SkillBundle[]>;
}

export interface SkillTargetStorePort {
  inspect(
    scope: SkillDirScope,
    baseRelativeDir: string,
    skillId: CentralSkillId
  ): Promise<ExistingSkillDirState>;
  write(
    scope: SkillDirScope,
    baseRelativeDir: string,
    skillId: CentralSkillId,
    files: SkillBundleFile[],
    manifest: ManagedSkillManifest
  ): Promise<void>;
  describePath(scope: SkillDirScope, baseRelativeDir: string): string;
}

export interface CliProbeResult {
  installed: boolean;
  command: string | null;
  version: string | null;
}

export interface HookProbeResult {
  path: string;
  status: 'present_preserved' | 'absent';
  modifiedByKyncode: false;
}

export interface HostProbePort {
  probeCli(commands: readonly string[]): Promise<CliProbeResult>;
  probeHooks(relativeHomePath: string): Promise<HookProbeResult>;
}

export type HashFn = (content: string) => string;

interface SkillTargetPlan {
  scope: SkillDirScope;
  baseRelativeDir: string;
  target: SkillTargetId;
  owners: OfficialAgentId[];
}

export interface SkillSyncReportItem {
  scope: SkillDirScope;
  baseDir: string;
  skillId: CentralSkillId;
  target: SkillTargetId;
  owners: OfficialAgentId[];
  status: SkillSyncStatus;
  written: boolean;
}

export interface SkillCheckItem {
  skillId: CentralSkillId;
  target: SkillTargetId;
  status: SkillSyncStatus;
  ready: boolean;
  installedVersion?: string | null;
  versionDrift?: boolean;
}

export interface SkillDirCheck {
  path: string;
  ready: boolean;
  skills: SkillCheckItem[];
}

export interface AgentDoctorReport {
  id: OfficialAgentId;
  displayName: string;
  profile: string;
  runtimeGatewaySupported: boolean;
  bridges: { path: BridgePath; ready: boolean }[];
  projectSkills: SkillDirCheck;
  userSkills: SkillDirCheck;
  sharedUserSkills: SkillDirCheck | null;
  cli: CliProbeResult | null;
  hooks: HookProbeResult;
}

export interface SetupIntegrationsInput {
  agents: readonly OfficialAgentId[];
  scope: IntegrationScope;
  installSkills: boolean;
  adoptSkills: boolean;
}

export interface SetupIntegrationsResult {
  kyncodeVersion: string;
  scope: IntegrationScope;
  agents: OfficialAgentId[];
  changed: ProjectPath[];
  bridges: { path: BridgePath; ready: boolean }[];
  skills: SkillSyncReportItem[];
  warnings: string[];
}

export interface DoctorIntegrationsInput {
  agents: readonly OfficialAgentId[];
  scope: IntegrationScope;
  checkCli: boolean;
}

export interface DoctorIntegrationsResult {
  ready: boolean;
  policy: { path: string; ready: boolean };
  bridges: { path: BridgePath; ready: boolean }[];
  kyncodeVersion: string;
  scope: IntegrationScope;
  skillsSource: string;
  profiles: string[];
  integrations: Record<OfficialAgentId, AgentDoctorReport>;
  warnings: string[];
}

function projectTargetFor(agent: OfficialAgentId): SkillTargetId {
  return AGENT_INTEGRATION_SPECS[agent].projectSkillsDir === '.agents/skills' ? 'shared' : agent;
}

function buildSkillTargets(
  agents: readonly OfficialAgentId[],
  scope: IntegrationScope
): SkillTargetPlan[] {
  const targets: SkillTargetPlan[] = [];
  if (scope === 'project' || scope === 'all') {
    for (const agent of agents) {
      const spec = AGENT_INTEGRATION_SPECS[agent];
      targets.push({
        scope: 'project',
        baseRelativeDir: spec.projectSkillsDir,
        target: projectTargetFor(agent),
        owners: [agent],
      });
    }
  }
  if (scope === 'user' || scope === 'all') {
    let sharedOwners: OfficialAgentId[] = [];
    let sharedDir: string | null = null;
    for (const agent of agents) {
      const spec = AGENT_INTEGRATION_SPECS[agent];
      targets.push({
        scope: 'user',
        baseRelativeDir: spec.userSkillsDir,
        target: agent,
        owners: [agent],
      });
      if (spec.sharedUserSkillsDir) {
        sharedDir = spec.sharedUserSkillsDir;
        if (!sharedOwners.includes(agent)) sharedOwners = [...sharedOwners, agent];
      }
    }
    if (sharedDir && sharedOwners.length) {
      targets.push({
        scope: 'user',
        baseRelativeDir: sharedDir,
        target: 'shared',
        owners: sharedOwners,
      });
    }
  }
  return targets;
}

export class IntegrationService {
  constructor(
    private readonly projectFiles: ProjectFiles,
    private readonly skillSource: SkillSourcePort,
    private readonly skillStore: SkillTargetStorePort,
    private readonly hostProbe: HostProbePort,
    private readonly hash: HashFn
  ) {}

  private adaptBundle(bundle: SkillBundle, target: SkillTargetId): DesiredSkillFile[] {
    return bundle.files.map((file) => {
      const content =
        file.relativePath === 'SKILL.md'
          ? adaptSkillMarkdown(bundle.id, target, file.content)
          : file.content;
      return {
        relativePath: file.relativePath,
        content,
        sha256: this.hash(content),
      };
    });
  }

  private manifestFor(
    skillId: CentralSkillId,
    target: SkillTargetId,
    desiredFiles: readonly DesiredSkillFile[]
  ): ManagedSkillManifest {
    const files: Record<string, string> = {};
    for (const file of desiredFiles) files[file.relativePath] = file.sha256;
    return {
      schemaVersion: 1,
      managedBy: 'kyncode',
      skillId,
      target,
      kyncodeVersion: this.skillSource.version,
      files,
    };
  }

  async setup(input: SetupIntegrationsInput): Promise<SetupIntegrationsResult> {
    const agents = [...input.agents];
    const warnings: string[] = [];
    const skillReport: SkillSyncReportItem[] = [];
    const plannedWrites: {
      plan: SkillTargetPlan;
      bundle: SkillBundle;
      desiredFiles: DesiredSkillFile[];
      status: SkillSyncStatus;
    }[] = [];

    if (input.installSkills) {
      const bundles = await this.skillSource.loadAll();
      const targets = buildSkillTargets(agents, input.scope);
      for (const plan of targets) {
        for (const bundle of bundles) {
          const desiredFiles = this.adaptBundle(bundle, plan.target);
          const existing = await this.skillStore.inspect(
            plan.scope,
            plan.baseRelativeDir,
            bundle.id
          );
          const status = planSkillSync(
            desiredFiles,
            {
              skillId: bundle.id,
              target: plan.target,
              kyncodeVersion: this.skillSource.version,
            },
            existing,
            input.adoptSkills
          );
          if (status === 'symlink_refused') {
            throw new Error(
              `Refusing to follow symlink at ${this.skillStore.describePath(plan.scope, plan.baseRelativeDir)}/${bundle.id}`
            );
          }
          plannedWrites.push({ plan, bundle, desiredFiles, status });
        }
      }
    }

    let changed: ProjectPath[] = [];
    if (input.scope !== 'user') {
      const governance = await bootstrapGovernance(this.projectFiles, { agents });
      changed = governance.changed;
    }

    for (const item of plannedWrites) {
      const baseDir = this.skillStore.describePath(item.plan.scope, item.plan.baseRelativeDir);
      let written = false;
      if (item.status === 'create' || item.status === 'update') {
        const manifest = this.manifestFor(item.bundle.id, item.plan.target, item.desiredFiles);
        await this.skillStore.write(
          item.plan.scope,
          item.plan.baseRelativeDir,
          item.bundle.id,
          item.desiredFiles.map(({ relativePath, content }) => ({ relativePath, content })),
          manifest
        );
        written = true;
      } else if (item.status === 'modified_locally') {
        warnings.push(
          `Preserved locally modified skill at ${baseDir}/${item.bundle.id}; review changes manually before replacing.`
        );
      } else if (item.status === 'unmanaged_conflict') {
        warnings.push(
          `Preserved existing unmanaged skill at ${baseDir}/${item.bundle.id}; re-run with --adopt-skills to manage it with KynCode.`
        );
      }
      skillReport.push({
        scope: item.plan.scope,
        baseDir,
        skillId: item.bundle.id,
        target: item.plan.target,
        owners: item.plan.owners,
        status: item.status,
        written,
      });
    }

    const inspected = await inspectGovernance(this.projectFiles, { agents });
    return {
      kyncodeVersion: this.skillSource.version,
      scope: input.scope,
      agents,
      changed,
      bridges: inspected.bridges,
      skills: skillReport,
      warnings,
    };
  }

  private async inspectSkillDir(
    scope: SkillDirScope,
    baseRelativeDir: string,
    target: SkillTargetId,
    bundles: readonly SkillBundle[]
  ): Promise<SkillDirCheck> {
    const skills: SkillCheckItem[] = [];
    for (const bundle of bundles) {
      const desiredFiles = this.adaptBundle(bundle, target);
      const existing = await this.skillStore.inspect(scope, baseRelativeDir, bundle.id);
      const status = planSkillSync(
        desiredFiles,
        { skillId: bundle.id, target, kyncodeVersion: this.skillSource.version },
        existing,
        false
      );
      const installedVersion = existing.manifest?.kyncodeVersion ?? null;
      const versionDrift =
        installedVersion !== null && installedVersion !== this.skillSource.version;
      skills.push({
        skillId: bundle.id,
        target,
        status,
        ready: status === 'up_to_date',
        installedVersion,
        versionDrift,
      });
    }
    return {
      path: this.skillStore.describePath(scope, baseRelativeDir),
      ready: skills.every((skill) => skill.ready),
      skills,
    };
  }

  async doctor(input: DoctorIntegrationsInput): Promise<DoctorIntegrationsResult> {
    const bundles = await this.skillSource.loadAll();
    const governance = await inspectGovernance(this.projectFiles, { agents: input.agents });
    const warnings: string[] = [];
    const addWarning = (message: string) => {
      if (!warnings.includes(message)) warnings.push(message);
    };
    const integrations = {} as Record<OfficialAgentId, AgentDoctorReport>;

    let allProjectSkillsReady = true;
    let allUserSkillsReady = true;

    for (const agent of input.agents) {
      const spec = AGENT_INTEGRATION_SPECS[agent];
      const bridgeStatus = governance.bridges.filter((bridge) =>
        spec.bridges.includes(bridge.path)
      );
      const projectSkills = await this.inspectSkillDir(
        'project',
        spec.projectSkillsDir,
        projectTargetFor(agent),
        bundles
      );
      const userSkills = await this.inspectSkillDir('user', spec.userSkillsDir, agent, bundles);
      const sharedUserSkills = spec.sharedUserSkillsDir
        ? await this.inspectSkillDir('user', spec.sharedUserSkillsDir, 'shared', bundles)
        : null;
      const cli = input.checkCli ? await this.hostProbe.probeCli(spec.cliCommands) : null;
      const hooks = await this.hostProbe.probeHooks(spec.hooksInspectPath);

      if (!projectSkills.ready) allProjectSkillsReady = false;
      if (!userSkills.ready || (sharedUserSkills && !sharedUserSkills.ready)) {
        allUserSkillsReady = false;
      }
      if (cli && !cli.installed) {
        addWarning(
          `${spec.displayName} CLI (${spec.cliCommands.join('/')}) not found in PATH; live session validation unavailable on this host.`
        );
      }
      for (const dir of [projectSkills, userSkills, sharedUserSkills]) {
        if (!dir) continue;
        for (const item of dir.skills) {
          if (item.status === 'symlink_refused') {
            addWarning(`Refused symlink at ${dir.path}/${item.skillId}.`);
          } else if (item.status === 'modified_locally') {
            addWarning(`Skill modified locally at ${dir.path}/${item.skillId}.`);
          } else if (item.status === 'unmanaged_conflict') {
            addWarning(
              `Unmanaged skill conflict at ${dir.path}/${item.skillId}; use --adopt-skills after review.`
            );
          } else if (item.versionDrift) {
            addWarning(
              `Skill version drift at ${dir.path}/${item.skillId}: installed ${item.installedVersion} vs CLI ${this.skillSource.version}; re-run kyn setup.`
            );
          }
        }
      }

      integrations[agent] = {
        id: agent,
        displayName: spec.displayName,
        profile: spec.profile,
        runtimeGatewaySupported: spec.runtimeGatewaySupported,
        bridges: bridgeStatus,
        projectSkills,
        userSkills,
        sharedUserSkills,
        cli,
        hooks,
      };
    }

    const projectReady = governance.ready && allProjectSkillsReady;
    const ready =
      input.scope === 'project'
        ? projectReady
        : input.scope === 'user'
          ? allUserSkillsReady
          : projectReady && allUserSkillsReady;

    return {
      ready,
      policy: governance.policy,
      bridges: governance.bridges,
      kyncodeVersion: this.skillSource.version,
      scope: input.scope,
      skillsSource: this.skillSource.root,
      profiles: [...AGENT_PROFILES],
      integrations,
      warnings,
    };
  }
}
