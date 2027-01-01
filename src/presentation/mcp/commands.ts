import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { MCP_TOOLS, buildMcpClientConfig } from '../../domain/mcp/protocol.js';
import { runMcpStdioServer } from '../../infrastructure/mcp/stdio.js';
import { openMemoryWorkspace } from '../../infrastructure/memory/workspace.js';

const output = (v: unknown) => console.log(JSON.stringify(v, null, 2));

export function registerMcpCommands(program: Command): void {
  const mcp = program
    .command('mcp')
    .description('Thin local MCP stdio server exposing governed KynCode tools (no shell required)');

  mcp
    .command('serve')
    .description('Start newline-delimited JSON-RPC 2.0 MCP server on stdio')
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .option(
      '--read-only',
      'Expose only read-only tools (disable memory writes and gate exec)',
      false
    )
    .action(async ({ project, readOnly }) => {
      await runMcpStdioServer(project, Boolean(readOnly));
    });

  mcp
    .command('tools')
    .description('List available MCP tools and schemas')
    .option('--read-only', 'Show only read-only tools', false)
    .action(({ readOnly }) => {
      const tools = readOnly ? MCP_TOOLS.filter((t) => !t.mutating) : MCP_TOOLS;
      output({ readOnly: Boolean(readOnly), count: tools.length, tools });
    });

  mcp
    .command('config')
    .description(
      'Print ready-to-paste mcpServers JSON snippet for Codex, Claude, Kiro or Antigravity'
    )
    .option('--project <path>', 'Project/worktree root', process.cwd())
    .option('--read-only', 'Include --read-only flag in generated snippet', false)
    .action(async ({ project, readOnly }) => {
      const ws = await openMemoryWorkspace(project);
      const cli = fileURLToPath(new URL('../../index.js', import.meta.url));
      output(buildMcpClientConfig(process.execPath, cli, ws.root, Boolean(readOnly)));
    });
}
