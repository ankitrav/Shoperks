// Build the admin SPA.
//   node build.mjs          production build -> ../portal-site/app/ (real API, App Bridge)
//   node build.mjs --mock   mock build       -> ./dist-mock/app/   (fixtures, no App Bridge)
// Environment (docs/v2/STAGING.md 4.2). With neither set the output is exactly the production build.
//   SHOPIFY_API_KEY  client id in <meta name="shopify-api-key"> (default: the production app)
//   OUT_DIR          output folder, absolute or relative to admin-app/ (default as above)
// scripts/build-staging.sh sets both for the staging Vercel project.
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const MOCK = process.argv.includes('--mock');
const out = process.env.OUT_DIR
  ? resolve(here, process.env.OUT_DIR)
  : MOCK ? join(here, 'dist-mock/app') : join(here, '../portal-site/app');
const API_KEY = process.env.SHOPIFY_API_KEY || 'f8fafa2631a520fdb037fa9649af2d95'; // Shopify client_id (public)
if (!/^[0-9a-f]{32}$/.test(API_KEY)) {
  console.error(`SHOPIFY_API_KEY must be a 32-character hex client id, got "${API_KEY}"`);
  process.exit(1);
}
const BUDGET_GZIP = 60 * 1024;

const stubMock = {
  name: 'stub-mock',
  setup(b) {
    if (MOCK) return;
    b.onResolve({ filter: /\/mock$/ }, () => ({ path: join(here, 'src/api/mock.stub.ts') }));
  },
};

const res = await esbuild.build({
  entryPoints: [join(here, 'src/main.tsx')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2020', 'safari15'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  define: { __MOCK__: String(MOCK), 'process.env.NODE_ENV': '"production"' },
  legalComments: 'none',
  write: false,
  metafile: true,
  plugins: [stubMock],
});
const js = res.outputFiles[0].contents;
const hash = createHash('sha256').update(js).digest('hex').slice(0, 10);
const css = (await esbuild.transform(readFileSync(join(here, 'src/styles.css'), 'utf8'), { loader: 'css', minify: true })).code;

const head = MOCK
  ? ''
  : `<meta name="shopify-api-key" content="${API_KEY}">\n<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>\n`;

// Static skeleton (same sizes as the Home skeleton) so something paints before JS runs (LCP, CLS).
const skeleton = `<main class="page" aria-busy="true"><h1 class="sr-only">Loading Shoperks</h1><div class="page-head"><span class="skel" style="width:120px;height:28px"></span></div><div class="health card"><span class="skel" style="width:60%;height:14px"></span></div><div class="toolbar"><span class="skel" style="width:140px;height:20px"></span></div><ul class="tiles-metrics">${'<li class="card metric"><span class="skel" style="width:50%;height:14px"></span><span class="skel mt" style="width:40%;height:28px"></span><span class="skel mt" style="width:70%;height:14px"></span><span class="skel mt" style="height:28px"></span></li>'.repeat(4)}</ul></main>`;

const html = `<!doctype html>
<html lang="en">
<head>
${head}<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Shoperks</title>
<link rel="modulepreload" href="/app/assets/app-${hash}.js">
<style>${css}</style>
</head>
<body>
<div id="app">${skeleton}</div>
<noscript><p style="padding:16px">Shoperks needs JavaScript to run inside your Shopify admin.</p></noscript>
<script type="module" src="/app/assets/app-${hash}.js"></script>
</body>
</html>
`;

rmSync(join(out, 'assets'), { recursive: true, force: true });
mkdirSync(join(out, 'assets'), { recursive: true });
writeFileSync(join(out, `assets/app-${hash}.js`), js);
writeFileSync(join(out, 'index.html'), html);

const gz = gzipSync(js, { level: 9 }).length;
const htmlGz = gzipSync(html, { level: 9 }).length;
console.log(`${MOCK ? 'MOCK' : 'PROD'} build -> ${out}`);
console.log(`  app-${hash}.js  ${(js.length / 1024).toFixed(1)} KB raw, ${(gz / 1024).toFixed(1)} KB gzip (budget 60 KB)`);
console.log(`  index.html (inline CSS)  ${(htmlGz / 1024).toFixed(1)} KB gzip`);
if (gz > BUDGET_GZIP) {
  console.error('JS bundle over the 60 KB gzip budget');
  process.exit(1);
}
