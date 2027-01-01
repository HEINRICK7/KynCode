import {
  MCP_PROTOCOL_VERSION,
  MCP_TOOLS,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from '../../domain/mcp/protocol.js';

export type McpToolExecutor = (toolName: string, args: Record<string, unknown>) => Promise<unknown>;

export class McpServerService {
  constructor(
    private readonly serverVersion: string,
    private readonly readOnly: boolean,
    private readonly executeTool: McpToolExecutor
  ) {}

  async handle(request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: request?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
      };
    }

    // Notifications have no id and expect no response.
    if (request.id === undefined) return null;

    if (request.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: 'kyncode',
            version: this.serverVersion,
          },
          instructions: this.readOnly
            ? 'KynCode MCP server running in read-only mode. Mutating/exec tools are disabled.'
            : 'KynCode MCP server exposing governed project architecture, memory, contract, gate, pipeline and ROI tools.',
        },
      };
    }

    if (request.method === 'ping') {
      return { jsonrpc: '2.0', id: request.id, result: {} };
    }

    if (request.method === 'tools/list') {
      const visible = this.readOnly ? MCP_TOOLS.filter((t) => !t.mutating) : MCP_TOOLS;
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: {
          tools: visible.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        },
      };
    }

    if (request.method === 'tools/call') {
      const params = request.params ?? {};
      const name = typeof params.name === 'string' ? params.name : '';
      const rawArgs = params.arguments;
      const args =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      const spec = MCP_TOOLS.find((t) => t.name === name);
      if (!spec) {
        return {
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32602, message: `Unknown tool: ${name}` },
        };
      }
      if (this.readOnly && spec.mutating) {
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Tool "${name}" is disabled while kyn mcp serve runs with --read-only.`,
              },
            ],
          },
        };
      }
      try {
        const result = await this.executeTool(name, args);
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Tool execution failed.';
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            isError: true,
            content: [
              { type: 'text', text: message.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 500) },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    };
  }
}
