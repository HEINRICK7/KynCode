import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServerService } from '../src/application/mcp/server.js';
import { createMcpServer } from '../src/infrastructure/mcp/stdio.js';
import {
  MCP_PROTOCOL_VERSION,
  MCP_TOOLS,
  buildMcpClientConfig,
} from '../src/domain/mcp/protocol.js';

describe('Thin local MCP server', () => {
  it('handles initialize, ping, notifications and read-only filtering cleanly', async () => {
    const calls: string[] = [];
    const roServer = new McpServerService('0.14.0', true, async (name) => {
      calls.push(name);
      return { tool: name, ok: true };
    });

    const init = await roServer.handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect((init?.result as { protocolVersion: string }).protocolVersion).toBe(
      MCP_PROTOCOL_VERSION
    );
    expect(
      await roServer.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })
    ).toBeNull();
    expect((await roServer.handle({ jsonrpc: '2.0', id: 2, method: 'ping' }))?.result).toEqual({});

    const roList = await roServer.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const roTools = (roList?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(roTools).toContain('kyn_arch_guard');
    expect(roTools).not.toContain('kyn_memory_remember');
    expect(roTools).not.toContain('kyn_gates_run');

    const okCall = await roServer.handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'kyn_arch_guard', arguments: {} },
    });
    expect((okCall?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(calls).toEqual(['kyn_arch_guard']);

    const denied = await roServer.handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'kyn_memory_remember', arguments: {} },
    });
    expect((denied?.result as { isError?: boolean }).isError).toBe(true);
    expect(calls).toEqual(['kyn_arch_guard']);

    const unknown = await roServer.handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'no_such_tool', arguments: {} },
    });
    expect(unknown?.error?.code).toBe(-32602);
  });

  it('exposes full tool catalog when not read-only and builds valid client config snippet', async () => {
    const rw = new McpServerService('0.14.0', false, async () => ({ ok: true }));
    const list = await rw.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect((list?.result as { tools: unknown[] }).tools).toHaveLength(MCP_TOOLS.length);

    const snippet = buildMcpClientConfig('/usr/bin/node', '/app/dist/index.js', '/repo', true);
    expect(snippet.mcpServers.kyncode.args).toContain('--read-only');
  });

  it('validates tool arguments strictly in createMcpServer (preset, sourceRoot, tier, category)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kyn-mcp-val-'));
    try {
      execFileSync('git', ['-C', dir, 'init', '-b', 'main']);
      const server = await createMcpServer(dir, false);
      const calls = [
        { name: 'kyn_arch_guard', arguments: { preset: 'invalid' } },
        { name: 'kyn_arch_guard', arguments: { sourceRoot: '../escape' } },
        { name: 'kyn_gates_plan', arguments: { tier: '9' } },
        { name: 'kyn_memory_recall', arguments: { query: 'x', category: 'bogus' } },
      ];
      for (const [i, params] of calls.entries()) {
        const res = await server.handle({
          jsonrpc: '2.0',
          id: i + 1,
          method: 'tools/call',
          params,
        });
        expect((res?.result as { isError?: boolean }).isError).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
