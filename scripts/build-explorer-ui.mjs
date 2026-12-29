import { mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = join(root, 'ui', 'explorer', 'main.tsx');
const outDir = join(root, 'dist', 'explorer-ui');

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  platform: 'browser',
  jsx: 'automatic',
  tsconfig: join(root, 'tsconfig.ui.json'),
  outdir: outDir,
  entryNames: 'bundle',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  banner: {
    js: '/* KynCode Project Explorer UI bundle — Third-party licenses: React, ReactDOM, @xyflow/react (MIT). elkjs runs unmodified in Node.js only (EPL-2.0 OR GPL-3.0-or-later). */',
    css: '/* KynCode Project Explorer UI styles — @xyflow/react (MIT) */',
  },
  legalComments: 'none',
});

const jsBytes = statSync(join(outDir, 'bundle.js')).size;
const cssBytes = statSync(join(outDir, 'bundle.css')).size;
console.log(
  `Built explorer UI bundle: bundle.js=${Math.round(jsBytes / 1024)}KB, bundle.css=${Math.round(cssBytes / 1024)}KB (total=${Math.round((jsBytes + cssBytes) / 1024)}KB)`
);
