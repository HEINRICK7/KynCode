import { createHash } from 'node:crypto';
export function hashRecord(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function stableRecordId(namespace: string, key: unknown): string {
  const hash = hashRecord(['kyncode:v1', namespace, key]);
  return (
    hash.slice(0, 8) +
    '-' +
    hash.slice(8, 12) +
    '-4' +
    hash.slice(13, 16) +
    '-8' +
    hash.slice(17, 20) +
    '-' +
    hash.slice(20, 32)
  );
}
