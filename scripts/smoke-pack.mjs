import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'kyn-pack-e2e-'));
const packDir = join(work, 'tarball');
const extractDir = join(work, 'unpacked');
const fixture = join(work, 'sample-mono');
mkdirSync(packDir, { recursive: true });
mkdirSync(extractDir, { recursive: true });
mkdirSync(fixture, { recursive: true });

function run(cmd, args, opts = {}, expected = 0) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000, ...opts });
  assert.equal(
    res.status,
    expected,
    `Expected exit ${expected}, got ${res.status} for ${cmd} ${args.join(' ')}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
  );
  return res;
}

try {
  const packOut = run('npm', ['pack', '--ignore-scripts', '--pack-destination', packDir, '--json'], {
    cwd: repoRoot,
  }).stdout;
  const packMeta = JSON.parse(packOut);
  const tgzName = packMeta[0].filename;
  const tgzPath = join(packDir, tgzName);
  assert.equal(existsSync(tgzPath), true);

  run('tar', ['-xzf', tgzPath, '-C', extractDir]);
  const pkgRoot = join(extractDir, 'package');
  assert.equal(existsSync(join(pkgRoot, 'dist/index.js')), true);
  assert.equal(existsSync(join(pkgRoot, 'schemas/kyncode.config.schema.json')), true);
  assert.equal(existsSync(join(pkgRoot, 'skills/kyncode/SKILL.md')), true);

  const pkgJson = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
  assert.equal(existsSync(join(pkgRoot, 'node_modules')), false);
  // Link existing node_modules strictly for offline deterministic execution of the unpacked tarball.
  symlinkSync(join(repoRoot, 'node_modules'), join(pkgRoot, 'node_modules'), 'dir');
  const cli = join(pkgRoot, 'dist/index.js');
  const version = run(process.execPath, [cli, '--version']).stdout.trim();
  assert.equal(version, pkgJson.version);

  // Run autodetect + validate on an external temp monorepo using the unpacked CLI
  run('git', ['-C', fixture, 'init', '-b', 'main']);
  writeFileSync(
    join(fixture, 'package.json'),
    JSON.stringify(
      {
        name: 'ext-mono',
        workspaces: ['packages/*'],
        scripts: { typecheck: 'tsc', build: 'tsc', test: 'vitest run' },
        devDependencies: { typescript: '^6.0.0', vitest: '^4.0.0' },
      },
      null,
      2
    )
  );
  mkdirSync(join(fixture, 'packages/api'), { recursive: true });
  writeFileSync(
    join(fixture, 'packages/api/package.json'),
    JSON.stringify({ name: '@ext/api', scripts: { build: 'tsc' } }, null, 2)
  );
  const initOut = JSON.parse(
    run(process.execPath, [cli, 'config', 'init', '--detect', '--project', fixture]).stdout
  );
  assert.equal(initOut.written, true);
  assert.deepEqual(initOut.detectedStacks, ['node-typescript']);
  assert.equal(initOut.config.monorepo.workspaces.length, 1);
  assert.equal(
    JSON.parse(run(process.execPath, [cli, 'config', 'validate', '--project', fixture]).stdout)
      .valid,
    true
  );

  console.log(JSON.stringify({ ok: true, version, tarball: tgzName }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
