import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateId } from '../../domain/memory/checkpoint.js';

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export class FileRecordRepository<T extends { id: string }> {
  constructor(
    private readonly base: string,
    private readonly segments: readonly string[],
    private readonly validate: (input: unknown) => T,
    private readonly label: string,
    private readonly maxRecordBytes: number,
    private readonly createBase = false
  ) {}

  private async directory(create: boolean): Promise<string | undefined> {
    if (this.createBase && create) await mkdir(this.base, { recursive: true, mode: 0o700 });
    let current: string;
    try {
      current = await realpath(this.base);
    } catch (error) {
      if (!create && missing(error)) return undefined;
      throw error;
    }

    for (const segment of this.segments) {
      if (!/^[a-z0-9_-]+$/.test(segment)) throw new Error('Invalid memory storage segment.');
      current = join(current, segment);
      if (create) {
        try {
          await mkdir(current, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink()) throw new Error('Refusing to follow symlink in memory storage.');
        if (!stat.isDirectory()) throw new Error('Unexpected memory storage entry.');
        if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
          throw new Error('Memory directory is not private; review its permissions.');
      } catch (error) {
        if (!create && missing(error)) return undefined;
        throw error;
      }
    }
    return current;
  }

  async list(): Promise<T[]> {
    const directory = await this.directory(false);
    if (!directory) return [];
    const entries = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort();
    if (entries.length > 2000)
      throw new Error(
        'Local record history exceeds the limit (2000 records). Review/archive manually.'
      );
    const records: T[] = [];
    for (const name of entries) {
      try {
        const id = validateId(name.slice(0, -5));
        const path = join(directory, name);
        const stat = await lstat(path);
        if (stat.isSymbolicLink()) throw new Error('Refusing checkpoint symlink.');
        if (!stat.isFile() || stat.size > this.maxRecordBytes)
          throw new Error('Invalid checkpoint file.');
        const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > this.maxRecordBytes)
            throw new Error('Invalid checkpoint file.');
          if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
            throw new Error('Checkpoint file is not private.');
          const buffer = Buffer.alloc(this.maxRecordBytes + 1);
          let used = 0;
          while (used < buffer.length) {
            const { bytesRead } = await handle.read(buffer, used, buffer.length - used, null);
            if (!bytesRead) break;
            used += bytesRead;
          }
          if (used > this.maxRecordBytes) throw new Error('Checkpoint exceeds file size limit.');
          const record = this.validate(JSON.parse(buffer.subarray(0, used).toString('utf8')));
          if (record.id !== id) throw new Error('Checkpoint filename does not match its ID.');
          records.push(record);
        } finally {
          await handle.close();
        }
      } catch (error) {
        // No raw JSON or secret-bearing values in diagnostics.
        throw new Error('Invalid ' + this.label + ' file in local storage; inspect it manually.', {
          cause: error,
        });
      }
    }
    return records;
  }

  async append(input: T): Promise<void> {
    const checkpoint = this.validate(input);
    const directory = await this.directory(true);
    if (!directory) throw new Error('Memory storage unavailable.');
    if ((await readdir(directory)).filter((name) => name.endsWith('.json')).length >= 2000) {
      throw new Error(
        'Local record history reached the limit (2000 records). Review/archive manually.'
      );
    }
    const text = JSON.stringify(checkpoint) + '\n';
    if (Buffer.byteLength(text) > this.maxRecordBytes)
      throw new Error('Checkpoint exceeds file size limit.');
    const filename = join(directory, checkpoint.id + '.json');
    const temporary = join(directory, '.pending-' + randomUUID());
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(text, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Publish a complete record atomically, without replacing an existing UUID.
      await this.directory(false);
      await link(temporary, filename);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
