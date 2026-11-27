import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const FIXTURES = path.resolve(__dirname, '../fixtures');

export interface TestSite {
  baseUrl: string;
  hits: Map<string, number>;
  close(): Promise<void>;
}

/**
 * Local site serving the HTML fixtures, plus behaviours the fetch layer must handle:
 * redirects, slow responses, flaky 503s, 404/500, robots.txt, sitemaps, a linked mini-site for crawling.
 */
export async function startTestSite(): Promise<TestSite> {
  const hits = new Map<string, number>();
  let base = '';

  const send = (res: http.ServerResponse, status: number, body: string, type = 'text/html; charset=utf-8', headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': type, ...headers });
    res.end(body);
  };
  const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replaceAll('__BASE__', base);

  const page = (title: string, links: string[]) =>
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title} - Mini Site For Crawl Tests</title>` +
    `<meta name="description" content="Mini site page ${title} used to verify crawling, depth limits and deduplication in the test suite."><meta name="viewport" content="width=device-width"></head>` +
    `<body><main><h1>${title}</h1><p>${'This paragraph provides enough words for the extraction quality check to consider the page well formed. '.repeat(6)}</p>` +
    links.map((l) => `<a href="${l}">link ${l}</a>`).join(' ') +
    `</main></body></html>`;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    hits.set(p, (hits.get(p) ?? 0) + 1);

    switch (p) {
      case '/robots.txt':
        return send(res, 200, 'User-agent: *\nDisallow: /private\nSitemap: ' + base + '/sitemap.xml\n', 'text/plain');
      case '/sitemap.xml':
        return send(res, 200, fixture('sitemap.xml'), 'application/xml');
      case '/sitemap-index.xml':
        return send(res, 200, fixture('sitemap-index.xml'), 'application/xml');
      case '/sitemap-2.xml':
        return send(res, 200, fixture('sitemap-2.xml'), 'application/xml');
      case '/redirect-a':
        return send(res, 301, '', 'text/plain', { location: '/redirect-b' });
      case '/redirect-b':
        return send(res, 302, '', 'text/plain', { location: '/standard' });
      case '/redirect-loop':
        return send(res, 302, '', 'text/plain', { location: '/redirect-loop' });
      case '/redirect-to-metadata':
        return send(res, 302, '', 'text/plain', { location: 'http://169.254.169.254/latest/meta-data/' });
      case '/slow':
        return void setTimeout(() => send(res, 200, fixture('standard.html')), 2000);
      case '/status/404':
        return send(res, 404, '<html><head><title>Not Found</title></head><body><h1>Not Found</h1></body></html>');
      case '/status/500':
        return send(res, 500, 'boom', 'text/plain');
      case '/flaky': {
        const n = hits.get(p)!;
        if (n <= 2) return send(res, 503, 'unavailable', 'text/plain');
        return send(res, 200, fixture('standard.html'));
      }
      case '/spa':
        // Real client-side rendering: the static HTML is an empty shell, the content exists only after JS runs
        return send(res, 200, `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>SPA Shell</title><meta name="viewport" content="width=device-width"><script src="/spa.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`);
      case '/spa.js':
        return send(
          res,
          200,
          `document.addEventListener('DOMContentLoaded',function(){var t=document.createElement('title');document.title='Client Rendered Page About Search Optimization';` +
            `var m=document.createElement('main');m.innerHTML='<h1>Client Rendered Heading</h1>'+Array(8).fill('<p>${'This paragraph only exists after JavaScript execution and contains enough words to pass quality checks. '.repeat(2)}</p>').join('');` +
            `document.getElementById('root').appendChild(m);});`,
          'application/javascript',
        );
      case '/not-html':
        return send(res, 200, '{"a":1}', 'application/json');
      case '/private':
        return send(res, 200, page('Private Area', []));
      case '/mini':
        return send(res, 200, page('Mini Home', ['/mini/a', '/mini/b', '/private', '/mini/a?utm_source=x', '/mini/doc.pdf', 'https://external.example.com/']));
      case '/mini/a':
        return send(res, 200, page('Mini A', ['/mini/a/deep', '/mini']));
      case '/mini/b':
        return send(res, 200, page('Mini B', ['/mini/a', '/mini/b/']));
      case '/mini/a/deep':
        return send(res, 200, page('Mini A Deep', ['/mini/a/deep/deeper']));
      case '/mini/a/deep/deeper':
        return send(res, 200, page('Mini A Deeper', []));
      case '/dup-1':
      case '/dup-2':
        // identical title, description and content on purpose
        return send(res, 200, fixture('no-meta-description.html'));
    }

    // /<fixture-name> serves tests/fixtures/<fixture-name>.html
    const name = p.replace(/^\//, '');
    const file = `${name}.html`;
    if (/^[\w-]+$/.test(name) && fs.existsSync(path.join(FIXTURES, file))) {
      const headers: Record<string, string> = name === 'standard' ? { 'x-robots-tag': 'all' } : {};
      return send(res, 200, fixture(file), 'text/html; charset=utf-8', headers);
    }
    send(res, 404, '<html><head><title>Missing</title></head><body>nope</body></html>');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;

  return {
    baseUrl: base,
    hits,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
