import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  SkillBundle,
  SkillBundleFile,
  SkillSourcePort,
} from '../../application/integrations/service.js';
import { CENTRAL_SKILLS, validateSkillRelativePath } from '../../domain/integrations/model.js';

const MAX_SKILL_FILES = 20;
const MAX_SKILL_FILE_BYTES = 64 * 1024;

async function readSkillDir(
  rootDir: string,
  relPrefix = '',
  depth = 0
): Promise<SkillBundleFile[]> {
  if (depth > 3) throw new Error('Central skill directory exceeds maximum depth.');
  const entries = await readdir(relPrefix ? join(rootDir, relPrefix) : rootDir);
  entries.sort();
  const files: SkillBundleFile[] = [];
  for (const entry of entries) {
    if (entry.startsWith('.')) {
      throw new Error(`Unexpected hidden entry in central skill source: ${entry}`);
    }
    const rel = validateSkillRelativePath(relPrefix ? `${relPrefix}/${entry}` : entry);
    const full = join(rootDir, rel);
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in central skill source: ${rel}`);
    }
    if (stat.isDirectory()) {
      files.push(...(await readSkillDir(rootDir, rel, depth + 1)));
    } else if (stat.isFile()) {
      if (stat.size > MAX_SKILL_FILE_BYTES) {
        throw new Error(`Central skill file exceeds size limit: ${rel}`);
      }
      const content = await readFile(full, 'utf8');
      files.push({ relativePath: rel, content });
    } else {
      throw new Error(`Unsupported filesystem entry in central skill source: ${rel}`);
    }
    if (files.length > MAX_SKILL_FILES) {
      throw new Error('Central skill directory exceeds maximum file count.');
    }
  }
  return files;
}

export class PackageSkillSource implements SkillSourcePort {
  constructor(
    public readonly root: string,
    public readonly version: string
  ) {}

  static async fromPackage(): Promise<PackageSkillSource> {
    const packageRoot = fileURLToPath(new URL('../../..', import.meta.url));
    const pkgRaw = await readFile(join(packageRoot, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { version?: unknown };
    if (typeof pkg.version !== 'string' || !pkg.version.trim()) {
      throw new Error('Could not determine KynCode package version.');
    }
    return new PackageSkillSource(join(packageRoot, 'skills'), pkg.version);
  }

  async loadAll(): Promise<SkillBundle[]> {
    const rootStat = await lstat(this.root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error('Central skills directory is missing or is a symlink.');
    }
    const bundles: SkillBundle[] = [];
    for (const id of CENTRAL_SKILLS) {
      const skillDir = join(this.root, id);
      const stat = await lstat(skillDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Central skill "${id}" is missing or is a symlink.`);
      }
      const files = await readSkillDir(skillDir);
      if (!files.some((file) => file.relativePath === 'SKILL.md')) {
        throw new Error(`Central skill "${id}" is missing SKILL.md.`);
      }
      bundles.push({ id, files });
    }
    return bundles;
  }
}
