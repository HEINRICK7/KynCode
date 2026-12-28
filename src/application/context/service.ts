import {
  buildIndex,
  prepareContext,
  type ContextAttachment,
  type ContextDocument,
} from '../../domain/context/retrieval.js';

export interface ContextCorpus {
  documents: ContextDocument[];
  missingDefaults: string[];
  manifest: 'explicit' | 'defaults';
}
export interface ContextReader {
  readPolicies(globalPolicy?: string): Promise<ContextDocument[]>;
  readCorpus(): Promise<ContextCorpus>;
}
export class ContextService {
  constructor(private readonly reader: ContextReader) {}

  async index() {
    const corpus = await this.reader.readCorpus();
    const index = buildIndex(corpus.documents);
    return {
      schemaVersion: 1,
      mode: 'in-memory-rebuilt-per-request',
      manifest: corpus.manifest,
      missingDefaults: corpus.missingDefaults,
      documents: corpus.documents.map(({ path, sha256 }) => ({
        path,
        sha256,
        passages: index.filter((p) => p.path === path).length,
      })),
      passages: index.length,
    };
  }

  async prepare(input: {
    task: string;
    agent: string;
    maxTokens: number;
    globalPolicy?: string;
    attachments?: ContextAttachment[];
  }) {
    const policies = await this.reader.readPolicies(input.globalPolicy);
    const corpus = await this.reader.readCorpus();
    return {
      ...prepareContext({ ...input, policies, documents: corpus.documents }),
      index: {
        mode: 'in-memory-rebuilt-per-request',
        manifest: corpus.manifest,
        documents: corpus.documents.length,
        missingDefaults: corpus.missingDefaults,
      },
    };
  }
}
