// A tiny local site with two deliberately weak sample pages, used only to demonstrate RankPilot's before/after flow.
// Run: node demo/weak-pages/serve.mjs   (serves on http://127.0.0.1:4010)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DEMO_PORT || 4010);
const index = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>RankPilot demo pages with known defects</title><meta name="description" content="Two deliberately weak sample pages for demonstrating RankPilot."></head><body><h1>Demo pages</h1><ul><li><a href="/sector-99-flats">Sector 99 flats</a></li><li><a href="/sample-towers-sector-12">Sample Towers Sector 12</a></li></ul></body></html>';

http.createServer((req, res) => {
  const p = new URL(req.url || '/', 'http://x').pathname.replace(/^\//, '');
  const file = path.join(dir, `${p}.html`);
  if (p === '' ) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(index); }
  if (p === 'robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('User-agent: *\nAllow: /\n'); }
  if (/^[\w-]+$/.test(p) && fs.existsSync(file)) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(file)); }
  res.writeHead(404, { 'content-type': 'text/html' }); res.end('<html><head><title>Not found</title></head><body>Not found</body></html>');
}).listen(PORT, '127.0.0.1', () => console.log(`demo site on http://127.0.0.1:${PORT}`));
