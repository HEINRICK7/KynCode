// Pluggable comment-stripping, string-aware, multi-line structural import parsers
// for Java, Kotlin, Python, Go and Rust (zero native deps; optional plugin registry).
import type { SourceImport } from './model.js';

export interface LanguageImportParser {
  readonly id: string;
  readonly extensions: readonly string[];
  parse(file: string, content: string, allFiles: ReadonlySet<string>): SourceImport[];
}

function stripCommentsAndStrings(
  code: string,
  style: 'c' | 'python',
  allowNestedBlock = false
): string {
  let out = '';
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];
    if (style === 'c') {
      // Preserve string/char literals without interpreting // or /* inside them as comments.
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        out += ch;
        i++;
        while (i < len) {
          const cur = code[i];
          if (quote !== '`' && cur === '\\' && i + 1 < len) {
            out += cur + code[i + 1];
            i += 2;
            continue;
          }
          out += cur;
          i++;
          if (cur === quote) break;
        }
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < len && code[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          if (allowNestedBlock && code[i] === '/' && code[i + 1] === '*') {
            depth++;
            i += 2;
            continue;
          }
          if (code[i] === '*' && code[i + 1] === '/') {
            depth--;
            i += 2;
            continue;
          }
          if (code[i] === '\n') out += '\n';
          i++;
        }
        continue;
      }
    } else {
      if (ch === '#') {
        while (i < len && code[i] !== '\n') i++;
        continue;
      }
      if (
        (ch === '"' && next === '"' && code[i + 2] === '"') ||
        (ch === "'" && next === "'" && code[i + 2] === "'")
      ) {
        const quote = ch;
        i += 3;
        while (i < len && !(code[i] === quote && code[i + 1] === quote && code[i + 2] === quote)) {
          if (code[i] === '\n') out += '\n';
          i++;
        }
        i += 3;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        out += ch;
        i++;
        while (i < len) {
          const cur = code[i];
          if (cur === '\\' && i + 1 < len) {
            out += cur + code[i + 1];
            i += 2;
            continue;
          }
          out += cur;
          i++;
          if (cur === quote) break;
        }
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

function resolveSuffix(allFiles: ReadonlySet<string>, suffix: string): string | null {
  const clean = suffix.replace(/\\/g, '/').replace(/^\/+/, '');
  for (const file of allFiles) {
    if (file === clean || file.endsWith('/' + clean)) return file;
  }
  return null;
}

function parseJvm(file: string, content: string, allFiles: ReadonlySet<string>): SourceImport[] {
  const ext = file.split('.').pop()?.toLowerCase() ?? 'java';
  const language = ext === 'kt' ? 'Kotlin' : 'Java';
  const cleaned = stripCommentsAndStrings(content, 'c');
  const imports: SourceImport[] = [];
  const re = /^\s*import\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*(?:\.\*)?)\s*;?/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const target = m[1];
    const relPath = target.replace(/\.?\*$/, '').replace(/\./g, '/');
    const resolved =
      resolveSuffix(allFiles, `${relPath}.java`) ?? resolveSuffix(allFiles, `${relPath}.kt`);
    imports.push({
      fromFile: file,
      toTarget: target,
      resolvedFile: resolved,
      isExternal: resolved === null,
      line: lineNumberAt(cleaned, m.index),
      language,
    });
  }
  return imports;
}

function parsePython(file: string, content: string, allFiles: ReadonlySet<string>): SourceImport[] {
  const cleaned = stripCommentsAndStrings(content, 'python');
  const imports: SourceImport[] = [];
  const fromRe = /^\s*from\s+(\.{0,3}[A-Za-z0-9_.]*)\s+import\s+(?:\(([\s\S]*?)\)|([^\n]+))/gm;
  let m: RegExpExecArray | null;
  const fromDir = file.split('/').slice(0, -1).join('/');

  const resolvePy = (mod: string): string | null => {
    const dots = /^\.+/.exec(mod)?.[0].length ?? 0;
    const rest = mod.slice(dots).replace(/\./g, '/');
    if (dots > 0) {
      const baseParts = fromDir ? fromDir.split('/') : [];
      for (let i = 1; i < dots; i++) baseParts.pop();
      const joined = [...baseParts, rest].filter(Boolean).join('/');
      return (
        (allFiles.has(`${joined}.py`) ? `${joined}.py` : null) ??
        (allFiles.has(`${joined}/__init__.py`) ? `${joined}/__init__.py` : null)
      );
    }
    return resolveSuffix(allFiles, `${rest}.py`) ?? resolveSuffix(allFiles, `${rest}/__init__.py`);
  };

  while ((m = fromRe.exec(cleaned)) !== null) {
    const target = m[1];
    const resolved = resolvePy(target);
    imports.push({
      fromFile: file,
      toTarget: target,
      resolvedFile: resolved,
      isExternal: resolved === null && !target.startsWith('.'),
      line: lineNumberAt(cleaned, m.index),
      language: 'Python',
    });
  }

  const impRe =
    /^\s*import\s+([A-Za-z_][A-Za-z0-9_.]*(?:\s+as\s+\w+)?(?:\s*,\s*[A-Za-z_][A-Za-z0-9_.]*(?:\s+as\s+\w+)?)*)/gm;
  while ((m = impRe.exec(cleaned)) !== null) {
    const line = lineNumberAt(cleaned, m.index);
    for (const part of m[1].split(',')) {
      const mod = part
        .trim()
        .split(/\s+as\s+/)[0]
        .trim();
      if (!mod) continue;
      const resolved = resolvePy(mod);
      imports.push({
        fromFile: file,
        toTarget: mod,
        resolvedFile: resolved,
        isExternal: resolved === null,
        line,
        language: 'Python',
      });
    }
  }
  return imports;
}

function parseGo(file: string, content: string, allFiles: ReadonlySet<string>): SourceImport[] {
  const cleaned = stripCommentsAndStrings(content, 'c');
  const imports: SourceImport[] = [];
  const blockRe = /^\s*import\s*\(([\s\S]*?)\)/gm;
  let m: RegExpExecArray | null;
  const resolveGo = (pkg: string): string | null => {
    const segments = pkg.split('/');
    for (let i = 1; i < segments.length; i++) {
      const tail = segments.slice(i).join('/');
      for (const candidate of allFiles) {
        if (candidate.endsWith('.go') && candidate.startsWith(tail + '/')) return candidate;
      }
    }
    return null;
  };
  while ((m = blockRe.exec(cleaned)) !== null) {
    const blockStart = m.index;
    const strRe = /"([^"]+)"/g;
    let s: RegExpExecArray | null;
    while ((s = strRe.exec(m[1])) !== null) {
      const pkg = s[1];
      const resolved = resolveGo(pkg);
      imports.push({
        fromFile: file,
        toTarget: pkg,
        resolvedFile: resolved,
        isExternal: resolved === null,
        line: lineNumberAt(cleaned, blockStart + s.index),
        language: 'Go',
      });
    }
  }
  const singleRe = /^\s*import\s+(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/gm;
  while ((m = singleRe.exec(cleaned)) !== null) {
    const pkg = m[1];
    const resolved = resolveGo(pkg);
    imports.push({
      fromFile: file,
      toTarget: pkg,
      resolvedFile: resolved,
      isExternal: resolved === null,
      line: lineNumberAt(cleaned, m.index),
      language: 'Go',
    });
  }
  return imports;
}

function expandRustUse(expr: string): string[] {
  const clean = expr.replace(/\s+/g, ' ').trim();
  const braceStart = clean.indexOf('{');
  if (braceStart < 0) {
    const noAlias = clean.split(/\s+as\s+/)[0].trim();
    return noAlias ? [noAlias] : [];
  }
  const prefix = clean.slice(0, braceStart).trim();
  const braceEnd = clean.lastIndexOf('}');
  if (braceEnd <= braceStart) return [];
  const inner = clean.slice(braceStart + 1, braceEnd);
  const items: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of inner) {
    if (ch === '{') depth++;
    if (ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      if (current.trim()) items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(current.trim());
  const out: string[] = [];
  for (const item of items) {
    for (const expanded of expandRustUse(item)) {
      out.push(`${prefix}${expanded}`);
    }
  }
  return out;
}

function parseRust(file: string, content: string, allFiles: ReadonlySet<string>): SourceImport[] {
  const cleaned = stripCommentsAndStrings(content, 'c', true);
  const imports: SourceImport[] = [];
  const useRe = /^\s*(?:pub\s+)?use\s+([\s\S]*?);/gm;
  let m: RegExpExecArray | null;
  const fromDir = file.split('/').slice(0, -1).join('/');
  while ((m = useRe.exec(cleaned)) !== null) {
    const line = lineNumberAt(cleaned, m.index);
    for (const target of expandRustUse(m[1])) {
      let resolved: string | null = null;
      const isInternal =
        target.startsWith('crate::') || target.startsWith('self::') || target.startsWith('super::');
      if (target.startsWith('crate::')) {
        const parts = target.slice('crate::'.length).split('::');
        for (let k = parts.length; k >= 1; k--) {
          const modPath = parts.slice(0, k).join('/');
          resolved =
            resolveSuffix(allFiles, `src/${modPath}.rs`) ??
            resolveSuffix(allFiles, `src/${modPath}/mod.rs`);
          if (resolved) break;
        }
      } else if (target.startsWith('self::')) {
        const parts = target.slice('self::'.length).split('::');
        const modPath = [fromDir, ...parts].filter(Boolean).join('/');
        resolved =
          (allFiles.has(`${modPath}.rs`) ? `${modPath}.rs` : null) ??
          (allFiles.has(`${modPath}/mod.rs`) ? `${modPath}/mod.rs` : null);
      } else if (target.startsWith('super::')) {
        const parentParts = fromDir ? fromDir.split('/') : [];
        let rest = target;
        while (rest.startsWith('super::')) {
          parentParts.pop();
          rest = rest.slice('super::'.length);
        }
        const parts = rest.split('::');
        for (let k = parts.length; k >= 1; k--) {
          const modPath = [...parentParts, ...parts.slice(0, k)].filter(Boolean).join('/');
          resolved =
            (allFiles.has(`${modPath}.rs`) ? `${modPath}.rs` : null) ??
            (allFiles.has(`${modPath}/mod.rs`) ? `${modPath}/mod.rs` : null);
          if (resolved) break;
        }
      }
      imports.push({
        fromFile: file,
        toTarget: target,
        resolvedFile: resolved,
        isExternal: !isInternal && resolved === null,
        line,
        language: 'Rust',
      });
    }
  }
  return imports;
}

const DEFAULT_PARSERS: LanguageImportParser[] = [
  { id: 'jvm-structural', extensions: ['java', 'kt'], parse: parseJvm },
  { id: 'python-structural', extensions: ['py'], parse: parsePython },
  { id: 'go-structural', extensions: ['go'], parse: parseGo },
  { id: 'rust-structural', extensions: ['rs'], parse: parseRust },
];

const customParsers: LanguageImportParser[] = [];

/** Optional extension point for tree-sitter or custom language parsers without forcing native deps. */
export function registerLanguageImportParser(parser: LanguageImportParser): void {
  const idx = customParsers.findIndex((p) => p.id === parser.id);
  if (idx >= 0) customParsers[idx] = parser;
  else customParsers.unshift(parser);
}

export function parseNonTsImports(
  file: string,
  content: string,
  allFiles: ReadonlySet<string>
): SourceImport[] {
  const ext = file.split('.').pop()?.toLowerCase() ?? '';
  const parser =
    customParsers.find((p) => p.extensions.includes(ext)) ??
    DEFAULT_PARSERS.find((p) => p.extensions.includes(ext));
  return parser ? parser.parse(file, content, allFiles) : [];
}
