import { baselinePolicy, hasCurrentBridge, syncBridge } from '../../domain/governance/policy.js';

export const policyPath = '.kyncode/governance.md';
const bridgePaths = ['AGENTS.md', 'CLAUDE.md'] as const;
const legacyPaths = [
  'sophiAgents/context/architecture.md',
  'sophiAgents/context/coding-patterns.md',
] as const;
export type ProjectPath =
  | typeof policyPath
  | (typeof bridgePaths)[number]
  | (typeof legacyPaths)[number];

export interface ProjectFiles {
  read(path: ProjectPath): Promise<string | undefined>;
  /** Refuse to replace a file if its content differs from expected (undefined = absent). */
  write(path: ProjectPath, expected: string | undefined, content: string): Promise<void>;
}

export async function bootstrapGovernance(
  files: ProjectFiles
): Promise<{ changed: ProjectPath[] }> {
  // Preflight all files before writing: malformed markers must not cause a partial setup.
  const policy = await files.read(policyPath);
  if (policy !== undefined && !policy.trim())
    throw new Error('Governance policy is empty; edit it before setup.');
  const bridges = await Promise.all(
    bridgePaths.map(async (path) => {
      const old = await files.read(path);
      return { path, old, next: syncBridge(old ?? '') };
    })
  );
  const changed: ProjectPath[] = [];
  if (policy === undefined) {
    await files.write(policyPath, undefined, baselinePolicy);
    changed.push(policyPath);
  }
  for (const b of bridges) {
    if (b.old === b.next) continue;
    await files.write(b.path, b.old, b.next);
    changed.push(b.path);
  }
  return { changed };
}

export async function inspectGovernance(files: ProjectFiles) {
  const policy = await files.read(policyPath);
  const bridges = await Promise.all(
    bridgePaths.map(async (path) => ({
      path,
      ready: hasCurrentBridge(await files.read(path)),
    }))
  );
  const policyReady = Boolean(policy?.trim());
  return {
    ready: policyReady && bridges.every((b) => b.ready),
    policy: { path: policyPath, ready: policyReady },
    bridges,
  };
}

export interface ContextPacket {
  schemaVersion: 1;
  maxChars: number;
  usedChars: number;
  documents: { path: ProjectPath; content: string }[];
  skipped: { path: ProjectPath; reason: 'missing' | 'budget' }[];
}

/** Budget counts UTF-16 code units in document bodies, not JSON overhead or model tokens. */
export async function collectContext(
  files: ProjectFiles,
  maxChars = 24000
): Promise<ContextPacket> {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 1000000) {
    throw new Error('Context budget must be an integer between 1 and 1000000.');
  }
  const policy = await files.read(policyPath);
  if (!policy?.trim()) throw new Error('Governance policy missing or empty; run kyn setup.');
  if (policy.length > maxChars)
    throw new Error('Context budget cannot fit the complete governance policy.');
  const result: ContextPacket = {
    schemaVersion: 1,
    maxChars,
    usedChars: policy.length,
    documents: [{ path: policyPath, content: policy }],
    skipped: [],
  };
  for (const path of legacyPaths) {
    const content = await files.read(path);
    if (!content?.trim()) {
      result.skipped.push({ path, reason: 'missing' });
    } else if (result.usedChars + content.length > maxChars) {
      result.skipped.push({ path, reason: 'budget' });
    } else {
      result.documents.push({ path, content });
      result.usedChars += content.length;
    }
  }
  return result;
}
