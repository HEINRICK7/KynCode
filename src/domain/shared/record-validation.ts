import { assertContextText } from '../context/retrieval.js';

export function exactObject(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Expected a structured record.');
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).length !== keys.length ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new Error('Unexpected or missing record fields.');
  return value;
}
export function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    throw new Error('Invalid SHA-256 digest.');
  return value;
}
export function instant(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    throw new Error('Invalid record timestamp.');
  return value;
}
export function shortText(value: unknown, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\r\n\t]/.test(value))
    throw new Error('Use short, single-line metadata without raw logs.');
  assertContextText(value);
  return value.trim();
}
export function label(value: unknown, max = 128): string {
  const result = shortText(value, max);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(result)) throw new Error('Invalid metadata label.');
  return result;
}
export function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value))
    throw new Error('Invalid record identifier.');
  return value;
}
export function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error('Invalid numeric limit or measurement.');
  return value;
}
