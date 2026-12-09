#!/usr/bin/env node
/**
 * Builds the universal mobile/desktop Userscript dist/inkline.user.js via esbuild.
 */
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });

const metadataBanner = `// ==UserScript==
// @name         Inkline — Bilingual Web Translator
// @namespace    https://inkline.open-translator.dev
// @version      1.0.0
// @description  Clean-room Apache-2.0 minimalist bilingual web translator for iOS (Stay / Userscripts) and Android (Tampermonkey / Violentmonkey / Via).
// @license      Apache-2.0
// @match        http://*/*
// @match        https://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      *
// @run-at       document-idle
// ==/UserScript==
`;

const rawCssPlugin = {
  name: 'raw-css',
  setup(build) {
    build.onResolve({ filter: /\.css\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
      namespace: 'raw-css',
    }));
    build.onLoad({ filter: /.*/, namespace: 'raw-css' }, (args) => ({
      contents: `export default ${JSON.stringify(fs.readFileSync(args.path, 'utf8'))};`,
      loader: 'js',
    }));
  },
};

const outFile = path.join(outDir, 'inkline.user.js');

await esbuild.build({
  entryPoints: [path.join(root, 'src/userscript/entry.ts')],
  bundle: true,
  format: 'iife',
  target: ['es2022', 'safari16', 'chrome115', 'firefox115'],
  outfile: outFile,
  minify: false,
  banner: { js: metadataBanner },
  plugins: [rawCssPlugin],
});

const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(`Built ${path.relative(root, outFile)} (${sizeKb} KB)`);
