import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import type {
  SkillBundleFile,
  SkillTargetStorePort,
} from '../../application/integrations/service.js';
import {
  MANAGED_SKILL_MANIFEST_FILE,
  validateManagedManifest,
  validateSkillRelativePath,
  type CentralSkillId,
  type ExistingSkillDirState,
  type ManagedSkillManifest,
  type SkillDirScope,
} from '../../domain/integrations/model.js';

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function insideRoot(rootReal: string, candidateReal: string): boolean {
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep);
}

function validateBaseSegments(baseRelativeDir: string): string[] {
  if (
    !baseRelativeDir ||
    baseRelativeDir.startsWith('/') ||
    /[\\:\x00-\x1f\x7f]/.test(baseRelativeDir)
  ) {
    throw new Error(`Invalid skill target base directory: ${baseRelativeDir}`);
  }
  const segments = baseRelativeDir.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`Invalid skill target base directory segment: ${baseRelativeDir}`);
  }
  return segments;
}

export class NodeSkillTargetStore implements SkillTargetStorePort {
  constructor(
    private readonly projectRoot: string,
    private readonly userHomeDir: string
  ) {}

  private rootFor(scope: SkillDirScope): string {
    return scope === 'project' ? this.projectRoot : this.userHomeDir;
  }

  describePath(scope: SkillDirScope, baseRelativeDir: string): string {
    return scope === 'user' ? `~/${baseRelativeDir}` : baseRelativeDir;
  }

  private async ensureSafeRoot(root: string): Promise<string> {
    const stat = await lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Root directory is invalid or a symlink: ${root}`);
    }
    return realpath(root);
  }

  private async checkChain(
    rootReal: string,
    segments: readonly string[],
    createMissing: boolean
  ): Promise<{ path: string; state: 'ready' | 'missing' | 'symlink' | 'non_directory' }> {
    let current = rootReal;
    for (const segment of segments) {
      current = join(current, segment);
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink()) return { path: current, state: 'symlink' };
        if (!stat.isDirectory()) return { path: current, state: 'non_directory' };
        const curReal = await realpath(current);
        if (!insideRoot(rootReal, curReal)) return { path: current, state: 'symlink' };
      } catch (error) {
        if (!isMissing(error)) throw error;
        if (!createMissing) return { path: current, state: 'missing' };
        await mkdir(current, { recursive: false });
        const curStat = await lstat(current);
        if (curStat.isSymbolicLink() || !curStat.isDirectory()) {
          return { path: current, state: 'symlink' };
        }
        const curReal = await realpath(current);
        if (!insideRoot(rootReal, curReal)) return { path: current, state: 'symlink' };
      }
    }
    return { path: current, state: 'ready' };
  }

  private async scanDir(
    baseDir: string,
    rootReal: string,
    files: Record<string, string>,
    prefix = '',
    depth = 0
  ): Promise<{ hasSymlink: boolean }> {
    if (depth > 4) return { hasSymlink: false };
    const currentDir = prefix ? join(baseDir, prefix) : baseDir;
    const entries = await readdir(currentDir);
    for (const entry of entries) {
      if (prefix === '' && entry === MANAGED_SKILL_MANIFEST_FILE) continue;
      const rel = prefix ? `${prefix}/${entry}` : entry;
      const full = join(baseDir, rel);
      const stat = await lstat(full);
      if (stat.isSymbolicLink()) return { hasSymlink: true };
      const resolved = await realpath(full);
      if (!insideRoot(rootReal, resolved)) return { hasSymlink: true };
      if (stat.isDirectory()) {
        const nested = await this.scanDir(baseDir, rootReal, files, rel, depth + 1);
        if (nested.hasSymlink) return nested;
      } else if (stat.isFile()) {
        files[rel] = sha256(await readFile(full, 'utf8'));
      }
    }
    return { hasSymlink: false };
  }

  async inspect(
    scope: SkillDirScope,
    baseRelativeDir: string,
    skillId: CentralSkillId
  ): Promise<ExistingSkillDirState> {
    const rootReal = await this.ensureSafeRoot(this.rootFor(scope));
    const segments = [...validateBaseSegments(baseRelativeDir), skillId];
    const checked = await this.checkChain(rootReal, segments, false);
    if (checked.state === 'missing') {
      return {
        kind: 'missing',
        hasSymlink: false,
        manifest: null,
        invalidManifest: false,
        files: {},
      };
    }
    if (checked.state === 'symlink') {
      return {
        kind: 'symlink',
        hasSymlink: true,
        manifest: null,
        invalidManifest: false,
        files: {},
      };
    }
    if (checked.state === 'non_directory') {
      return {
        kind: 'non_directory',
        hasSymlink: false,
        manifest: null,
        invalidManifest: false,
        files: {},
      };
    }

    const files: Record<string, string> = {};
    const scan = await this.scanDir(checked.path, rootReal, files);
    if (scan.hasSymlink) {
      return {
        kind: 'directory',
        hasSymlink: true,
        manifest: null,
        invalidManifest: false,
        files,
      };
    }

    let manifest: ManagedSkillManifest | null = null;
    let invalidManifest = false;
    const manifestPath = join(checked.path, MANAGED_SKILL_MANIFEST_FILE);
    try {
      const stat = await lstat(manifestPath);
      if (stat.isSymbolicLink()) {
        return {
          kind: 'directory',
          hasSymlink: true,
          manifest: null,
          invalidManifest: false,
          files,
        };
      }
      if (!stat.isFile()) {
        invalidManifest = true;
      } else {
        const parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
        manifest = validateManagedManifest(parsed);
        if (!manifest) invalidManifest = true;
      }
    } catch (error) {
      if (!isMissing(error)) invalidManifest = true;
    }

    return {
      kind: 'directory',
      hasSymlink: false,
      manifest,
      invalidManifest,
      files,
    };
  }

  private async writeAtomic(
    rootReal: string,
    targetDirSegments: readonly string[],
    relativePath: string,
    content: string
  ): Promise<void> {
    const fileParts = relativePath.split('/');
    const fileName = fileParts.pop();
    if (!fileName) throw new Error(`Invalid skill file path: ${relativePath}`);
    const dirCheck = await this.checkChain(rootReal, [...targetDirSegments, ...fileParts], true);
    if (dirCheck.state !== 'ready') {
      throw new Error(`Refusing unsafe skill directory for ${relativePath}`);
    }
    const targetPath = join(dirCheck.path, fileName);
    try {
      const existingStat = await lstat(targetPath);
      if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
        throw new Error(`Refusing to overwrite non-regular file or symlink: ${relativePath}`);
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const tmpPath = join(dirname(targetPath), `.kyn-${randomUUID()}.tmp`);
    try {
      const handle = await open(
        tmpPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o644
      );
      try {
        await handle.writeFile(content, 'utf8');
      } finally {
        await handle.close();
      }
      const recheck = await this.checkChain(rootReal, [...targetDirSegments, ...fileParts], false);
      if (recheck.state !== 'ready') {
        throw new Error(`Target directory changed during write: ${relativePath}`);
      }
      await rename(tmpPath, targetPath);
    } finally {
      await rm(tmpPath, { force: true });
    }
  }

  async write(
    scope: SkillDirScope,
    baseRelativeDir: string,
    skillId: CentralSkillId,
    files: SkillBundleFile[],
    manifest: ManagedSkillManifest
  ): Promise<void> {
    const rootReal = await this.ensureSafeRoot(this.rootFor(scope));
    const segments = [...validateBaseSegments(baseRelativeDir), skillId];
    const dirCheck = await this.checkChain(rootReal, segments, true);
    if (dirCheck.state !== 'ready') {
      throw new Error(
        `Refusing unsafe skill directory: ${this.describePath(scope, baseRelativeDir)}/${skillId}`
      );
    }
    for (const file of files) {
      validateSkillRelativePath(file.relativePath);
      await this.writeAtomic(rootReal, segments, file.relativePath, file.content);
    }
    await this.writeAtomic(
      rootReal,
      segments,
      MANAGED_SKILL_MANIFEST_FILE,
      JSON.stringify(manifest, null, 2) + '\n'
    );
  }
}
