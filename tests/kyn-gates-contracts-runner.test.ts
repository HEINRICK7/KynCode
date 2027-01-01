import { describe, expect, it } from 'vitest';
import { checkDomainDocsConsistency, parseDomainDoc } from '../src/domain/context/domain-docs.js';
import { evaluateContractSyncState } from '../src/domain/contracts/model.js';
import {
  parseCoverageSummaryJson,
  parseJacocoXmlDomainCoverage,
  parseLcovDomainCoverage,
} from '../src/domain/gates/model.js';
import { computeAffectedWorkspaces } from '../src/domain/runner/model.js';

describe('Contracts, tiered coverage gates, domain docs & affected monorepo runner', () => {
  it('detects missing lock, changed backend triggers, manual generated edits and missing files', () => {
    const noLock = evaluateContractSyncState(null, { 'src/http/a.ts': 'h1' }, {});
    expect(noLock.ok).toBe(false);
    expect(noLock.syncRequired).toBe(true);

    const lock = {
      schemaVersion: 1 as const,
      syncedAt: '2027-01-01T10:00:00.000Z',
      triggerDigests: { 'src/http/a.ts': 'h1' },
      protectedDigests: { 'web/api/generated/client.ts': 'g1' },
    };
    expect(
      evaluateContractSyncState(
        lock,
        { 'src/http/a.ts': 'h1' },
        { 'web/api/generated/client.ts': 'g1' }
      ).ok
    ).toBe(true);

    const drifted = evaluateContractSyncState(
      lock,
      { 'src/http/a.ts': 'h2' },
      { 'web/api/generated/client.ts': 'edited' }
    );
    expect(drifted.ok).toBe(false);
    expect(drifted.changedTriggers).toEqual(['src/http/a.ts']);
    expect(drifted.manualEditViolations).toEqual(['web/api/generated/client.ts']);

    const missing = evaluateContractSyncState(lock, { 'src/http/a.ts': 'h1' }, {});
    expect(missing.missingProtected).toEqual(['web/api/generated/client.ts']);
  });

  it('measures coverage strictly on domain globs across LCOV, coverage-summary.json and JaCoCo XML', () => {
    const lcov = [
      'SF:/repo/packages/backend/src/domain/order.ts',
      'LF:20',
      'LH:19',
      'end_of_record',
      'SF:/repo/packages/backend/src/adapters/http.ts',
      'LF:100',
      'LH:10',
      'end_of_record',
    ].join('\n');
    const lcovRes = parseLcovDomainCoverage(lcov, ['packages/backend/src/domain/**'], 85);
    expect(lcovRes.matchedFiles).toBe(1);
    expect(lcovRes.linePct).toBe(95);
    expect(lcovRes.passed).toBe(true);

    const lcovFail = parseLcovDomainCoverage(lcov, ['packages/backend/src/domain/**'], 96);
    expect(lcovFail.passed).toBe(false);

    const json = JSON.stringify({
      total: { lines: { total: 120, covered: 29 } },
      'src/domain/invoice.ts': { lines: { total: 50, covered: 45 } },
      'src/ui/button.tsx': { lines: { total: 70, covered: 5 } },
    });
    const jsonRes = parseCoverageSummaryJson(json, ['src/domain/**'], 90);
    expect(jsonRes.matchedFiles).toBe(1);
    expect(jsonRes.linePct).toBe(90);
    expect(jsonRes.passed).toBe(true);

    const jacoco = `<report name="app">
      <package name="com/example/domain">
        <sourcefile name="Payment.java"><counter type="LINE" missed="2" covered="18"/></sourcefile>
      </package>
      <package name="com/example/infra">
        <sourcefile name="Controller.java"><counter type="LINE" missed="90" covered="10"/></sourcefile>
      </package>
    </report>`;
    const jacocoRes = parseJacocoXmlDomainCoverage(jacoco, ['com/example/domain/**'], 85);
    expect(jacocoRes.matchedFiles).toBe(1);
    expect(jacocoRes.linePct).toBe(90);
    expect(jacocoRes.passed).toBe(true);
  });

  it('parses docs/domain/ glossaries and reports conflicting terms and missing touched contexts', () => {
    const billing = {
      path: 'docs/domain/billing.md',
      sha256: 'a'.repeat(64),
      content: `# Billing\n## Glossário\n- **Fatura**: Cobrança emitida ao cliente.\n## Regras\n1. Valor positivo.\n`,
    };
    const orders = {
      path: 'docs/domain/orders.md',
      sha256: 'b'.repeat(64),
      content: `# Orders\n## Glossário\n- **Fatura**: Documento fiscal de envio.\n`,
    };
    expect(parseDomainDoc(billing).glossaryTerms).toHaveLength(1);
    const conflict = checkDomainDocsConsistency([billing, orders], ['billing', 'payments']);
    expect(conflict.ok).toBe(false);
    expect(conflict.duplicates.map((d) => d.term)).toEqual(['Fatura']);
    expect(conflict.missingContexts).toEqual(['payments']);

    const aligned = checkDomainDocsConsistency([billing], ['billing']);
    expect(aligned.ok).toBe(true);
  });

  it('computes directly and transitively affected workspaces in topological order', () => {
    const workspaces = [
      { id: 'web', path: 'packages/web', dependsOn: ['sdk'], verifyCommands: [] },
      { id: 'sdk', path: 'packages/sdk', dependsOn: ['backend'], verifyCommands: [] },
      { id: 'backend', path: 'packages/backend', dependsOn: [], verifyCommands: [] },
      { id: 'docs', path: 'packages/docs', dependsOn: [], verifyCommands: [] },
    ];
    const result = computeAffectedWorkspaces(workspaces, ['packages/backend/src/order.ts']);
    expect(result.directlyAffected).toEqual(['backend']);
    expect(result.affected).toEqual(['backend', 'sdk', 'web']);
    expect(result.order).toEqual(['backend', 'sdk', 'web']);
    expect(result.reasons.sdk).toEqual(['dependsOn:backend']);
    expect(result.reasons.web).toEqual(['dependsOn:sdk']);
  });
});
