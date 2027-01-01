import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { ExplorerSnapshot } from '../../domain/explorer/model.js';

export interface ExplorerReviewActions {
  onFeedback(input: { title: string; summary: string; boundedContext?: string }): Promise<{
    id: string;
    category: string;
  }>;
  onApproveChallenge(input: {
    targetId: string;
    note: string;
  }): Promise<{ challenge: string; commandHint: string; digest: string }>;
}

const MAX_BODY_BYTES = 16 * 1024;

function isLoopbackHeader(value: string | undefined): boolean {
  if (!value) return true;
  return /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(value.trim());
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body exceeds 16KB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('Expected JSON object.'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function startExplorerLiveServer(options: {
  port: number;
  getSnapshot: () => Promise<ExplorerSnapshot>;
  renderHtml: (snapshot: ExplorerSnapshot, reviewToken?: string) => string;
  reviewActions?: ExplorerReviewActions;
}): Promise<{ server: Server; url: string; csrfToken?: string }> {
  if (!Number.isSafeInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error('Invalid port number (expected 0..65535).');
  }

  const csrfToken = options.reviewActions ? randomBytes(32).toString('hex') : undefined;

  const securityHeaders = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline';",
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'POST' && options.reviewActions && csrfToken) {
      const host = req.headers.host;
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!host || !isLoopbackHeader(host) || (origin && !isLoopbackHeader(origin))) {
        res.writeHead(403, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ error: 'Forbidden origin/host.' }));
        return;
      }
      const headerToken = req.headers['x-kyncode-csrf'];
      const provided = Array.isArray(headerToken) ? headerToken[0] : headerToken;
      if (!tokenMatches(provided, csrfToken)) {
        res.writeHead(403, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ error: 'Invalid or missing X-KynCode-CSRF token.' }));
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.startsWith('application/json')) {
        res.writeHead(415, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ error: 'Content-Type must be application/json.' }));
        return;
      }
      try {
        const body = await readJsonBody(req);
        if (url.pathname === '/api/review/feedback') {
          const title = String(body.title ?? '').trim();
          const summary = String(body.summary ?? '').trim();
          if (!summary) {
            res.writeHead(400, {
              ...securityHeaders,
              'Content-Type': 'application/json; charset=utf-8',
            });
            res.end(JSON.stringify({ error: 'Feedback summary must not be empty.' }));
            return;
          }
          const boundedContext =
            typeof body.boundedContext === 'string' && body.boundedContext.trim()
              ? body.boundedContext.trim()
              : undefined;
          const saved = await options.reviewActions.onFeedback({ title, summary, boundedContext });
          res.writeHead(200, {
            ...securityHeaders,
            'Content-Type': 'application/json; charset=utf-8',
          });
          res.end(JSON.stringify({ ok: true, saved }));
          return;
        }
        if (url.pathname === '/api/review/approve-challenge') {
          const targetId = String(body.targetId ?? 'workspace').trim();
          const note = String(body.note ?? '').trim();
          const result = await options.reviewActions.onApproveChallenge({ targetId, note });
          res.writeHead(200, {
            ...securityHeaders,
            'Content-Type': 'application/json; charset=utf-8',
          });
          res.end(JSON.stringify({ ok: true, ...result }));
          return;
        }
        res.writeHead(404, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ error: 'Unknown review endpoint.' }));
        return;
      } catch (err) {
        res.writeHead(400, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message.slice(0, 240) : 'Bad review request.',
          })
        );
        return;
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Read-only server: only GET/HEAD allowed.' }));
      return;
    }

    try {
      const snapshot = await options.getSnapshot();
      const enriched: ExplorerSnapshot =
        options.reviewActions && snapshot.autonomous
          ? {
              ...snapshot,
              autonomous: { ...snapshot.autonomous, reviewActionsEnabled: true },
            }
          : snapshot;

      if (url.pathname === '/api/snapshot') {
        res.writeHead(200, {
          ...securityHeaders,
          'Content-Type': 'application/json; charset=utf-8',
        });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(enriched));
        return;
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const html = options.renderHtml(enriched, csrfToken);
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
      resolve({ server, url: `http://127.0.0.1:${actualPort}`, csrfToken });
    });
  });
}

export function buildChallengeDigest(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}
