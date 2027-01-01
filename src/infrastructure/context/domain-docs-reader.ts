import { createHash } from 'node:crypto';
import {
  checkDomainDocsConsistency,
  type DomainDocsReport,
} from '../../domain/context/domain-docs.js';
import type { ContextDocument } from '../../domain/context/retrieval.js';
import { loadUnifiedConfig } from '../autonomous/config-loader.js';
import { gitPaths, readSafeFile } from '../workspace/git-files.js';

export async function readDomainDocs(
  projectRoot: string,
  domainDocsPath?: string
): Promise<ContextDocument[]> {
  const relDir = (
    domainDocsPath ?? (await loadUnifiedConfig(projectRoot)).config.architecture.domainDocsPath
  )
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const paths = (await gitPaths(projectRoot)).filter(
    (p) => p.startsWith(`${relDir}/`) && /\.(md|txt)$/i.test(p)
  );
  const docs: ContextDocument[] = [];
  for (const path of paths) {
    try {
      const buf = await readSafeFile(projectRoot, path, 64 * 1024);
      docs.push({
        path,
        content: new TextDecoder('utf-8', { fatal: true }).decode(buf),
        sha256: createHash('sha256').update(buf).digest('hex'),
      });
    } catch {
      // Skip unreadable or symlinked doc safely.
    }
  }
  return docs;
}

export async function checkProjectDomainDocs(
  projectRoot: string,
  touchedContexts: readonly string[] = []
): Promise<DomainDocsReport> {
  const docs = await readDomainDocs(projectRoot);
  return checkDomainDocsConsistency(docs, touchedContexts);
}
