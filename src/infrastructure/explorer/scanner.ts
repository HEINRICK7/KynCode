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
  allFiles: ReadonlySet<string>,
  symbolLimit = 80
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

  const sortedSymbols = [...symbols].sort();
  return {
    symbols: Number.isFinite(symbolLimit) ? sortedSymbols.slice(0, symbolLimit) : sortedSymbols,
    relations,
  };
}

const AST_SUPPORTED_STACKS = ['JavaScript', 'TypeScript'];

function safeEdgeId(fromId: string, toId: string, relation: string): string {
  const clean = `${fromId}--${toId}:${relation}`
    .replace(/[^A-Za-z0-9._:/-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, 'e-');
  if (clean.length <= 128) return clean;
  const hash = createHash('sha256')
    .update(`${fromId}\0${toId}\0${relation}`)
    .digest('hex')
    .slice(0, 12);
  return `${clean.slice(0, 115)}-${hash}`;
}

function buildSuggestedGraph(
  projectName: string,
  now: string,
  modules: readonly DiscoveredModule[],
  relations: readonly DiscoveredRelation[]
): {
  graph: ArchGraph;
  truncatedSuggestedNodes: number;
  truncatedSuggestedEdges: number;
  truncatedNodeFiles: number;
} {
  const domainSet = new Set<string>();
  const nodeMap = new Map<string, ArchNode>();
  const fileToNodeId = new Map<string, string>();
  let truncatedNodeFiles = 0;

  for (const mod of modules) {
    if (mod.layer === 'test' || mod.layer === 'config') continue;
    const nodeId = `${mod.layer}:${mod.domain}`
      .replace(/[^A-Za-z0-9._:/-]+/g, '-')
      .replace(/^[^A-Za-z0-9]+/, 'n-')
      .slice(0, 128);
    domainSet.add(mod.domain);
    fileToNodeId.set(mod.path, nodeId);
    const existing = nodeMap.get(nodeId);
    if (existing) {
      if (existing.files.length < 80) existing.files.push(mod.path);
      else truncatedNodeFiles += 1;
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

  const allSortedNodes = [...nodeMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const keptNodes = allSortedNodes.slice(0, 400);
  const truncatedSuggestedNodes = Math.max(0, allSortedNodes.length - keptNodes.length);
  const keptNodeIds = new Set(keptNodes.map((n) => n.id));
  const keptDomainIds = new Set(keptNodes.map((n) => n.domain));
  const domains: ArchDomain[] = [...domainSet]
    .filter((id) => keptDomainIds.has(id))
    .sort()
    .slice(0, 64)
    .map((id) => ({
      id,
      label: id.charAt(0).toUpperCase() + id.slice(1),
      description: `Domain "${id}" discovered from repository layout.`,
    }));
  const finalDomainIds = new Set(domains.map((d) => d.id));
  const finalNodes = keptNodes.filter((n) => finalDomainIds.has(n.domain));
  const finalNodeIds = new Set(finalNodes.map((n) => n.id));

  const edgeMap = new Map<string, ArchEdge>();
  for (const rel of relations) {
    const fromId = fileToNodeId.get(rel.fromFile);
    const toId = fileToNodeId.get(rel.toTarget);
    if (
      !fromId ||
      !toId ||
      fromId === toId ||
      !keptNodeIds.has(fromId) ||
      !keptNodeIds.has(toId) ||
      !finalNodeIds.has(fromId) ||
      !finalNodeIds.has(toId)
    )
      continue;
    const edgeId = safeEdgeId(fromId, toId, rel.relation);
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

  const allSortedEdges = [...edgeMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const keptEdges = allSortedEdges.slice(0, 600);
  const truncatedSuggestedEdges = Math.max(0, allSortedEdges.length - keptEdges.length);

  return {
    graph: {
      schemaVersion: 1,
      project: projectName,
      updatedAt: now,
      domains:
        domains.length > 0
          ? domains
          : [{ id: 'core', label: 'Core', description: 'Default core domain.' }],
      nodes: finalNodes,
      edges: keptEdges,
    },
    truncatedSuggestedNodes,
    truncatedSuggestedEdges,
    truncatedNodeFiles,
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
    const allSourcePaths = allPaths.filter((p) => SOURCE_EXT.test(p));
    const sourcePaths = allSourcePaths.slice(0, MAX_SCAN_FILES);
    const truncatedFiles = Math.max(0, allSourcePaths.length - sourcePaths.length);

    const modules: DiscoveredModule[] = [];
    const relations: DiscoveredRelation[] = [];
    const stacks = new Set<string>();
    const warnings: string[] = [];
    let skippedSymlinks = 0;
    let skippedUnreadable = 0;
    let nonAstFilesCount = 0;

    for (const relPath of sourcePaths) {
      let bytes: Buffer;
      try {
        if (!(await safeFile(this.root, relPath))) {
          skippedUnreadable += 1;
          continue;
        }
        bytes = await readSafeFile(this.root, relPath, MAX_FILE_BYTES);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (/symlink/i.test(msg)) {
          skippedSymlinks += 1;
          if (warnings.length < 25) warnings.push(`Ignored symlink file: ${relPath}`);
        } else {
          skippedUnreadable += 1;
          if (warnings.length < 25) warnings.push(`Skipped unreadable file: ${relPath}`);
        }
        continue;
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const stack = detectStack(relPath);
      stacks.add(stack);
      const layer = classifyLayer(relPath);
      let symbols: string[] = [];
      if (TS_JS_EXT.test(relPath)) {
        const analysis = analyzeTsJs(relPath, bytes.toString('utf8'), fileSet, 80);
        symbols = analysis.symbols;
        relations.push(...analysis.relations);
      } else {
        nonAstFilesCount += 1;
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
    const suggested = buildSuggestedGraph(this.projectName, now, modules, relations);
    if (truncatedFiles > 0) {
      warnings.push(
        `File limit reached: ${truncatedFiles} source file(s) omitted (max ${MAX_SCAN_FILES}).`
      );
    }
    if (suggested.truncatedSuggestedNodes > 0) {
      warnings.push(
        `Suggested graph node limit reached: ${suggested.truncatedSuggestedNodes} omitted.`
      );
    }
    if (suggested.truncatedSuggestedEdges > 0) {
      warnings.push(
        `Suggested graph edge limit reached: ${suggested.truncatedSuggestedEdges} omitted.`
      );
    }
    if (suggested.truncatedNodeFiles > 0) {
      warnings.push(
        `Per-node file limit reached: ${suggested.truncatedNodeFiles} file ref(s) omitted.`
      );
    }
    const skippedCount = truncatedFiles + skippedSymlinks + skippedUnreadable;

    return {
      schemaVersion: 1,
      scannedAt: now,
      authority: 'none',
      scannerIsProposal: true,
      stacks: [...stacks].sort(),
      manifests: manifests.sort(),
      fileCount: modules.length,
      skippedCount,
      coverage: {
        totalSourceFiles: allSourcePaths.length,
        scannedFiles: modules.length,
        truncatedFiles,
        skippedSymlinks,
        skippedUnreadable,
        truncatedSuggestedNodes: suggested.truncatedSuggestedNodes,
        truncatedSuggestedEdges: suggested.truncatedSuggestedEdges,
        truncatedNodeFiles: suggested.truncatedNodeFiles,
        astSupportedStacks: AST_SUPPORTED_STACKS,
        nonAstFilesCount,
        warnings,
      },
      modules,
      relations,
      suggestedGraph: suggested.graph,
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
        // Unlimited symbol extraction during verification so symbols past index 80 are never falsely flagged missing.
        const analysis = analyzeTsJs(relPath, bytes.toString('utf8'), allPaths, Infinity);
        out.set(relPath, new Set(analysis.symbols));
      } catch {
        continue;
      }
    }
    return out;
  }
}
