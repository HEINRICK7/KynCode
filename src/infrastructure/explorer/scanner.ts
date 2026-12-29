import { createHash } from 'node:crypto';
import { dirname, posix } from 'node:path';
import ts from 'typescript';
import type { ProjectScannerPort } from '../../application/explorer/service.js';
import type {
  ArchDomain,
  ArchEdge,
  ArchEdgeRelation,
  ArchGraph,
  ArchLayer,
  ArchNode,
  ArchNodeKind,
  ArchScanResult,
  DiscoveredModule,
  DiscoveredRelation,
} from '../../domain/explorer/model.js';
import { gitPaths, readSafeFile, safeFile } from '../workspace/git-files.js';

const MAX_SCAN_FILES = 1500;
const MAX_FILE_BYTES = 512 * 1024;
const SKIP_SEGMENT =
  /^(?:node_modules|dist|build|coverage|vendor|\.git|\.env(?:\.|$)|credentials?(?:[._-]|$)|secrets?(?:[._-]|$)|passwords?(?:[._-]|$)|tokens?(?:[._-]|$)|api[_-]?keys?(?:[._-]|$)|private[_-]?keys?(?:[._-]|$)|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx|kdbx))$/i;
const MANIFEST_NAMES = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'build.gradle',
  'build.gradle.kts',
  'AndroidManifest.xml',
  'docker-compose.yml',
  'docker-compose.yaml',
  'schema.prisma',
];
const SOURCE_EXT = /\.(?:[cm]?ts|tsx|[cm]?js|jsx|py|go|rs|kt|java|sql)$/i;
const TS_JS_EXT = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/i;
const EXTERNAL_SDK_PREFIXES = [
  '@aws-sdk/',
  '@google/',
  'openai',
  'stripe',
  '@supabase/',
  'firebase',
  'twilio',
  'resend',
  'nodemailer',
];
const DB_MODULES = [
  'prisma',
  '@prisma/client',
  'drizzle-orm',
  'mongoose',
  'pg',
  'better-sqlite3',
  'sqlite3',
  'typeorm',
];
const QUEUE_MODULES = [
  'bullmq',
  'amqplib',
  'kafkajs',
  'ioredis',
  '@aws-sdk/client-sqs',
  'bee-queue',
];

function isSafePath(path: string): boolean {
  const parts = path.split('/');
  return !parts.some(
    (p, i) => SKIP_SEGMENT.test(p) || (p.startsWith('.') && !(i === 0 && p === '.kyncode'))
  );
}

function classifyLayer(path: string): ArchLayer {
  const lower = path.toLowerCase();
  if (/^tests?\/|\.(?:test|spec)\.|^scripts\/smoke-/.test(lower)) return 'test';
  if (
    lower.startsWith('.kyncode/') ||
    /^config\//.test(lower) ||
    MANIFEST_NAMES.some((m) => lower.endsWith(m.toLowerCase()))
  )
    return 'config';
  if (/\/domain\/|^domain\//.test(lower)) return 'domain';
  if (/\/application\/|^application\/|\/use[-_]?cases?\//.test(lower)) return 'application';
  if (/\/infrastructure\/|^infrastructure\/|\/adapters?\/|\/repositor/.test(lower))
    return 'infrastructure';
  if (/\/presentation\/|^presentation\/|\/controllers?\/|\/routes?\/|\/commands\//.test(lower))
    return 'presentation';
  if (/^ui\/|\/components?\/|\/pages?\/|\.tsx$|\.jsx$/.test(lower)) return 'frontend';
  if (/\/workers?\/|worker\./.test(lower)) return 'worker';
  if (/prisma|migrations?|\.sql$|drizzle/.test(lower)) return 'database';
  if (/\/queues?\/|queue\./.test(lower)) return 'queue';
  return 'backend';
}

function classifyKind(path: string, layer: ArchLayer): ArchNodeKind {
  const lower = path.toLowerCase();
  if (layer === 'test') return 'test-suite';
  if (layer === 'config') return 'policy';
  if (layer === 'worker') return 'worker';
  if (layer === 'database') return 'database';
  if (layer === 'queue') return 'queue';
  if (layer === 'frontend') return 'component';
  if (/repositor|store\.ts/.test(lower)) return 'repository';
  if (/service\.ts/.test(lower)) return 'service';
  if (/routes?|endpoint|controller/.test(lower)) return 'endpoint';
  return 'module';
}

function inferDomain(path: string): string {
  const parts = path.split('/');
  if (parts[0] === 'src' && parts.length >= 3) {
    const candidate = parts[2].toLowerCase().replace(/[^a-z0-9._-]/g, '-');
    if (
      ['domain', 'application', 'infrastructure', 'presentation'].includes(parts[1]) &&
      !candidate.includes('.')
    ) {
      return candidate || 'core';
    }
    return parts[1].toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'core';
  }
  if (parts[0] === 'ui' && parts.length >= 2)
    return parts[1].toLowerCase().replace(/[^a-z0-9._-]/g, '-') || 'ui';
  if (parts[0] === 'tests' || parts[0] === 'scripts') return 'verification';
  if (parts[0] === '.kyncode') return 'governance';
  return 'core';
}

function detectStack(path: string): string {
  if (/\.tsx?$/i.test(path) || /\.m?ts$/i.test(path)) return 'TypeScript';
  if (/\.jsx?$|\.[cm]?js$/i.test(path)) return 'JavaScript';
  if (/\.kt$/i.test(path)) return 'Kotlin';
  if (/\.java$/i.test(path)) return 'Java';
  if (/\.py$/i.test(path)) return 'Python';
  if (/\.go$/i.test(path)) return 'Go';
  if (/\.rs$/i.test(path)) return 'Rust';
  if (/\.sql$/i.test(path)) return 'SQL';
  return 'Other';
}

function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  allFiles: ReadonlySet<string>
): string | null {
  const base = posix.normalize(posix.join(dirname(fromFile), specifier));
  const stripped = base.replace(/\.(?:[cm]?js|jsx)$/i, '');
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.js`,
    `${stripped}.mjs`,
    `${stripped}/index.ts`,
  ];
  for (const c of candidates) {
    if (allFiles.has(c)) return c;
  }
  return null;
}

function analyzeTsJs(
  path: string,
  code: string,
  allFiles: ReadonlySet<string>
): { symbols: string[]; relations: DiscoveredRelation[] } {
  const symbols = new Set<string>();
  const relations: DiscoveredRelation[] = [];
  const kind = /\.tsx$/i.test(path)
    ? ts.ScriptKind.TSX
    : /\.jsx$/i.test(path)
      ? ts.ScriptKind.JSX
      : /\.[cm]?js$/i.test(path)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, kind);
  const fromLayer = classifyLayer(path);
  const lineOf = (node: ts.Node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const pushRel = (
    toTarget: string,
    relation: ArchEdgeRelation,
    node: ts.Node,
    label: string,
    evidenceLevel: 'verified_code' | 'inferred' = 'verified_code'
  ) => {
    relations.push({
      fromFile: path,
      toTarget,
      relation,
      line: lineOf(node),
      label,
      evidenceLevel,
    });
  };

  const handleSpecifier = (spec: string, node: ts.Node) => {
    if (spec.startsWith('.')) {
      const resolved = resolveRelativeImport(path, spec, allFiles);
      if (resolved) {
        const toLayer = classifyLayer(resolved);
        let rel: ArchEdgeRelation = 'import';
        if (fromLayer === 'test') rel = 'test_covers';
        else if (fromLayer === 'application' && toLayer === 'domain') rel = 'service_domain';
        else if (toLayer === 'database' || /file-record-repository/i.test(resolved))
          rel = 'db_access';
        pushRel(resolved, rel, node, spec, 'verified_code');
      }
      return;
    }
    if (DB_MODULES.some((m) => spec === m || spec.startsWith(m + '/'))) {
      pushRel(spec, 'db_access', node, spec, 'verified_code');
    } else if (QUEUE_MODULES.some((m) => spec === m || spec.startsWith(m + '/'))) {
      const rel: ArchEdgeRelation = fromLayer === 'worker' ? 'queue_consume' : 'queue_publish';
      pushRel(spec, rel, node, spec, 'inferred');
    } else if (EXTERNAL_SDK_PREFIXES.some((p) => spec.startsWith(p))) {
      pushRel(spec, 'external_sdk', node, spec, 'verified_code');
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) symbols.add(node.name.text);
    else if (ts.isClassDeclaration(node) && node.name) symbols.add(node.name.text);
    else if (ts.isInterfaceDeclaration(node)) symbols.add(node.name.text);
    else if (ts.isTypeAliasDeclaration(node)) symbols.add(node.name.text);
    else if (ts.isEnumDeclaration(node)) symbols.add(node.name.text);
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (
        ts.isVariableDeclarationList(node.parent) &&
        ts.isVariableStatement(node.parent.parent) &&
        ts.isSourceFile(node.parent.parent.parent)
      ) {
        symbols.add(node.name.text);
      }
    }

    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      handleSpecifier(node.moduleSpecifier.text, node);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      handleSpecifier(node.moduleSpecifier.text, node);
    } else if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'fetch') {
        const arg = node.arguments[0];
        const target = arg && ts.isStringLiteral(arg) ? arg.text.slice(0, 120) : 'http:fetch';
        pushRel(target, 'http_call', node, `fetch(${target})`, 'verified_code');
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const prop = node.expression.name.text;
        const objText = node.expression.expression.getText(source);
        if (
          /^(?:axios|http|api)$/i.test(objText) &&
          /^(?:get|post|put|patch|delete|request)$/i.test(prop)
        ) {
          pushRel(
            `http:${objText}.${prop}`,
            'http_call',
            node,
            `${objText}.${prop}`,
            'verified_code'
          );
        } else if (
          /^(?:app|router)$/i.test(objText) &&
          /^(?:get|post|put|patch|delete)$/i.test(prop)
        ) {
          const arg = node.arguments[0];
          const route = arg && ts.isStringLiteral(arg) ? arg.text.slice(0, 80) : prop;
          pushRel(
            `route:${prop.toUpperCase()} ${route}`,
            'http_call',
            node,
            `${prop.toUpperCase()} ${route}`,
            'verified_code'
          );
        } else if (/^(?:prisma|db)$/i.test(objText)) {
          pushRel(
            `db:${objText}.${prop}`,
            'db_access',
            node,
            `${objText}.${prop}`,
            'verified_code'
          );
        } else if (/queue|producer/i.test(objText) && /publish|enqueue|add|send/i.test(prop)) {
          pushRel(`queue:${prop}`, 'queue_publish', node, `${objText}.${prop}`, 'inferred');
        } else if (/worker|consumer/i.test(objText) && /consume|subscribe|process|on/i.test(prop)) {
          pushRel(`queue:${prop}`, 'queue_consume', node, `${objText}.${prop}`, 'inferred');
        }
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(source);

  return { symbols: [...symbols].sort().slice(0, 80), relations };
}

function buildSuggestedGraph(
  projectName: string,
  now: string,
  modules: readonly DiscoveredModule[],
  relations: readonly DiscoveredRelation[]
): ArchGraph {
  const domainSet = new Set<string>();
  const nodeMap = new Map<string, ArchNode>();
  const fileToNodeId = new Map<string, string>();

  for (const mod of modules) {
    if (mod.layer === 'test' || mod.layer === 'config') continue;
    const nodeId = `${mod.layer}:${mod.domain}`;
    domainSet.add(mod.domain);
    fileToNodeId.set(mod.path, nodeId);
    const existing = nodeMap.get(nodeId);
    if (existing) {
      if (existing.files.length < 80) existing.files.push(mod.path);
      for (const s of mod.symbols) {
        if (existing.symbols.length < 120 && !existing.symbols.includes(s))
          existing.symbols.push(s);
      }
    } else {
      nodeMap.set(nodeId, {
        id: nodeId,
        label: `${mod.domain} (${mod.layer})`,
        kind: mod.kind,
        layer: mod.layer,
        domain: mod.domain,
        responsibility: `Discovered ${mod.layer} modules for domain "${mod.domain}" (scanner proposal — review before applying).`,
        technology: mod.stack,
        files: [mod.path],
        symbols: mod.symbols.slice(0, 60),
        tests: [],
        specIds: [],
        knowledgeRefs: [],
        verificationState: 'inferred',
        evidence: [{ source: 'ast-scanner', file: mod.path, digest: mod.sha256 }],
      });
    }
  }

  // Map test coverage onto target nodes.
  for (const rel of relations) {
    if (rel.relation !== 'test_covers') continue;
    const targetNodeId = fileToNodeId.get(rel.toTarget);
    if (!targetNodeId) continue;
    const node = nodeMap.get(targetNodeId);
    if (node && node.tests.length < 80 && !node.tests.includes(rel.fromFile)) {
      node.tests.push(rel.fromFile);
    }
  }

  const domains: ArchDomain[] = [...domainSet].sort().map((id) => ({
    id,
    label: id.charAt(0).toUpperCase() + id.slice(1),
    description: `Domain "${id}" discovered from repository layout.`,
  }));
  const nodes = [...nodeMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const edgeMap = new Map<string, ArchEdge>();
  for (const rel of relations) {
    const fromId = fileToNodeId.get(rel.fromFile);
    const toId = fileToNodeId.get(rel.toTarget);
    if (!fromId || !toId || fromId === toId) continue;
    const edgeId = `${fromId}->${toId}:${rel.relation}`;
    if (edgeMap.has(edgeId)) continue;
    edgeMap.set(edgeId, {
      id: edgeId,
      from: fromId,
      to: toId,
      relation: rel.relation,
      label: rel.relation.replaceAll('_', ' '),
      reason: `Detected in ${rel.fromFile}:${rel.line} (${rel.label}).`,
      evidenceLevel: rel.evidenceLevel,
      evidence: [{ source: 'ast-scanner', file: rel.fromFile, line: rel.line }],
    });
  }

  return {
    schemaVersion: 1,
    project: projectName,
    updatedAt: now,
    domains:
      domains.length > 0
        ? domains
        : [{ id: 'core', label: 'Core', description: 'Default core domain.' }],
    nodes,
    edges: [...edgeMap.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 600),
  };
}

export class LocalProjectScanner implements ProjectScannerPort {
  constructor(
    private readonly root: string,
    private readonly projectName: string,
    private readonly now: () => string
  ) {}

  async scan(): Promise<ArchScanResult> {
    const allPaths = (await gitPaths(this.root)).filter(isSafePath);
    const fileSet = new Set(allPaths);
    const manifests = allPaths.filter((p) =>
      MANIFEST_NAMES.some((m) => p === m || p.endsWith('/' + m))
    );
    const sourcePaths = allPaths.filter((p) => SOURCE_EXT.test(p)).slice(0, MAX_SCAN_FILES);
    const skippedCount = Math.max(
      0,
      allPaths.filter((p) => SOURCE_EXT.test(p)).length - sourcePaths.length
    );

    const modules: DiscoveredModule[] = [];
    const relations: DiscoveredRelation[] = [];
    const stacks = new Set<string>();

    for (const relPath of sourcePaths) {
      if (!(await safeFile(this.root, relPath))) continue;
      let bytes: Buffer;
      try {
        bytes = await readSafeFile(this.root, relPath, MAX_FILE_BYTES);
      } catch {
        continue;
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const stack = detectStack(relPath);
      stacks.add(stack);
      const layer = classifyLayer(relPath);
      let symbols: string[] = [];
      if (TS_JS_EXT.test(relPath)) {
        const analysis = analyzeTsJs(relPath, bytes.toString('utf8'), fileSet);
        symbols = analysis.symbols;
        relations.push(...analysis.relations);
      }
      modules.push({
        path: relPath,
        layer,
        domain: inferDomain(relPath),
        kind: classifyKind(relPath, layer),
        stack,
        symbols,
        sha256,
      });
    }

    const now = this.now();
    return {
      schemaVersion: 1,
      scannedAt: now,
      authority: 'none',
      scannerIsProposal: true,
      stacks: [...stacks].sort(),
      manifests: manifests.sort(),
      fileCount: modules.length,
      skippedCount,
      modules,
      relations,
      suggestedGraph: buildSuggestedGraph(this.projectName, now, modules, relations),
    };
  }

  async fileDigests(paths: readonly string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    for (const relPath of paths) {
      if (!isSafePath(relPath)) {
        out.set(relPath, null);
        continue;
      }
      try {
        if (!(await safeFile(this.root, relPath))) {
          out.set(relPath, null);
          continue;
        }
        const bytes = await readSafeFile(this.root, relPath, 2 * 1024 * 1024);
        out.set(relPath, createHash('sha256').update(bytes).digest('hex'));
      } catch {
        out.set(relPath, null);
      }
    }
    return out;
  }

  async fileSymbols(paths: readonly string[]): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    const allPaths = new Set((await gitPaths(this.root)).filter(isSafePath));
    for (const relPath of paths) {
      if (!isSafePath(relPath) || !TS_JS_EXT.test(relPath)) continue;
      try {
        if (!(await safeFile(this.root, relPath))) continue;
        const bytes = await readSafeFile(this.root, relPath, MAX_FILE_BYTES);
        const analysis = analyzeTsJs(relPath, bytes.toString('utf8'), allPaths);
        out.set(relPath, new Set(analysis.symbols));
      } catch {
        continue;
      }
    }
    return out;
  }
}
