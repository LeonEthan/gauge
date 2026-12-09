#!/usr/bin/env node
/**
 * Bundles the TypeScript Native Messaging Host into a single-file executable
 * at dist/native-host/inkline-host (+ Windows .cmd wrapper).
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'dist/native-host');
fs.mkdirSync(outDir, { recursive: true });

const outFile = path.join(outDir, 'inkline-host');

await esbuild.build({
  entryPoints: [path.join(root, 'src/native-host/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: outFile,
  banner: { js: '#!/usr/bin/env node\n' },
});

fs.chmodSync(outFile, 0o755);

// Windows launcher wrapper
const winCmd = path.join(outDir, 'inkline-host.cmd');
fs.writeFileSync(
  winCmd,
  '@echo off\r\nnode "%~dp0inkline-host" %*\r\n',
  'utf8'
);

const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(`Built ${path.relative(root, outFile)} (${sizeKb} KB, executable)`);
