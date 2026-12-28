import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { posix } from 'node:path';
import ts from 'typescript';
import type { Gate, GateResult, GateStatus } from '../../domain/quality/model.js';
import { gitPaths, readSafeFile } from '../workspace/git-files.js';

const maxOutput = 2 * 1024 * 1024;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function elapsed(start: number) {
  return Math.round(performance.now() - start);
}
const errorResult = (id: string, start: number, diagnostic: string): GateResult => ({
  gateId: id,
  status: 'error',
  exitCode: null,
  durationMs: elapsed(start),
  stdoutDigest: hash(''),
  stderrDigest: hash(''),
  outputBytes: 0,
  diagnostics: [diagnostic],
});

function commandGate(root: string, gate: Extract<Gate, { kind: 'command' }>): Promise<GateResult> {
  const start = performance.now();
  const stdout = createHash('sha256'),
    stderr = createHash('sha256');
  let bytes = 0;
  const env: NodeJS.ProcessEnv = { CI: '1' };
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TERM',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SystemRoot',
    'WINDIR',
    'PATHEXT',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(gate.program, gate.args, {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch {
      resolve(errorResult(gate.id, start, 'Could not start configured gate.'));
      return;
    }
    let stopped: GateStatus | undefined;
    let finished = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => stop('timed_out'), gate.timeoutMs);
    function finish(code: number | null) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (fallback) clearTimeout(fallback);
      const status = stopped ?? (code === 0 ? 'passed' : code === null ? 'error' : 'failed');
      resolve({
        gateId: gate.id,
        status,
        exitCode: code,
        durationMs: elapsed(start),
        stdoutDigest: stdout.digest('hex'),
        stderrDigest: stderr.digest('hex'),
        outputBytes: bytes,
        diagnostics: [],
      });
    }
    function stop(reason: GateStatus) {
      if (finished || stopped) return;
      stopped = reason;
      try {
        if (child.pid !== undefined && process.platform !== 'win32')
          process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* process already exited or cannot be killed */
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      fallback = setTimeout(() => finish(null), 500);
    }
    function consume(chunk: Buffer, stream: ReturnType<typeof createHash>) {
      if (finished || stopped) return;
      bytes += chunk.length;
      stream.update(chunk);
      if (bytes > maxOutput) stop('output_limit');
    }
    child.stdout?.on('data', (chunk: Buffer) => consume(chunk, stdout));
    child.stderr?.on('data', (chunk: Buffer) => consume(chunk, stderr));
    child.on('error', () => {
      if (!stopped) stopped = 'error';
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

function importViolations(path: string, body: string, root: string): string[] {
  const source = ts.createSourceFile(path, body, ts.ScriptTarget.Latest, true);
  const layer = path.startsWith(root + '/domain/') ? 'domain' : 'application';
  const allowed =
    layer === 'domain' ? [root + '/domain/'] : [root + '/domain/', root + '/application/'];
  const violations: string[] = [];
  function inspect(node: ts.Node, specifier: ts.Node | undefined) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const target = specifier && ts.isStringLiteralLike(specifier) ? specifier.text : undefined;
    if (target === undefined || !(target.startsWith('./') || target.startsWith('../'))) {
      violations.push(
        path + ':' + line + ' — ' + layer + ' import is external, aliased or dynamic.'
      );
      return;
    }
    const resolved = posix.normalize(posix.join(posix.dirname(path), target));
    if (!allowed.some((prefix) => resolved.startsWith(prefix) || resolved === prefix.slice(0, -1)))
      violations.push(
        path + ':' + line + ' — ' + layer + ' import crosses an inward dependency boundary.'
      );
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) inspect(node, node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier)
      inspect(node, node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      inspect(node, node.moduleReference.expression);
    else if (ts.isImportTypeNode(node))
      inspect(node, ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
        (ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'require' &&
          node.expression.name.text === 'resolve'))
    )
      inspect(node, node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return violations;
}
async function architectureGate(
  root: string,
  gate: Extract<Gate, { kind: 'architecture' }>
): Promise<GateResult> {
  const start = performance.now();
  try {
    const candidates = (await gitPaths(root)).filter(
      (path) =>
        (path.startsWith(gate.sourceRoot + '/domain/') ||
          path.startsWith(gate.sourceRoot + '/application/')) &&
        /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/.test(path)
    );
    const violations: string[] = [];
    let total = 0;
    for (const path of candidates) {
      const bytes = await readSafeFile(root, path, 2 * 1024 * 1024);
      total += bytes.length;
      if (total > 64 * 1024 * 1024) throw new Error('Architecture analysis size limit.');
      violations.push(...importViolations(path, bytes.toString('utf8'), gate.sourceRoot));
    }
    if (!candidates.length)
      violations.push(
        'No supported domain/application source files found; architecture gate is not vacuously satisfied.'
      );
    const diagnostics = violations.slice(0, 25).map((v) => v.slice(0, 480));
    const summary = JSON.stringify({ files: candidates.length, violations });
    return {
      gateId: gate.id,
      status: violations.length ? 'failed' : 'passed',
      exitCode: violations.length ? 1 : 0,
      durationMs: elapsed(start),
      stdoutDigest: hash(summary),
      stderrDigest: hash(''),
      outputBytes: Buffer.byteLength(summary),
      diagnostics,
    };
  } catch {
    return errorResult(
      gate.id,
      start,
      'Architecture scan could not read the supported source files safely.'
    );
  }
}

export function runGate(root: string, gate: Gate): Promise<GateResult> {
  return gate.kind === 'command' ? commandGate(root, gate) : architectureGate(root, gate);
}
