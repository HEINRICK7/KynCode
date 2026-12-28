import { createHash } from 'node:crypto';
import { basename, parse, relative, resolve, sep } from 'node:path';
import type { ContextCorpus, ContextReader } from '../../application/context/service.js';
import {
  assertContextText,
  parseManifest,
  validateDocumentPath,
  type ContextDocument,
} from '../../domain/context/retrieval.js';
import { gitPaths, readSafeFile, safeFile } from '../workspace/git-files.js';

const manifestPath = '.kyncode/context.json';
const policyPath = '.kyncode/governance.md';
const defaults = [
  'README.md',
  'sophiAgents/context/architecture.md',
  'sophiAgents/context/coding-patterns.md',
];
const maxDocumentBytes = 64000;
const maxCorpusBytes = 2000000;

async function readDocument(root: string, path: string, source = path): Promise<ContextDocument> {
  const bytes = await readSafeFile(root, path, maxDocumentBytes);
  const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  assertContextText(content);
  return { path: source, content, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export class LocalContextReader implements ContextReader {
  constructor(
    private readonly root: string,
    private readonly git: boolean
  ) {}

  async readPolicies(globalPolicy?: string) {
    const policies = [await readDocument(this.root, policyPath)];
    if (globalPolicy !== undefined) {
      const absolute = resolve(globalPolicy);
      validateDocumentPath(basename(absolute));
      const root = parse(absolute).root;
      policies.unshift(
        await readDocument(root, relative(root, absolute).split(sep).join('/'), 'global-policy')
      );
    }
    return policies;
  }

  async readCorpus(): Promise<ContextCorpus> {
    const manifest = await safeFile(this.root, manifestPath);
    let paths: string[];
    if (manifest) {
      const raw = await readSafeFile(this.root, manifestPath, 32000);
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        throw new Error('Context manifest must contain valid UTF-8 JSON.');
      }
      paths = parseManifest(parsed);
    } else {
      paths = defaults;
    }
    const visible = this.git ? new Set(await gitPaths(this.root, paths)) : undefined;
    const documents: ContextDocument[] = [];
    const missingDefaults: string[] = [];
    let totalBytes = 0;
    for (const path of paths) {
      // Check the actual path even when Git would omit it: never follow symlinks.
      const exists = await safeFile(this.root, path);
      if (!exists || (visible && !visible.has(path))) {
        if (manifest) throw new Error('Approved context document missing or ignored: ' + path);
        missingDefaults.push(path);
        continue;
      }
      const document = await readDocument(this.root, path);
      totalBytes += Buffer.byteLength(document.content);
      if (totalBytes > maxCorpusBytes)
        throw new Error('Context corpus exceeds 2 MB; reduce manifest.');
      documents.push(document);
    }
    return { documents, missingDefaults, manifest: manifest ? 'explicit' : 'defaults' };
  }
}
