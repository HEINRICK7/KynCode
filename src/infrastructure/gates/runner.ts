import { randomUUID } from 'node:crypto';
import { TieredGatesService, type GateRunnerPort } from '../../application/gates/service.js';
import { validateTieredGatesReceipt, type TieredGatesReceipt } from '../../domain/gates/model.js';
import { connectArchGuard } from '../arch-guard/analyzer.js';
import { runSafeCommand } from '../autonomous/exec-safe.js';
import { checkProjectDomainDocs } from '../context/domain-docs-reader.js';
import { connectContracts } from '../contracts/workspace.js';
import { connectMemoryJournal } from '../memory/journal-store.js';
import { openMemoryWorkspace } from '../memory/workspace.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';
import { readSafeFile, safeFile } from '../workspace/git-files.js';

export class LocalGateRunner implements GateRunnerPort {
  constructor(
    private readonly projectRoot: string,
    private readonly store: FileRecordRepository<TieredGatesReceipt>
  ) {}

  async runCommand(spec: Parameters<typeof runSafeCommand>[1]) {
    const res = await runSafeCommand(this.projectRoot, spec);
    return {
      id: res.id,
      status: res.status,
      durationMs: res.durationMs,
      diagnostic: res.diagnostic,
    };
  }

  async readCoverageReport(reportPath: string): Promise<string | null> {
    const found = await safeFile(this.projectRoot, reportPath);
    if (!found) return null;
    const raw = await readSafeFile(this.projectRoot, reportPath, 8 * 1024 * 1024);
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  }

  async checkDomainDocs() {
    return checkProjectDomainDocs(this.projectRoot);
  }

  async saveReceipt(receipt: TieredGatesReceipt): Promise<void> {
    await this.store.append(receipt);
  }
}

export async function connectTieredGates(projectRoot: string) {
  const [ws, archCtx, contractCtx, journal] = await Promise.all([
    openMemoryWorkspace(projectRoot),
    connectArchGuard(projectRoot),
    connectContracts(projectRoot),
    connectMemoryJournal(projectRoot),
  ]);
  const store = new FileRecordRepository<TieredGatesReceipt>(
    ws.storage.base,
    [...ws.storage.prefix, 'gates', 'v1', 'receipts'],
    validateTieredGatesReceipt,
    'gate-receipt',
    262144,
    ws.storage.createBase
  );
  const service = new TieredGatesService(
    archCtx.config,
    archCtx.service,
    contractCtx.service,
    new LocalGateRunner(ws.root, store),
    journal,
    randomUUID,
    () => new Date().toISOString()
  );
  return { config: archCtx.config, service, store, workspace: ws };
}
