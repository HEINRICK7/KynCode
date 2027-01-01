import type { KynUnifiedConfig, SafeCommandSpec } from '../../domain/autonomous/config.js';
import type { DomainDocsReport } from '../../domain/context/domain-docs.js';
import {
  parsePitMutationXml,
  parseStrykerMutationJson,
  type MutationGateResult,
} from '../../domain/gates/mutation.js';
import {
  parseCoverageSummaryJson,
  parseJacocoXmlDomainCoverage,
  parseLcovDomainCoverage,
  type DomainCoverageResult,
  type GateTier,
  type TierGateItem,
  type TieredGatesReceipt,
} from '../../domain/gates/model.js';
import type { ArchGuardService } from '../arch-guard/service.js';
import type { ContractSyncService } from '../contracts/service.js';
import type { MemoryJournalService } from '../memory/journal-service.js';

export interface GateRunnerPort {
  runCommand(spec: SafeCommandSpec): Promise<{
    id: string;
    status: 'passed' | 'failed' | 'timed_out' | 'output_limit' | 'error';
    durationMs: number;
    diagnostic: string | null;
  }>;
  readCoverageReport(reportPath: string): Promise<string | null>;
  checkDomainDocs(): Promise<DomainDocsReport>;
  saveReceipt(receipt: TieredGatesReceipt): Promise<void>;
}

export class TieredGatesService {
  constructor(
    private readonly config: KynUnifiedConfig,
    private readonly archGuard: Pick<ArchGuardService, 'check'>,
    private readonly contracts: Pick<ContractSyncService, 'check'>,
    private readonly runner: GateRunnerPort,
    private readonly journal: Pick<MemoryJournalService, 'hook'>,
    private readonly newId: () => string,
    private readonly now: () => string
  ) {}

  plan(tier: GateTier) {
    const include = (t: '1' | '2' | '3') => tier === 'all' || tier === t;
    const planned: Array<{
      tier: '1' | '2' | '3';
      id: string;
      kind: TierGateItem['kind'];
      detail: string;
    }> = [];
    if (include('1')) {
      planned.push({
        tier: '1',
        id: 'arch-guard',
        kind: 'arch-guard',
        detail: `preset=${this.config.architecture.preset}, sourceRoot=${this.config.architecture.sourceRoot}`,
      });
      if (this.config.contracts) {
        planned.push({
          tier: '1',
          id: 'contracts-manual-edit-check',
          kind: 'contracts-check',
          detail: `protected=${this.config.contracts.protectedPaths.join(', ')}`,
        });
      }
      for (const cmd of this.config.gates.tier1) {
        planned.push({
          tier: '1',
          id: cmd.id,
          kind: 'command',
          detail: `${cmd.program} ${cmd.args.join(' ')}`,
        });
      }
    }
    if (include('2')) {
      for (const cmd of this.config.gates.tier2) {
        planned.push({
          tier: '2',
          id: cmd.id,
          kind: 'command',
          detail: `${cmd.program} ${cmd.args.join(' ')}`,
        });
      }
      if (this.config.gates.domainCoverage?.enabled) {
        planned.push({
          tier: '2',
          id: 'domain-coverage',
          kind: 'domain-coverage',
          detail: `${this.config.gates.domainCoverage.format} >= ${this.config.gates.domainCoverage.minLinePct}% on ${this.config.gates.domainCoverage.domainGlobs.join(', ')}`,
        });
      }
      planned.push({
        tier: '2',
        id: 'domain-docs-check',
        kind: 'domain-docs',
        detail: this.config.architecture.domainDocsPath,
      });
    }
    if (include('3')) {
      if (this.config.contracts) {
        planned.push({
          tier: '3',
          id: 'contracts-sync-check',
          kind: 'contracts-check',
          detail: 'Verify generated schemas and clients match backend triggers',
        });
      }
      for (const cmd of this.config.gates.tier3) {
        planned.push({
          tier: '3',
          id: cmd.id,
          kind: 'command',
          detail: `${cmd.program} ${cmd.args.join(' ')}`,
        });
      }
      if (this.config.gates.mutation?.enabled) {
        planned.push({
          tier: '3',
          id: 'domain-mutation',
          kind: 'domain-mutation',
          detail: `${this.config.gates.mutation.tool} >= ${this.config.gates.mutation.minScorePct}% on ${this.config.gates.mutation.domainGlobs.join(', ')}`,
        });
      }
    }
    return { tier, planned };
  }

  private async recordFailure(tier: '1' | '2' | '3', id: string, diagnostic: string | null) {
    try {
      await this.journal.hook('onGateFailure', {
        title: `Tier ${tier} gate failed: ${id}`,
        summary: diagnostic ?? `Gate "${id}" failed without stderr detail.`,
        tags: ['gate-failure', `tier-${tier}`, id],
        evidence: [`gate:${id}`],
      });
    } catch {
      // Never mask original gate result if memory journal is unavailable.
    }
  }

  async run(tier: GateTier): Promise<TieredGatesReceipt> {
    const include = (t: '1' | '2' | '3') => tier === 'all' || tier === t;
    const items: TierGateItem[] = [];
    let domainCoverage: DomainCoverageResult | null = null;
    let domainMutation: MutationGateResult | null = null;

    if (include('1')) {
      const startArch = Date.now();
      const arch = await this.archGuard.check({
        preset: this.config.architecture.preset,
        sourceRoot: this.config.architecture.sourceRoot,
        rules: this.config.architecture.rules,
        forbidCycles: this.config.architecture.forbidCycles,
        frontendGeneratedPaths: this.config.architecture.frontendGeneratedPaths,
        frontendModelPaths: this.config.architecture.frontendModelPaths,
      });
      const diag = arch.ok
        ? null
        : arch.violations
            .slice(0, 5)
            .map((v) => v.message)
            .join(' | ');
      items.push({
        tier: '1',
        id: 'arch-guard',
        kind: 'arch-guard',
        status: arch.ok ? 'passed' : 'failed',
        durationMs: Date.now() - startArch,
        diagnostic: diag,
      });
      if (!arch.ok) await this.recordFailure('1', 'arch-guard', diag);

      if (this.config.contracts) {
        const startC = Date.now();
        const c = await this.contracts.check();
        const hasManual = c.manualEditViolations.length > 0;
        const cDiag = hasManual
          ? `Manual edit detected in protected generated file(s): ${c.manualEditViolations.join(', ')}`
          : null;
        items.push({
          tier: '1',
          id: 'contracts-manual-edit-check',
          kind: 'contracts-check',
          status: hasManual ? 'failed' : 'passed',
          durationMs: Date.now() - startC,
          diagnostic: cDiag,
        });
        if (hasManual) await this.recordFailure('1', 'contracts-manual-edit-check', cDiag);
      }

      for (const cmd of this.config.gates.tier1) {
        const r = await this.runner.runCommand(cmd);
        items.push({
          tier: '1',
          id: cmd.id,
          kind: 'command',
          status: r.status === 'passed' ? 'passed' : 'failed',
          durationMs: r.durationMs,
          diagnostic: r.diagnostic,
        });
        if (r.status !== 'passed') await this.recordFailure('1', cmd.id, r.diagnostic);
      }
    }

    if (include('2')) {
      for (const cmd of this.config.gates.tier2) {
        const r = await this.runner.runCommand(cmd);
        items.push({
          tier: '2',
          id: cmd.id,
          kind: 'command',
          status: r.status === 'passed' ? 'passed' : 'failed',
          durationMs: r.durationMs,
          diagnostic: r.diagnostic,
        });
        if (r.status !== 'passed') await this.recordFailure('2', cmd.id, r.diagnostic);
      }

      const covCfg = this.config.gates.domainCoverage;
      if (covCfg?.enabled) {
        const startCov = Date.now();
        const raw = await this.runner.readCoverageReport(covCfg.reportPath);
        if (raw === null) {
          const diag = `Coverage report missing: ${covCfg.reportPath}`;
          items.push({
            tier: '2',
            id: 'domain-coverage',
            kind: 'domain-coverage',
            status: 'failed',
            durationMs: Date.now() - startCov,
            diagnostic: diag,
          });
          await this.recordFailure('2', 'domain-coverage', diag);
        } else {
          domainCoverage =
            covCfg.format === 'lcov'
              ? parseLcovDomainCoverage(raw, covCfg.domainGlobs, covCfg.minLinePct)
              : covCfg.format === 'coverage-summary-json'
                ? parseCoverageSummaryJson(raw, covCfg.domainGlobs, covCfg.minLinePct)
                : parseJacocoXmlDomainCoverage(raw, covCfg.domainGlobs, covCfg.minLinePct);
          const diag = domainCoverage.passed
            ? null
            : `Domain coverage ${domainCoverage.linePct}% below threshold ${domainCoverage.thresholdPct}% (${domainCoverage.matchedFiles} files).`;
          items.push({
            tier: '2',
            id: 'domain-coverage',
            kind: 'domain-coverage',
            status: domainCoverage.passed ? 'passed' : 'failed',
            durationMs: Date.now() - startCov,
            diagnostic: diag,
          });
          if (!domainCoverage.passed) await this.recordFailure('2', 'domain-coverage', diag);
        }
      }

      const startDocs = Date.now();
      const docs = await this.runner.checkDomainDocs();
      const docsDiag = docs.ok
        ? null
        : `Domain doc conflicts: ${docs.duplicates.map((d) => d.term).join(', ')}`;
      items.push({
        tier: '2',
        id: 'domain-docs-check',
        kind: 'domain-docs',
        status: docs.ok ? 'passed' : 'failed',
        durationMs: Date.now() - startDocs,
        diagnostic: docsDiag,
      });
      if (!docs.ok) await this.recordFailure('2', 'domain-docs-check', docsDiag);
    }

    if (include('3')) {
      if (this.config.contracts) {
        const startC = Date.now();
        const c = await this.contracts.check();
        const cDiag = c.ok
          ? null
          : [
              c.changedTriggers.length ? `changed triggers: ${c.changedTriggers.join(', ')}` : '',
              c.manualEditViolations.length
                ? `manual edits: ${c.manualEditViolations.join(', ')}`
                : '',
              c.missingProtected.length
                ? `missing generated: ${c.missingProtected.join(', ')}`
                : '',
            ]
              .filter(Boolean)
              .join('; ');
        items.push({
          tier: '3',
          id: 'contracts-sync-check',
          kind: 'contracts-check',
          status: c.ok ? 'passed' : 'failed',
          durationMs: Date.now() - startC,
          diagnostic: cDiag,
        });
        if (!c.ok) await this.recordFailure('3', 'contracts-sync-check', cDiag);
      }

      for (const cmd of this.config.gates.tier3) {
        const r = await this.runner.runCommand(cmd);
        items.push({
          tier: '3',
          id: cmd.id,
          kind: 'command',
          status: r.status === 'passed' ? 'passed' : 'failed',
          durationMs: r.durationMs,
          diagnostic: r.diagnostic,
        });
        if (r.status !== 'passed') await this.recordFailure('3', cmd.id, r.diagnostic);
      }

      const mutCfg = this.config.gates.mutation;
      if (mutCfg?.enabled) {
        const startMut = Date.now();
        const raw = await this.runner.readCoverageReport(mutCfg.reportPath);
        if (raw === null) {
          const diag = `Mutation report missing: ${mutCfg.reportPath}`;
          items.push({
            tier: '3',
            id: 'domain-mutation',
            kind: 'domain-mutation',
            status: 'failed',
            durationMs: Date.now() - startMut,
            diagnostic: diag,
          });
          await this.recordFailure('3', 'domain-mutation', diag);
        } else {
          domainMutation =
            mutCfg.tool === 'stryker-json'
              ? parseStrykerMutationJson(raw, mutCfg.domainGlobs, mutCfg.minScorePct)
              : parsePitMutationXml(raw, mutCfg.domainGlobs, mutCfg.minScorePct);
          const diag = domainMutation.passed
            ? null
            : `Domain mutation score ${domainMutation.mutationScorePct}% below threshold ${domainMutation.thresholdPct}% (${domainMutation.matchedFiles} files).`;
          items.push({
            tier: '3',
            id: 'domain-mutation',
            kind: 'domain-mutation',
            status: domainMutation.passed ? 'passed' : 'failed',
            durationMs: Date.now() - startMut,
            diagnostic: diag,
          });
          if (!domainMutation.passed) await this.recordFailure('3', 'domain-mutation', diag);
        }
      }
    }

    const receipt: TieredGatesReceipt = {
      schemaVersion: 1,
      id: this.newId(),
      tier,
      finishedAt: this.now(),
      passed: items.every((i) => i.status !== 'failed'),
      items,
      domainCoverage,
      ...(domainMutation ? { domainMutation } : {}),
    };
    await this.runner.saveReceipt(receipt);
    return receipt;
  }
}
