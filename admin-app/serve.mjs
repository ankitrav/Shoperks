// Tiny static server with SPA fallback for /app/*. Usage: node serve.mjs [root] (default ../portal-site)
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, process.argv[2] || '../portal-site');
const PORT = Number(process.env.PORT || 4173);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p === '/' ) { res.writeHead(302, { Location: '/app/' + url.search }); return res.end(); }
  if (p.startsWith('/api/')) { res.writeHead(501, { 'Content-Type': 'application/json' }); return res.end('{"error":"no_backend_in_local_server"}'); }
  let file = normalize(join(root, p));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file) && p.startsWith('/app')) file = join(root, 'app/index.html'); // SPA fallback
  if (!existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
  const immutable = p.startsWith('/app/assets/');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
  res.end(readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log(`Serving ${root} at http://127.0.0.1:${PORT}/app/`));
