import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { validateSafeRelativePath } from '../../domain/autonomous/config.js';
import type { DetectedPackageInfo, ProjectManifestFacts } from '../../domain/autonomous/detect.js';
import { readSafeFile, safeFile } from '../workspace/git-files.js';

async function readJsonSafe(root: string, rel: string): Promise<Record<string, unknown> | null> {
  try {
    const found = await safeFile(root, rel);
    if (!found) return null;
    const raw = await readSafeFile(root, rel, 256 * 1024);
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function existsSafe(root: string, rel: string): Promise<boolean> {
  try {
    return Boolean(await safeFile(root, rel));
  } catch {
    return false;
  }
}

async function safeContainedDir(rootReal: string, relDir: string): Promise<string | null> {
  let clean: string;
  try {
    clean = validateSafeRelativePath(relDir, 'workspace directory');
  } catch {
    return null;
  }
  let current = rootReal;
  for (const part of clean.split('/')) {
    current = join(current, part);
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
      const real = await realpath(current);
      if (real !== rootReal && !real.startsWith(rootReal + sep)) return null;
    } catch {
      return null;
    }
  }
  return current;
}

async function collectWorkspaces(root: string, patterns: string[]): Promise<DetectedPackageInfo[]> {
  const rootReal = await realpath(root);
  const dirs = new Set<string>();
  for (const pat of patterns) {
    const clean = pat.replace(/\\/g, '/').replace(/\/+$/, '');
    if (clean.endsWith('/*')) {
      const parent = clean.slice(0, -2);
      const safeParent = await safeContainedDir(rootReal, parent);
      if (!safeParent) continue;
      try {
        const entries = await readdir(safeParent, { withFileTypes: true });
        for (const e of entries) {
          if (
            e.isDirectory() &&
            !e.isSymbolicLink() &&
            !e.name.startsWith('.') &&
            e.name !== 'node_modules'
          ) {
            const candidate = `${parent}/${e.name}`;
            if (await safeContainedDir(rootReal, candidate)) dirs.add(candidate);
          }
        }
      } catch {
        // Ignore unreadable workspace parent directory.
      }
    } else if (!clean.includes('*') && clean) {
      if (await safeContainedDir(rootReal, clean)) dirs.add(clean);
    }
  }
  const packages: DetectedPackageInfo[] = [];
  for (const dir of [...dirs].sort().slice(0, 40)) {
    const pkg = await readJsonSafe(root, `${dir}/package.json`);
    if (!pkg) continue;
    const scripts: Record<string, string> = {};
    if (pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) {
      for (const [k, v] of Object.entries(pkg.scripts as Record<string, unknown>)) {
        if (typeof v === 'string') scripts[k] = v;
      }
    }
    const deps = new Set<string>();
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const obj = pkg[field];
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const key of Object.keys(obj as Record<string, unknown>)) deps.add(key);
      }
    }
    packages.push({
      name: typeof pkg.name === 'string' ? pkg.name : (dir.split('/').pop() ?? dir),
      path: dir,
      scripts,
      dependencies: [...deps],
    });
  }
  return packages;
}

export async function inspectProjectManifests(root: string): Promise<ProjectManifestFacts> {
  const candidates = [
    'package.json',
    'pnpm-workspace.yaml',
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
    'pyproject.toml',
    'go.mod',
    'Cargo.toml',
    'coverage/lcov.info',
    'openapi.json',
    'openapi.yaml',
    'openapi.yml',
    'docs/openapi.json',
    'docs/openapi.yaml',
  ];
  const filesPresent: string[] = [];
  for (const rel of candidates) {
    if (await existsSafe(root, rel)) filesPresent.push(rel);
  }

  const rootPkg = await readJsonSafe(root, 'package.json');
  let rootPackageJson: ProjectManifestFacts['rootPackageJson'] = null;
  let workspacePatterns: string[] = [];

  if (rootPkg) {
    const scripts: Record<string, string> = {};
    if (rootPkg.scripts && typeof rootPkg.scripts === 'object' && !Array.isArray(rootPkg.scripts)) {
      for (const [k, v] of Object.entries(rootPkg.scripts as Record<string, unknown>)) {
        if (typeof v === 'string') scripts[k] = v;
      }
    }
    const allDeps = new Set<string>();
    for (const field of ['dependencies', 'devDependencies']) {
      const obj = rootPkg[field];
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const key of Object.keys(obj as Record<string, unknown>)) allDeps.add(key);
      }
    }
    if (Array.isArray(rootPkg.workspaces)) {
      workspacePatterns = rootPkg.workspaces.filter((w): w is string => typeof w === 'string');
    } else if (
      rootPkg.workspaces &&
      typeof rootPkg.workspaces === 'object' &&
      Array.isArray((rootPkg.workspaces as Record<string, unknown>).packages)
    ) {
      workspacePatterns = (
        (rootPkg.workspaces as Record<string, unknown>).packages as unknown[]
      ).filter((w): w is string => typeof w === 'string');
    }
    rootPackageJson = {
      scripts,
      workspaces: workspacePatterns,
      hasTypeScript: allDeps.has('typescript') || (await existsSafe(root, 'tsconfig.json')),
      hasVitest: allDeps.has('vitest'),
      hasEslint: allDeps.has('eslint'),
      hasPlaywright: allDeps.has('@playwright/test') || allDeps.has('playwright'),
      hasStryker: allDeps.has('@stryker-mutator/core'),
    };
  }

  const hasPnpmWorkspace = filesPresent.includes('pnpm-workspace.yaml');
  if (hasPnpmWorkspace && workspacePatterns.length === 0) {
    try {
      const raw = (await readSafeFile(root, 'pnpm-workspace.yaml', 16 * 1024)).toString('utf8');
      for (const line of raw.split(/\r?\n/)) {
        const m = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*$/.exec(line);
        if (m) workspacePatterns.push(m[1].trim());
      }
    } catch {
      // Ignore unreadable pnpm-workspace.yaml.
    }
  }

  const packages = workspacePatterns.length ? await collectWorkspaces(root, workspacePatterns) : [];
  const openApiSpecPath =
    ['openapi.json', 'openapi.yaml', 'openapi.yml', 'docs/openapi.json', 'docs/openapi.yaml'].find(
      (p) => filesPresent.includes(p)
    ) ?? null;

  let hasDocsDomain = false;
  try {
    const entries = await readdir(join(root, 'docs', 'domain'));
    hasDocsDomain = entries.some((e) => e.endsWith('.md'));
  } catch {
    hasDocsDomain = false;
  }

  return {
    filesPresent,
    rootPackageJson,
    packages,
    hasPnpmWorkspace,
    hasPomXml: filesPresent.includes('pom.xml'),
    hasGradle: filesPresent.includes('build.gradle') || filesPresent.includes('build.gradle.kts'),
    hasPyproject: filesPresent.includes('pyproject.toml'),
    hasGoMod: filesPresent.includes('go.mod'),
    hasCargoToml: filesPresent.includes('Cargo.toml'),
    openApiSpecPath,
    hasDocsDomain,
  };
}
