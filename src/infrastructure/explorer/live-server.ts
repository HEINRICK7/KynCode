import { createServer, type Server } from 'node:http';
import type { ExplorerSnapshot } from '../../domain/explorer/model.js';

export function startExplorerLiveServer(options: {
  port: number;
  getSnapshot: () => Promise<ExplorerSnapshot>;
  renderHtml: (snapshot: ExplorerSnapshot) => string;
}): Promise<{ server: Server; url: string }> {
  if (!Number.isSafeInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error('Invalid port number (expected 0..65535).');
  }

  const securityHeaders = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline';",
  };

  const server = createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Read-only server: only GET/HEAD allowed.' }));
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (url.pathname === '/api/snapshot') {
        const snapshot = await options.getSnapshot();
        res.writeHead(200, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(snapshot));
        return;
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const snapshot = await options.getSnapshot();
        const html = options.renderHtml(snapshot);
        res.writeHead(200, {
          ...securityHeaders,
          'Content-Type': 'text/html; charset=utf-8',
        });
        res.end(req.method === 'HEAD' ? undefined : html);
        return;
      }
      res.writeHead(404, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch {
      res.writeHead(500, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Failed to generate explorer snapshot.' }));
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Strictly bind to loopback only (127.0.0.1).
    server.listen(options.port, '127.0.0.1', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : options.port;
      resolve({ server, url: `http://127.0.0.1:${actualPort}` });
    });
  });
}
