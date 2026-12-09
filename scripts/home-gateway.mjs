#!/usr/bin/env node
/**
 * RankPilot home gateway: lets RankPilot (on Vercel) use the free services running on your own computer, behind one
 * password and one tunnel address.
 *
 *   /ollama/...   ->  Ollama          (http://127.0.0.1:11434/...)
 *   /searxng/...  ->  your SearXNG    (http://127.0.0.1:8888/...)
 *
 * Every request must carry the password, as "Authorization: Bearer <password>" or as Basic auth with any user name.
 * Nothing else on your computer is reachable through it. No dependencies: plain Node 18 or newer.
 *
 *   GATEWAY_PASSWORD=<long random text> node scripts/home-gateway.mjs
 *   then, in another window:  ngrok http --url=<your-free-static-domain> 8787   (or: cloudflared tunnel --url http://localhost:8787)
 *
 * In RankPilot (Vercel settings):
 *   OLLAMA_BASE_URL = https://<tunnel-host>/ollama/v1     OLLAMA_API_KEY = <the password>
 *   SEARXNG_URL     = https://rankpilot:<the password>@<tunnel-host>/searxng
 */
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.GATEWAY_PORT ?? 8787);
const PASSWORD = process.env.GATEWAY_PASSWORD ?? '';
const ROUTES = {
  ollama: process.env.OLLAMA_LOCAL ?? 'http://127.0.0.1:11434',
  searxng: process.env.SEARXNG_LOCAL ?? 'http://127.0.0.1:8888',
};

if (PASSWORD.length < 20) {
  console.error('Set GATEWAY_PASSWORD to a long random text (20 characters or more), e.g.:');
  console.error(`  GATEWAY_PASSWORD=${crypto.randomBytes(24).toString('base64url')} node scripts/home-gateway.mjs`);
  process.exit(1);
}

const expected = Buffer.from(PASSWORD);
function allowed(req) {
  const h = req.headers.authorization ?? '';
  let given = '';
  if (/^bearer /i.test(h)) given = h.slice(7).trim();
  else if (/^basic /i.test(h)) {
    const decoded = Buffer.from(h.slice(6).trim(), 'base64').toString('utf8');
    given = decoded.slice(decoded.indexOf(':') + 1);
  }
  const g = Buffer.from(given);
  return g.length === expected.length && crypto.timingSafeEqual(g, expected);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://gateway');
  const [, name, ...rest] = url.pathname.split('/');
  const target = ROUTES[name];
  if (!target) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found\n');
    return;
  }
  if (!allowed(req)) {
    res.writeHead(401, { 'content-type': 'text/plain', 'www-authenticate': 'Basic realm="rankpilot"' }).end('password required\n');
    return;
  }
  const upstream = new URL(`/${rest.join('/')}${url.search}`, target);
  const headers = { ...req.headers, host: upstream.host };
  delete headers.authorization; // never passed on
  const out = http.request(upstream, { method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  out.on('error', (e) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`${name} is not running on this computer (${e.code ?? e.message})\n`);
  });
  req.pipe(out);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`RankPilot home gateway on http://127.0.0.1:${PORT}`);
  for (const [k, v] of Object.entries(ROUTES)) console.log(`  /${k}/  ->  ${v}`);
  console.log('Now start the tunnel to this port (see the top of this file).');
});
