import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MemoryJournalService,
  type MemoryJournalStorePort,
} from '../../application/memory/journal-service.js';
import { loadUnifiedConfig, writeSafeProjectFile } from '../autonomous/config-loader.js';
import { safeFile } from '../workspace/git-files.js';

export class LocalMemoryJournalStore implements MemoryJournalStorePort {
  constructor(
    private readonly projectRoot: string,
    public readonly dir: string
  ) {}

  async readCategory(fileName: string): Promise<string> {
    const rel = `${this.dir}/${fileName}`;
    const found = await safeFile(this.projectRoot, rel);
    if (!found) return '';
    return readFile(join(this.projectRoot, rel), 'utf8');
  }

  async appendEntry(fileName: string, headerTitle: string, markdown: string): Promise<void> {
    const rel = `${this.dir}/${fileName}`;
    const existing = await this.readCategory(fileName);
    const next = existing ? existing + markdown : `${headerTitle}\n\n${markdown}`;
    await writeSafeProjectFile(this.projectRoot, rel, next, true);
  }
}

export async function connectMemoryJournal(projectRoot: string) {
  const { config } = await loadUnifiedConfig(projectRoot);
  const store = new LocalMemoryJournalStore(projectRoot, config.memory.dir);
  return new MemoryJournalService(store, randomUUID, () => new Date().toISOString());
}
