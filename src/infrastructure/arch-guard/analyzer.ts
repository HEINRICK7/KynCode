import { dirname, posix } from 'node:path';
import ts from 'typescript';
import type { DependencyGraphPort } from '../../application/arch-guard/service.js';
import { ArchGuardService } from '../../application/arch-guard/service.js';
import type { SourceImport } from '../../domain/arch-guard/model.js';
import { loadUnifiedConfig } from '../autonomous/config-loader.js';
import { gitPaths, readSafeFile } from '../workspace/git-files.js';

const SOURCE_EXT = /\.(?:[cm]?ts|tsx|[cm]?js|jsx|java|kt|py|go|rs)$/i;
const TS_JS_EXT = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/i;
const SKIP_SEGMENTS =
  /^(?:node_modules|dist|build|coverage|vendor|\.git|\.env(?:\.|$)|credentials?(?:[._-]|$)|secrets?(?:[._-]|$)|id_(?:rsa|ed25519|ecdsa))$/i;
const MAX_FILES = 1500;
const MAX_FILE_BYTES = 512 * 1024;

function isSafeSourceFile(path: string): boolean {
  return !path.split('/').some((p) => SKIP_SEGMENTS.test(p) || p.startsWith('.'));
}

function resolveRelative(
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
  ];
  return candidates.find((c) => allFiles.has(c)) ?? null;
}

function extractTsJsImports(
  file: string,
  content: string,
  allFiles: ReadonlySet<string>
): SourceImport[] {
  const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const imports: SourceImport[] = [];
  const language = /\.tsx?$/i.test(file) || /\.m?ts$/i.test(file) ? 'TypeScript' : 'JavaScript';

  const record = (node: ts.Node, specNode: ts.Node | undefined) => {
    const spec = specNode && ts.isStringLiteralLike(specNode) ? specNode.text : null;
    if (!spec) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const isRel = spec.startsWith('./') || spec.startsWith('../');
    imports.push({
      fromFile: file,
      toTarget: spec,
      resolvedFile: isRel ? resolveRelative(file, spec, allFiles) : null,
      isExternal: !isRel,
      line,
      language,
    });
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) record(node, node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier)
      record(node, node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node, node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      record(node, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return imports;
}

function extractLexicalImports(file: string, content: string): SourceImport[] {
  const imports: SourceImport[] = [];
  const lines = content.split(/\r?\n/);
  const ext = file.split('.').pop()?.toLowerCase() ?? '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ext === 'java' || ext === 'kt') {
      const m = /^\s*import\s+(?:static\s+)?([A-Za-z0-9_.*]+)\s*;?/.exec(line);
      if (m) {
        imports.push({
          fromFile: file,
          toTarget: m[1],
          resolvedFile: null,
          isExternal: true,
          line: i + 1,
          language: ext === 'java' ? 'Java' : 'Kotlin',
        });
      }
    } else if (ext === 'py') {
      const m = /^\s*(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))/.exec(line);
      const target = m?.[1] ?? m?.[2];
      if (target) {
        imports.push({
          fromFile: file,
          toTarget: target,
          resolvedFile: null,
          isExternal: !target.startsWith('.'),
          line: i + 1,
          language: 'Python',
        });
      }
    } else if (ext === 'go') {
      const m = /^\s*(?:import\s+)?"([^"]+)"/.exec(line);
      if (m) {
        imports.push({
          fromFile: file,
          toTarget: m[1],
          resolvedFile: null,
          isExternal: true,
          line: i + 1,
          language: 'Go',
        });
      }
    } else if (ext === 'rs') {
      const m = /^\s*use\s+([A-Za-z0-9_::{}*,\s]+);/.exec(line);
      if (m) {
        imports.push({
          fromFile: file,
          toTarget: m[1].trim(),
          resolvedFile: null,
          isExternal: !m[1].trim().startsWith('crate::') && !m[1].trim().startsWith('self::'),
          line: i + 1,
          language: 'Rust',
        });
      }
    }
  }
  return imports;
}

export class LocalDependencyGraph implements DependencyGraphPort {
  constructor(private readonly projectRoot: string) {}

  async collect(sourceRoot: string): Promise<{ files: string[]; imports: SourceImport[] }> {
    const normalizedRoot = sourceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const allTracked = await gitPaths(this.projectRoot);
    const matching = allTracked
      .filter(
        (p) =>
          (p.startsWith(`${normalizedRoot}/`) || normalizedRoot === '.') &&
          SOURCE_EXT.test(p) &&
          isSafeSourceFile(p)
      )
      .slice(0, MAX_FILES);
    const allSet = new Set(allTracked);
    const imports: SourceImport[] = [];
    for (const file of matching) {
      let raw: Buffer;
      try {
        raw = await readSafeFile(this.projectRoot, file, MAX_FILE_BYTES);
      } catch {
        continue;
      }
      const content = raw.toString('utf8');
      if (TS_JS_EXT.test(file)) {
        imports.push(...extractTsJsImports(file, content, allSet));
      } else {
        imports.push(...extractLexicalImports(file, content));
      }
    }
    return { files: matching, imports };
  }
}

export async function connectArchGuard(projectRoot: string) {
  const { config } = await loadUnifiedConfig(projectRoot);
  return {
    config,
    service: new ArchGuardService(new LocalDependencyGraph(projectRoot)),
  };
}
