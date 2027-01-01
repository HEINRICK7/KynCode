import { validateId } from '../memory/checkpoint.js';
import {
  exactObject,
  digest,
  instant,
  identifier,
  shortText,
  label,
} from '../shared/record-validation.js';
export interface RegistryEntry {
  id: string;
  kind: 'skill' | 'mcp';
  description: string;
  enabled: boolean;
  capabilities: string[];
  source: { kind: 'local'; path: string } | { kind: 'remote'; url: string; revision: string };
}
export interface RegistryReview {
  schemaVersion: 1;
  id: string;
  projectId: string;
  worktreeId: string;
  recordedAt: string;
  entryId: string;
  reviewDigest: string;
  decision: 'approve' | 'revoke';
  note: string;
}
function localPath(value: unknown, kind: RegistryEntry['kind']): string {
  const path = shortText(value, 240);
  if (!/^[A-Za-z0-9._/-]+$/.test(path)) throw new Error('Invalid local registry path.');
  const roots =
    kind === 'skill'
      ? [
          'skills/',
          '.kyncode/skills/',
          '.agents/skills/',
          '.agent/skills/',
          '.claude/skills/',
          '.codex/skills/',
          '.kiro/skills/',
          '.gemini/config/skills/',
        ]
      : ['.kyncode/mcp/'];
  const root = roots.find((r) => path.startsWith(r));
  if (!root) throw new Error('Registry path is outside approved metadata directories.');
  const suffix = path.slice(root.length);
  if (
    suffix
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          /^(?:credentials?|secrets?|passwords?|tokens?|api[_-]?keys?|private[_-]?keys?|id_(?:rsa|ed25519|ecdsa)|logs?|node_modules|dist)(?:[._-]|$)/i.test(
            part
          )
      )
  )
    throw new Error('Unsafe registry path.');
  if (kind === 'skill' ? !/\/SKILL\.md$/.test(suffix) : !/\.(md|json)$/.test(suffix))
    throw new Error('Local registry requires SKILL.md or MCP metadata .md/.json.');
  return path;
}
function remoteUrl(value: unknown): string {
  const text = shortText(value, 500);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Invalid remote source URL.');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.hostname
  )
    throw new Error('Remote registry URLs must use HTTPS without credentials, query or fragment.');
  return url.href;
}
export function validateRegistryManifest(input: unknown): RegistryEntry[] {
  const v = exactObject(input, ['schemaVersion', 'entries']);
  if (v.schemaVersion !== 1 || !Array.isArray(v.entries) || v.entries.length > 50)
    throw new Error('Registry requires schemaVersion 1 and up to 50 entries.');
  const entries = v.entries.map((raw) => {
    const e = exactObject(raw, ['id', 'kind', 'description', 'enabled', 'capabilities', 'source']);
    if (
      (e.kind !== 'skill' && e.kind !== 'mcp') ||
      typeof e.enabled !== 'boolean' ||
      !Array.isArray(e.capabilities) ||
      e.capabilities.length > 12
    )
      throw new Error('Invalid registry entry.');
    const capabilities = e.capabilities.map((c) => shortText(c, 100));
    if (new Set(capabilities).size !== capabilities.length)
      throw new Error('Duplicate capabilities.');
    if (!e.source || typeof e.source !== 'object' || Array.isArray(e.source))
      throw new Error('Missing registry source.');
    const kind = (e.source as Record<string, unknown>).kind;
    let source: RegistryEntry['source'];
    if (kind === 'local') {
      const s = exactObject(e.source, ['kind', 'path']);
      source = { kind, path: localPath(s.path, e.kind) };
    } else if (kind === 'remote') {
      const s = exactObject(e.source, ['kind', 'url', 'revision']);
      source = { kind, url: remoteUrl(s.url), revision: label(s.revision) };
    } else throw new Error('Unknown registry source.');
    return {
      id: identifier(e.id),
      kind: e.kind,
      description: shortText(e.description),
      enabled: e.enabled,
      capabilities: [...capabilities].sort(),
      source,
    } satisfies RegistryEntry;
  });
  if (new Set(entries.map((e) => e.id)).size !== entries.length)
    throw new Error('Duplicate registry entry ID.');
  return entries.sort((a, b) => a.id.localeCompare(b.id));
}
export function validateRegistryReview(input: unknown): RegistryReview {
  const v = exactObject(input, [
    'schemaVersion',
    'id',
    'projectId',
    'worktreeId',
    'recordedAt',
    'entryId',
    'reviewDigest',
    'decision',
    'note',
  ]);
  if (v.schemaVersion !== 1 || (v.decision !== 'approve' && v.decision !== 'revoke'))
    throw new Error('Invalid registry review.');
  return {
    schemaVersion: 1,
    id: validateId(v.id),
    projectId: digest(v.projectId),
    worktreeId: digest(v.worktreeId),
    recordedAt: instant(v.recordedAt),
    entryId: identifier(v.entryId),
    reviewDigest: digest(v.reviewDigest),
    decision: v.decision,
    note: shortText(v.note),
  };
}
