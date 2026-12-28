import type { Command } from 'commander';
import {
  bootstrapGovernance,
  collectContext,
  inspectGovernance,
} from '../../application/governance/workspace.js';
import { NodeProjectFiles } from '../../infrastructure/governance/node-project-files.js';

export function registerGovernanceCommands(program: Command): void {
  program
    .command('setup')
    .description('Initialize KynCode governance and non-destructive agent bridges (no LLM)')
    .option('--project <path>', 'Project root directory', process.cwd())
    .action(async ({ project }) => {
      const result = await bootstrapGovernance(new NodeProjectFiles(project));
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
    .description('Check the policy and both agent bridges; exit 1 if not ready')
    .option('--project <path>', 'Project root directory', process.cwd())
    .action(async ({ project }) => {
      const status = await inspectGovernance(new NodeProjectFiles(project));
      console.log(JSON.stringify(status, null, 2));
      if (!status.ready) process.exitCode = 1;
    });
}
