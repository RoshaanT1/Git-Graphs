// Local stand-in for Vercel: serves public/ and runs the functions in api/.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
for (const f of ['.env.local', '.env']) if (existsSync(join(here, f))) process.loadEnvFile(join(here, f));

const { headers } = JSON.parse(await readFile(join(here, 'vercel.json'), 'utf8'));
const common = Object.fromEntries(headers[0].headers.map((h) => [h.key, h.value]));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const api = {};
for (const name of ['profile', 'repo', 'social', 'forks', 'follow', 'hidden']) api[`/api/${name}`] = (await import(`./api/${name}.js`)).default;
const cache = new Map(); // plays the part of Vercel's CDN
const port = Number(process.env.PORT) || 3000;

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (Object.hasOwn(api, url.pathname)) {
      let hit = cache.get(req.method + url.href);
      if (!hit || hit.until < Date.now()) {
        const r = await api[url.pathname].fetch(new Request(url, { method: req.method }));
        hit = { status: r.status, headers: Object.fromEntries(r.headers), body: await r.text(), until: 0 };
        hit.until = Date.now() + 1000 * Number(/s-maxage=(\d+)/.exec(hit.headers['cache-control'])?.[1] ?? 0);
        cache.set(req.method + url.href, hit);
      }
      res.writeHead(hit.status, { ...common, ...hit.headers });
      return res.end(hit.body);
    }
    const path = url.pathname === '/' || url.pathname.startsWith('/u/') ? '/index.html' : decodeURIComponent(url.pathname);
    const file = await readFile(join(here, 'public', normalize(path)));
    res.writeHead(200, { ...common, 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(file);
  } catch {
    res.writeHead(404, common).end('Not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Git Graphs is at http://localhost:${port}`);
  if (!process.env.GITHUB_TOKEN) console.log('No GITHUB_TOKEN set, so lookups will fail. See README.md.');
});
