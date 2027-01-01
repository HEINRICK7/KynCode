// Pure stack autodetector and curated config templates (no Node/FS imports).
import {
  defaultUnifiedConfig,
  type ArchPreset,
  type KynUnifiedConfig,
  type SafeCommandSpec,
  type WorkspaceSpec,
} from './config.js';
import { CONFIG_SCHEMA_ID } from './config-schema.js';

export const CONFIG_TEMPLATES = [
  'node-ts-hexagonal',
  'spring-modulith',
  'python-clean',
  'go-clean',
  'monorepo-web-api',
] as const;
export type ConfigTemplateId = (typeof CONFIG_TEMPLATES)[number];

export interface DetectedPackageInfo {
  name: string;
  path: string;
  scripts: Record<string, string>;
  dependencies: string[];
}

export interface ProjectManifestFacts {
  filesPresent: string[];
  rootPackageJson: {
    scripts: Record<string, string>;
    workspaces: string[];
    hasTypeScript: boolean;
    hasVitest: boolean;
    hasEslint: boolean;
    hasPlaywright: boolean;
    hasStryker: boolean;
  } | null;
  packages: DetectedPackageInfo[];
  hasPnpmWorkspace: boolean;
  hasPomXml: boolean;
  hasGradle: boolean;
  hasPyproject: boolean;
  hasGoMod: boolean;
  hasCargoToml: boolean;
  openApiSpecPath: string | null;
  hasDocsDomain: boolean;
}

export interface DetectionResult {
  stacks: string[];
  config: KynUnifiedConfig;
  notes: string[];
}

function cmd(id: string, program: string, args: string[], timeoutMs = 60000): SafeCommandSpec {
  return { id, program, args, timeoutMs };
}

function slug(raw: string): string {
  const cleaned = raw
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || 'pkg';
}

export function buildTemplateConfig(
  template: ConfigTemplateId,
  autonomousMode = false
): KynUnifiedConfig {
  const preset: ArchPreset =
    template === 'spring-modulith'
      ? 'modular-monolith'
      : template === 'monorepo-web-api'
        ? 'hexagonal'
        : 'hexagonal';
  const cfg = defaultUnifiedConfig(preset, autonomousMode);
  cfg.$schema = CONFIG_SCHEMA_ID;

  switch (template) {
    case 'node-ts-hexagonal':
      cfg.gates.tier1 = [
        cmd('typecheck', 'npm', ['run', 'typecheck']),
        cmd('lint', 'npm', ['run', 'lint']),
      ];
      cfg.gates.tier2 = [cmd('unit-tests', 'npm', ['test'])];
      cfg.gates.tier3 = [cmd('build', 'npm', ['run', 'build'])];
      cfg.gates.domainCoverage = {
        enabled: true,
        format: 'lcov',
        reportPath: 'coverage/lcov.info',
        domainGlobs: ['src/domain/**'],
        minLinePct: 80,
      };
      break;
    case 'spring-modulith':
      cfg.architecture.sourceRoot = 'src/main/java';
      cfg.gates.tier1 = [cmd('compile', 'mvn', ['-q', '-DskipTests', 'test-compile'], 120000)];
      cfg.gates.tier2 = [cmd('unit-tests', 'mvn', ['-q', 'test'], 180000)];
      cfg.gates.tier3 = [cmd('verify', 'mvn', ['-q', 'verify'], 240000)];
      cfg.gates.domainCoverage = {
        enabled: true,
        format: 'jacoco-xml',
        reportPath: 'target/site/jacoco/jacoco.xml',
        domainGlobs: ['**/domain/**'],
        minLinePct: 80,
      };
      break;
    case 'python-clean':
      cfg.gates.tier1 = [cmd('compilecheck', 'python3', ['-m', 'compileall', '-q', 'src'])];
      cfg.gates.tier2 = [cmd('pytest', 'pytest', ['-q'], 120000)];
      break;
    case 'go-clean':
      cfg.architecture.sourceRoot = '.';
      cfg.gates.tier1 = [cmd('go-vet', 'go', ['vet', './...'], 120000)];
      cfg.gates.tier2 = [cmd('go-test', 'go', ['test', './...'], 180000)];
      cfg.gates.tier3 = [cmd('go-build', 'go', ['build', './...'], 180000)];
      break;
    case 'monorepo-web-api':
      cfg.architecture.frontendGeneratedPaths = ['packages/web/src/api/generated/**'];
      cfg.architecture.frontendModelPaths = ['packages/web/src/domain/model/**'];
      cfg.contracts = {
        triggerPaths: ['packages/backend/src/http/**'],
        protectedPaths: ['packages/web/src/api/generated/**'],
        openApiSpecPath: 'openapi.json',
        specGenerator: null,
        clientGenerator: null,
      };
      cfg.gates.tier1 = [cmd('typecheck', 'npm', ['run', 'typecheck'])];
      cfg.gates.tier2 = [cmd('unit-tests', 'npm', ['run', 'test:run'])];
      cfg.gates.tier3 = [cmd('build', 'npm', ['run', 'build'])];
      break;
  }
  return cfg;
}

export function detectProjectConfig(
  facts: ProjectManifestFacts,
  options: { preset?: ArchPreset; autonomousMode?: boolean } = {}
): DetectionResult {
  const stacks: string[] = [];
  const notes: string[] = [];
  const preset =
    options.preset ?? (facts.hasPomXml || facts.hasGradle ? 'modular-monolith' : 'hexagonal');
  const cfg = defaultUnifiedConfig(preset, Boolean(options.autonomousMode));
  cfg.$schema = CONFIG_SCHEMA_ID;

  const pkgRunner = facts.hasPnpmWorkspace ? 'pnpm' : 'npm';

  if (facts.rootPackageJson) {
    const { scripts, hasTypeScript, hasVitest, hasEslint, hasPlaywright, hasStryker } =
      facts.rootPackageJson;
    stacks.push(hasTypeScript ? 'node-typescript' : 'node-javascript');
    if (scripts.typecheck) cfg.gates.tier1.push(cmd('typecheck', pkgRunner, ['run', 'typecheck']));
    else if (hasTypeScript) cfg.gates.tier1.push(cmd('tsc', 'npx', ['tsc', '--noEmit']));
    if (scripts.lint) cfg.gates.tier1.push(cmd('lint', pkgRunner, ['run', 'lint']));
    else if (hasEslint) cfg.gates.tier1.push(cmd('eslint', 'npx', ['eslint', 'src']));
    if (scripts['format:check'])
      cfg.gates.tier1.push(cmd('format-check', pkgRunner, ['run', 'format:check']));

    if (scripts['test:run']) cfg.gates.tier2.push(cmd('test', pkgRunner, ['run', 'test:run']));
    else if (scripts.test) cfg.gates.tier2.push(cmd('test', pkgRunner, ['test']));
    else if (hasVitest) cfg.gates.tier2.push(cmd('vitest', 'npx', ['vitest', 'run']));

    if (scripts.build) cfg.gates.tier3.push(cmd('build', pkgRunner, ['run', 'build']));
    if (scripts['test:e2e'])
      cfg.gates.tier3.push(cmd('e2e', pkgRunner, ['run', 'test:e2e'], 180000));
    else if (hasPlaywright)
      notes.push('Playwright detected; add your E2E command to gates.tier3 if ready.');

    if (hasStryker) {
      cfg.gates.mutation = {
        enabled: false,
        tool: 'stryker-json',
        reportPath: 'reports/mutation/mutation.json',
        domainGlobs: ['src/domain/**'],
        minScorePct: 70,
      };
      notes.push('Stryker detected; enable gates.mutation when mutation reports are generated.');
    }
    if (facts.filesPresent.includes('coverage/lcov.info')) {
      cfg.gates.domainCoverage = {
        enabled: true,
        format: 'lcov',
        reportPath: 'coverage/lcov.info',
        domainGlobs: ['src/domain/**'],
        minLinePct: 80,
      };
    }
  } else if (facts.hasPomXml) {
    stacks.push('java-maven');
    cfg.architecture.sourceRoot = 'src/main/java';
    cfg.gates.tier1.push(cmd('mvn-compile', 'mvn', ['-q', '-DskipTests', 'test-compile'], 120000));
    cfg.gates.tier2.push(cmd('mvn-test', 'mvn', ['-q', 'test'], 180000));
    cfg.gates.tier3.push(cmd('mvn-verify', 'mvn', ['-q', 'verify'], 240000));
    cfg.gates.domainCoverage = {
      enabled: false,
      format: 'jacoco-xml',
      reportPath: 'target/site/jacoco/jacoco.xml',
      domainGlobs: ['**/domain/**'],
      minLinePct: 80,
    };
    notes.push('Maven detected; enable gates.domainCoverage once JaCoCo XML is configured.');
  } else if (facts.hasGradle) {
    stacks.push('jvm-gradle');
    cfg.architecture.sourceRoot = 'src/main';
    cfg.gates.tier1.push(
      cmd('gradle-compile', 'gradle', ['compileJava', 'compileTestJava'], 120000)
    );
    cfg.gates.tier2.push(cmd('gradle-test', 'gradle', ['test'], 180000));
    cfg.gates.tier3.push(cmd('gradle-check', 'gradle', ['check'], 240000));
  } else if (facts.hasPyproject) {
    stacks.push('python');
    cfg.gates.tier1.push(cmd('compilecheck', 'python3', ['-m', 'compileall', '-q', 'src']));
    cfg.gates.tier2.push(cmd('pytest', 'pytest', ['-q'], 120000));
  } else if (facts.hasGoMod) {
    stacks.push('go');
    cfg.architecture.sourceRoot = '.';
    cfg.gates.tier1.push(cmd('go-vet', 'go', ['vet', './...'], 120000));
    cfg.gates.tier2.push(cmd('go-test', 'go', ['test', './...'], 180000));
    cfg.gates.tier3.push(cmd('go-build', 'go', ['build', './...'], 180000));
  } else if (facts.hasCargoToml) {
    stacks.push('rust');
    cfg.gates.tier1.push(cmd('cargo-check', 'cargo', ['check'], 120000));
    cfg.gates.tier2.push(cmd('cargo-test', 'cargo', ['test'], 180000));
    cfg.gates.tier3.push(cmd('cargo-build', 'cargo', ['build'], 180000));
  } else {
    notes.push('No recognized stack manifest found; safe empty defaults generated.');
  }

  if (facts.packages.length > 0) {
    const nameToId = new Map<string, string>();
    const usedIds = new Set<string>();
    for (const pkg of facts.packages) {
      let id = slug(pkg.name || pkg.path.split('/').pop() || 'pkg');
      let counter = 2;
      while (usedIds.has(id)) id = `${slug(pkg.name)}-${counter++}`;
      usedIds.add(id);
      nameToId.set(pkg.name, id);
    }
    const workspaces: WorkspaceSpec[] = facts.packages.slice(0, 40).map((pkg) => {
      const id = nameToId.get(pkg.name)!;
      const dependsOn = pkg.dependencies
        .map((dep) => nameToId.get(dep))
        .filter((dep): dep is string => Boolean(dep) && dep !== id);
      const verifyCommands: SafeCommandSpec[] = [];
      if (pkg.scripts.build) verifyCommands.push(cmd('build', pkgRunner, ['run', 'build']));
      if (pkg.scripts['test:run']) verifyCommands.push(cmd('test', pkgRunner, ['run', 'test:run']));
      else if (pkg.scripts.test) verifyCommands.push(cmd('test', pkgRunner, ['test']));
      return {
        id,
        path: pkg.path,
        dependsOn: [...new Set(dependsOn)].sort(),
        verifyCommands,
      };
    });
    cfg.monorepo.workspaces = workspaces;
    notes.push(`Detected ${workspaces.length} monorepo workspace(s).`);
  }

  if (facts.openApiSpecPath) {
    cfg.contracts = {
      triggerPaths: facts.packages.length ? ['packages/*/src/http/**'] : ['src/http/**'],
      protectedPaths: facts.packages.length
        ? ['packages/*/src/api/generated/**']
        : ['src/api/generated/**'],
      openApiSpecPath: facts.openApiSpecPath,
      specGenerator: null,
      clientGenerator: null,
    };
    notes.push(`Detected OpenAPI spec at ${facts.openApiSpecPath}.`);
  }

  if (!facts.hasDocsDomain) {
    notes.push(
      'Create docs/domain/<context>.md with ## Glossário and ## Regras to enable domain-check.'
    );
  }

  return { stacks, config: cfg, notes };
}
