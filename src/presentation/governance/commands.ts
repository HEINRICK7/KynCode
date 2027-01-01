import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import type { Command } from 'commander';
import { collectContext } from '../../application/governance/workspace.js';
import { IntegrationService } from '../../application/integrations/service.js';
import { parseIntegrationScope, parseOfficialAgents } from '../../domain/integrations/model.js';
import { NodeProjectFiles } from '../../infrastructure/governance/node-project-files.js';
import { NodeHostProbe } from '../../infrastructure/integrations/host-probe.js';
import { NodeSkillTargetStore } from '../../infrastructure/integrations/node-store.js';
import { PackageSkillSource } from '../../infrastructure/integrations/skill-source.js';

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function createIntegrationService(project: string): Promise<IntegrationService> {
  const userHome = process.env.HOME || homedir();
  const skillSource = await PackageSkillSource.fromPackage();
  return new IntegrationService(
    new NodeProjectFiles(project),
    skillSource,
    new NodeSkillTargetStore(project, userHome),
    new NodeHostProbe(userHome),
    sha256
  );
}

export function registerGovernanceCommands(program: Command): void {
  program
    .command('setup')
    .description(
      'Initialize KynCode governance, non-destructive bridges and reusable skills for official agents (no LLM)'
    )
    .option('--project <path>', 'Project root directory', process.cwd())
    .option('--agents <list>', 'all or comma-separated: codex,claude,kiro,antigravity', 'all')
    .option('--scope <scope>', 'Target scope: project, user, all', 'project')
    .option('--no-skills', 'Skip installing adapted skills into native agent directories')
    .option('--adopt-skills', 'Adopt existing unmanaged KynCode skill directories safely', false)
    .action(async ({ project, agents, scope, skills, adoptSkills }) => {
      const service = await createIntegrationService(project);
      const result = await service.setup({
        agents: parseOfficialAgents(agents),
        scope: parseIntegrationScope(scope),
        installSkills: Boolean(skills),
        adoptSkills: Boolean(adoptSkills),
      });
      console.log(JSON.stringify(result, null, 2));
    });
  program
    .command('context')
    .description(
      'Read the governing policy and available legacy architecture within a character budget'
    )
    .option('--project <path>', 'Project root directory', process.cwd())
    .option('--max-chars <count>', 'Maximum combined document body characters', '24000')
    .option('--json', 'Emit structured JSON instead of Markdown')
    .action(async ({ project, maxChars, json }) => {
      const packet = await collectContext(new NodeProjectFiles(project), Number(maxChars));
      if (json) {
        console.log(JSON.stringify(packet, null, 2));
        return;
      }
      for (const document of packet.documents) {
        console.log(`## Source: ${document.path}\n\n${document.content}\n`);
      }
      if (packet.skipped.length) {
        console.error(
          'Omitted documents: ' + packet.skipped.map((s) => `${s.path} (${s.reason})`).join(', ')
        );
      }
    });
  program
    .command('doctor')
    .description(
      'Check policy, agent bridges, skill sync, CLI availability and preserved host hooks; exit 1 if not ready'
    )
    .option('--project <path>', 'Project root directory', process.cwd())
    .option('--agents <list>', 'all or comma-separated: codex,claude,kiro,antigravity', 'all')
    .option('--scope <scope>', 'Readiness scope: project, user, all', 'project')
    .option('--skip-cli', 'Skip probing agent CLI binaries in PATH', false)
    .action(async ({ project, agents, scope, skipCli }) => {
      const service = await createIntegrationService(project);
      const status = await service.doctor({
        agents: parseOfficialAgents(agents),
        scope: parseIntegrationScope(scope),
        checkCli: !skipCli,
      });
      console.log(JSON.stringify(status, null, 2));
      if (!status.ready) process.exitCode = 1;
    });
}
