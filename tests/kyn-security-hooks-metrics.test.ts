import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { computeRoiMetrics, renderRoiMarkdown } from '../src/domain/metrics/roi.js';
import {
  inspectPrePushHook,
  installPrePushHook,
} from '../src/infrastructure/autonomous/git-hooks.js';
import { startExplorerLiveServer } from '../src/infrastructure/explorer/live-server.js';
import { signWithKey, verifyWithPublicKey } from '../src/infrastructure/runtime/signer.js';

describe('Operational security (ssh-agent/sshsig, pre-push, CSRF) & ROI metrics', () => {
  it('signs and verifies challenges using real OpenSSH sshsig and Ed25519 PEM keys, rejecting tampering', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kyn-signer-'));
    try {
      const challengePath = join(dir, 'challenge.txt');
      writeFileSync(challengePath, 'kyncode:review:v1:ok', 'utf8');

      // OpenSSH ssh-keygen -Y sign/verify
      const sshKey = join(dir, 'id_ed25519');
      execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', sshKey, '-q']);
      const sshSig = join(dir, 'challenge.sig');
      const signed = await signWithKey({
        inputFile: challengePath,
        keyFile: sshKey,
        outFile: sshSig,
        namespace: 'kyncode',
      });
      expect(signed.mode).toBe('sshsig');
      const ok = await verifyWithPublicKey({
        inputFile: challengePath,
        publicKeyFile: `${sshKey}.pub`,
        signatureFile: sshSig,
        namespace: 'kyncode',
        principal: 'reviewer',
      });
      expect(ok.valid).toBe(true);

      writeFileSync(challengePath, 'kyncode:review:v1:tampered', 'utf8');
      const bad = await verifyWithPublicKey({
        inputFile: challengePath,
        publicKeyFile: `${sshKey}.pub`,
        signatureFile: sshSig,
        namespace: 'kyncode',
        principal: 'reviewer',
      });
      expect(bad.valid).toBe(false);

      // Ed25519 PEM sign/verify
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const privPath = join(dir, 'priv.pem');
      const pubPath = join(dir, 'pub.pem');
      const pemSig = join(dir, 'pem.sig');
      writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
      writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));
      const pemSigned = await signWithKey({
        inputFile: challengePath,
        keyFile: privPath,
        outFile: pemSig,
        namespace: 'kyncode',
      });
      expect(pemSigned.mode).toBe('pem-ed25519');
      expect(
        (
          await verifyWithPublicKey({
            inputFile: challengePath,
            publicKeyFile: pubPath,
            signatureFile: pemSig,
            namespace: 'kyncode',
          })
        ).valid
      ).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('installs managed pre-push hook non-destructively and refuses overwriting foreign hooks without --force', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kyn-hook-'));
    try {
      execFileSync('git', ['-C', dir, 'init', '-b', 'main']);
      const initial = await inspectPrePushHook(dir);
      expect(initial.exists).toBe(false);

      const foreign = join(initial.hooksDir, 'pre-push');
      writeFileSync(foreign, '#!/usr/bin/env bash\necho custom\n', { mode: 0o755 });
      await expect(installPrePushHook(dir, '/app/dist/index.js', false)).rejects.toThrow(/--force/);

      const replaced = await installPrePushHook(dir, '/app/dist/index.js', true);
      expect(replaced.installed).toBe(true);
      expect(replaced.replaced).toBe(true);
      expect(readFileSync(foreign, 'utf8')).toContain('kyncode-pre-push-v1');
      expect((await inspectPrePushHook(dir)).managedByKyncode).toBe(true);

      // Symlink refusal even when force=true
      const symDir = mkdtempSync(join(tmpdir(), 'kyn-hook-sym-'));
      try {
        execFileSync('git', ['-C', symDir, 'init', '-b', 'main']);
        const symInfo = await inspectPrePushHook(symDir);
        const decoy = join(symDir, 'decoy.sh');
        writeFileSync(decoy, '#!/usr/bin/env bash\necho decoy\n');
        symlinkSync(decoy, join(symInfo.hooksDir, 'pre-push'));
        await expect(installPrePushHook(symDir, '/app/dist/index.js', true)).rejects.toThrow(
          /symlink/i
        );
        expect(readFileSync(decoy, 'utf8')).toContain('decoy');
      } finally {
        rmSync(symDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('computes ROI metrics and switches router recommendation only with sufficient local evidence', () => {
    const sparse = computeRoiMetrics({
      now: '2027-01-01T12:00:00.000Z',
      gateReceipts: [],
      pipelineEvents: [],
      memorySummary: { decisions: 1, conventions: 0, gateFailures: 0 },
      harnessRuns: [{ agent: 'codex', status: 'completed', attempt: 1 }],
    });
    expect(sparse.routerRecommendation.source).toBe('heuristic_default');

    const rich = computeRoiMetrics({
      now: '2027-01-01T12:00:00.000Z',
      gateReceipts: [
        {
          schemaVersion: 1,
          id: randomUUID(),
          tier: '2',
          finishedAt: '2027-01-01T10:00:00.000Z',
          passed: false,
          items: [
            {
              tier: '1',
              id: 'arch-guard',
              kind: 'arch-guard',
              status: 'failed',
              durationMs: 5,
              diagnostic: 'leak',
            },
            {
              tier: '3',
              id: 'contracts-sync-check',
              kind: 'contracts-check',
              status: 'failed',
              durationMs: 5,
              diagnostic: 'drift',
            },
          ],
          domainCoverage: {
            format: 'lcov',
            domainGlobs: ['src/domain/**'],
            matchedFiles: 2,
            coveredLines: 8,
            totalLines: 10,
            linePct: 80,
            thresholdPct: 80,
            passed: true,
          },
        },
      ],
      pipelineEvents: [],
      memorySummary: { decisions: 2, conventions: 1, gateFailures: 2 },
      harnessRuns: [
        { agent: 'claude', status: 'completed', attempt: 1, tokens: 1200, costMicros: 3500 },
        { agent: 'claude', status: 'completed', attempt: 1, tokens: 800, costMicros: 2500 },
        { agent: 'claude', status: 'completed', attempt: 1, tokens: 1000, costMicros: 4000 },
        { agent: 'codex', status: 'paused', attempt: 2 },
      ],
    });
    expect(rich.gates.archViolationsBlocked).toBe(1);
    expect(rich.gates.contractDriftsBlocked).toBe(1);
    expect(rich.routerRecommendation.source).toBe('roi_metrics');
    expect(rich.routerRecommendation.preferredAgent).toBe('claude');
    expect(rich.agents.find((a) => a.agent === 'claude')?.tokensReported).toBe(3000);
    expect(rich.agents.find((a) => a.agent === 'claude')?.costMicrosReported).toBe(10000);
    expect(renderRoiMarkdown(rich)).toContain('claude');
  });

  it('enforces CSRF token and Origin checks on --serve --review-actions while keeping default read-only 405', async () => {
    const mockSnapshot = {
      schemaVersion: 1 as const,
      generatedAt: '2027-01-01T12:00:00.000Z',
      project: 'demo',
      liveMode: true,
      graphSource: 'committed' as const,
      authority: 'none' as const,
      autonomous: {
        configPresent: true,
        preset: 'hexagonal',
        archGuard: { ok: true, violationCount: 0, cycleCount: 0, violations: [] },
        pipelines: [],
        memorySummary: { decisions: 0, conventions: 0, gateFailures: 0 },
      },
    } as never;

    const ro = await startExplorerLiveServer({
      port: 0,
      getSnapshot: async () => mockSnapshot,
      renderHtml: () => '<html>ro</html>',
    });
    try {
      const res = await fetch(`${ro.url}/api/review/feedback`, { method: 'POST' });
      expect(res.status).toBe(405);
    } finally {
      await new Promise<void>((resolve) => ro.server.close(() => resolve()));
    }

    const saved: string[] = [];
    const rw = await startExplorerLiveServer({
      port: 0,
      getSnapshot: async () => mockSnapshot,
      renderHtml: (_snap, token) => `<html>${token ?? ''}</html>`,
      reviewActions: {
        async onFeedback(input) {
          saved.push(input.summary);
          return { id: 'fb-1', category: 'decision' };
        },
        async onApproveChallenge(input) {
          return {
            challenge: `challenge:${input.targetId}`,
            digest: 'abc',
            commandHint: 'kyn signer sign',
          };
        },
      },
    });
    try {
      const noToken = await fetch(`${rw.url}/api/review/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'T', summary: 'S' }),
      });
      expect(noToken.status).toBe(403);

      const badOrigin = await fetch(`${rw.url}/api/review/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          'X-KynCode-CSRF': rw.csrfToken!,
        },
        body: JSON.stringify({ title: 'T', summary: 'S' }),
      });
      expect(badOrigin.status).toBe(403);

      const badType = await fetch(`${rw.url}/api/review/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          'X-KynCode-CSRF': rw.csrfToken!,
        },
        body: 'plain text',
      });
      expect(badType.status).toBe(415);

      const emptySummary = await fetch(`${rw.url}/api/review/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-KynCode-CSRF': rw.csrfToken!,
        },
        body: JSON.stringify({ title: 'T', summary: '   ' }),
      });
      expect(emptySummary.status).toBe(400);

      const okFb = await fetch(`${rw.url}/api/review/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-KynCode-CSRF': rw.csrfToken!,
        },
        body: JSON.stringify({ title: 'T', summary: 'Adjust boundary' }),
      });
      expect(okFb.status).toBe(200);
      expect(saved).toEqual(['Adjust boundary']);

      const okCh = await fetch(`${rw.url}/api/review/approve-challenge`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-KynCode-CSRF': rw.csrfToken!,
        },
        body: JSON.stringify({ targetId: 'demo', note: 'LGTM' }),
      });
      expect(okCh.status).toBe(200);
      expect(((await okCh.json()) as { challenge: string }).challenge).toBe('challenge:demo');
    } finally {
      await new Promise<void>((resolve) => rw.server.close(() => resolve()));
    }
  });
});
