import { createReadStream } from 'node:fs';

export async function readJsonInput(input: string, limit = 128000): Promise<unknown> {
  const stream = input === '-' ? process.stdin : createReadStream(input);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new Error('JSON input exceeds size limit.');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Input must contain valid JSON.');
  }
}
