import { describe, expect, it } from 'vitest';
import { changesInDocument, editDocument, locateDocument, publicFolder } from '../../../src/modules/github/editor/documents';
import { planChanges } from '../../../src/modules/github/services/changePlan';

const at = (p: string) => `https://www.acme.test${p}`;
const o = { scope: 'abc123', siteHost: 'www.acme.test', pagePath: '/lamps' };
const ch = (type: string, after: string, before: string | null = null, changeId = `CHG-${type}`) => ({ changeId, type, before, after, target: null, placement: null, instructions: '' });
const HTML = `<!doctype html>
<html lang="en">
<head>
  <title>Lamps &amp; more | Acme</title>
  <meta content="Old words." name="description">
  <meta property="og:title" content="Lamps &amp; more | Acme">
  <meta property="og:site_name" content="Acme">
</head>
<body>
  <main>
    <h1>Lamps</h1>
    <p>We make "good" lamps.</p>
  </main>
  <footer>Acme</footer>
</body>
</html>
`;

describe('finding the file of a page', () => {
  it('knows plain HTML sites and the folders of the usual site generators', () => {
    const html = ['index.html', 'lamps.html', 'shops/york/index.html', 'node_modules/x/lamps.html', 'README.md', 'docs/lamps.md'];
    expect(['/', '/lamps', '/lamps.html', '/shops/york/', '/shops', '/index.html'].map((p) => locateDocument(html, at(p)))).toEqual(['index.html', 'lamps.html', 'lamps.html', 'shops/york/index.html', null, 'index.html']);
    const cases: [string[], string, string | null][] = [
      [['hugo.toml', 'content/_index.md', 'content/posts/oak.md', 'layouts/index.html'], '/posts/oak/', 'content/posts/oak.md'],
      [['hugo.toml', 'content/_index.md', 'layouts/index.html'], '/', 'content/_index.md'],
      [['_config.yml', '_posts/2025-04-01-oak-lamps.md', 'about.md'], '/2025/04/01/oak-lamps.html', '_posts/2025-04-01-oak-lamps.md'],
      [['astro.config.mjs', 'src/content/blog/oak.mdx', 'src/pages/index.astro'], '/blog/oak', 'src/content/blog/oak.mdx'],
      [['docusaurus.config.js', 'docs/intro.md', 'build/docs/intro.html'], '/docs/intro', 'docs/intro.md'],
      [['mkdocs.yml', 'docs/index.md', 'docs/guide/start.md'], '/guide/start/', 'docs/guide/start.md'],
      // two files that could be it are no answer, and a developer's notes are not a page
      [['hugo.toml', 'content/posts/oak.md', 'content/pages/oak.md'], '/oak', null],
      [['next.config.ts', 'app/page.tsx', 'docs/about.md', 'public/old.html'], '/about', null],
      [['next.config.ts', 'app/page.tsx', 'docs/about.md', 'public/old.html'], '/old.html', 'public/old.html'],
      [['content/pages.md', 'mkdocs.yml'], '/', null],
    ];
    for (const [paths, url, file] of cases) expect(locateDocument(paths, at(url)), `${url} in ${paths[0]}`).toBe(file);
    expect(locateDocument(['lamps.html'], at('/%zz'))).toBeNull();
  });
  it('knows where a site serves a small file from', () => {
    expect([['next.config.ts', 'src/app/page.tsx'], ['hugo.toml'], ['_config.yml', 'index.md'], ['mkdocs.yml'], ['public/index.html', 'package.json'], ['index.html'], ['server.py']].map((p) => publicFolder(p))).toEqual(['public/', 'static/', '', 'docs/', 'public/', '', null]);
  });
});

describe('changing a plain HTML page', () => {
  it('changes only the words it is asked to, and leaves the rest of the file byte for byte', () => {
    const r = editDocument('lamps.html', HTML, [ch('replace_title', 'Oak lamps & shades | Acme', 'Lamps & more | Acme'), ch('replace_meta_description', 'Oak lamps with a "warm" light.', 'Old words.'), ch('replace_h1', 'Oak lamps', 'Lamps'), ch('rewrite_text', 'We make "good" oak lamps.', 'We make "good" lamps.'), ch('rewrite_text', 'x', 'Acme')], o);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'applied', 'applied', 'skipped']);
    expect(r.results[4]!.reason).toMatch(/not found exactly once/);
    const lines = (s: string) => s.split('\n');
    expect(lines(r.content).filter((l, i) => l !== lines(HTML)[i])).toEqual(['  <title>Oak lamps &amp; shades | Acme</title>', '  <meta name="description" content="Oak lamps with a &quot;warm&quot; light.">', '  <meta property="og:title" content="Oak lamps &amp; shades | Acme">', '    <h1>Oak lamps</h1>', '    <p>We make &quot;good&quot; oak lamps.</p>']);
  });
  it('adds text, a table and links at the end of the content, and never the same twice', () => {
    const text = '## Which bulb fits?\nUse **E27**, see [the guide](/bulbs) <b>now</b>.\n- one\n- two\n| Lamp | Watt |\n|---|---|\n| Oak | 8 |';
    const r = editDocument('lamps.html', HTML, [ch('insert_section', text), ch('insert_link', 'Read [oak floor lamps](/floor).', null, 'L1'), ch('insert_link', 'See [our shops](https://acme.test/shops).', null, 'L2'), ch('insert_link', 'See [this](https://other.test/x).', null, 'L3')], o);
    expect(r.results.map((x) => x.reason ?? x.status)).toEqual(['applied', 'applied', 'applied', 'The link goes to another website.']);
    const added = r.content.slice(r.content.indexOf('<!-- rankpilot'), r.content.indexOf('</main>'));
    expect(added).toBe(`<!-- rankpilot abc123-CHG-insert_section -->
<section>
<h2>Which bulb fits?</h2>
<p>Use <strong>E27</strong>, see <a href="/bulbs">the guide</a> &lt;b&gt;now&lt;/b&gt;.</p>
<ul>
  <li>one</li>
  <li>two</li>
</ul>
<table>
  <thead><tr><th scope="col">Lamp</th><th scope="col">Watt</th></tr></thead>
  <tbody>
    <tr><td>Oak</td><td>8</td></tr>
  </tbody>
</table>
</section>
<!-- /rankpilot -->
<!-- rankpilot links -->
<nav aria-label="Related pages">
  <h2>Related pages</h2>
  <ul>
    <li><a href="/floor">Oak floor lamps</a></li>
    <li><a href="/shops">Our shops</a></li>
  </ul>
</nav>
<!-- /rankpilot -->
`);
    // the same change again gives the same file
    expect(editDocument('lamps.html', r.content, [ch('insert_section', text), ch('insert_link', 'Read [oak floor lamps](/floor).', null, 'L1')], o).content.match(/Which bulb fits|\/floor/g)).toHaveLength(2);
  });
  it('says so when there is no certain place', () => {
    const why = (file: string, src: string, c: ReturnType<typeof ch>) => editDocument(file, src, [c], o).results[0]!.reason;
    expect(why('index.html', '<html><head><title>App</title></head><body><div id="root"></div><script src="/a.js"></script></body></html>', ch('insert_section', 'Text'))).toMatch(/drawn by JavaScript/);
    expect(why('index.html', '<html><head><title>{{ page.title }}</title></head><body></body></html>', ch('replace_title', 'New'))).toMatch(/put together by the website's code/);
    expect(why('part.html', '<div>Hello</div>', ch('insert_section', 'Text'))).toMatch(/only a part of the page/);
    expect(why('part.html', '<div>Hello</div>', ch('replace_title', 'New'))).toMatch(/has no <head>/);
    expect(why('a.md', '# Hello', ch('replace_title', 'New'))).toMatch(/no block of settings/);
    // a page without a description gets one
    expect(editDocument('a.html', '<html><head>\n  <title>A</title>\n</head><body>x</body></html>', [ch('replace_meta_description', 'Words.')], o).content).toBe('<html><head>\n  <title>A</title>\n  <meta name="description" content="Words.">\n</head><body>x</body></html>');
  });
});

describe('changing a Markdown page', () => {
  const MD = `---\ntitle: Oak lamps\ndescription: >-\n  Old words\n  on two lines\ntags: [oak]\n---\n\n# Oak lamps\n\nThey last.\n`;
  it('writes the settings at the top, without the name the site adds by itself', () => {
    const r = editDocument('content/oak.md', MD, [ch('replace_title', 'Oak lamps: prices | Acme', 'Oak lamps | Acme'), ch('replace_meta_description', 'New: "warm" light.', 'Old words on two lines')], o);
    expect(r.content).toBe(`---\ntitle: "Oak lamps: prices"\ndescription: "New: \\"warm\\" light."\ntags: [oak]\n---\n\n# Oak lamps\n\nThey last.\n`);
    // a title without the site's name: visitors see it with the name, and that is what is looked for on the live page
    expect(editDocument('content/oak.md', MD, [ch('replace_title', 'Oak lamps from York', 'Oak lamps | Acme')], o).results[0]).toMatchObject({ status: 'applied', after: 'Oak lamps from York | Acme' });
    const toml = editDocument('content/oak.md', '+++\ntitle = "Oak"\n+++\nText\n', [ch('replace_title', 'Oak lamps', 'Oak'), ch('replace_meta_description', 'Words.')], o);
    expect(toml.content).toBe('+++\ntitle = "Oak lamps"\ndescription = "Words."\n+++\nText\n');
    expect(editDocument('content/oak.md', MD, [ch('replace_h1', 'Lamps of oak', 'Oak lamps')], o).content).toBe(MD.replace('# Oak lamps', '# Lamps of oak'));
    expect(editDocument('a.md', '---\ntitle: Oak\nseo_title: Oak | Shop\n---\n', [ch('replace_title', 'Oak lamps | Shop', 'Oak | Shop')], o).content).toBe('---\ntitle: Oak\nseo_title: "Oak lamps | Shop"\n---\n');
  });
  it('adds text as Markdown, and in MDX nothing that would break the build', () => {
    const c = [ch('insert_section', '**How long?**\nUp to {x} years, <2 kg.\n| A | B |\n| 1 | 2 |'), ch('insert_link', '[floor lamps](/floor)')];
    expect(editDocument('content/oak.md', MD, c, o).content.slice(MD.length)).toBe(`
<!-- rankpilot abc123-CHG-insert_section -->

## How long?

Up to {x} years, <2 kg.

| A | B |
|---|---|
| 1 | 2 |

<!-- /rankpilot -->

<!-- rankpilot links -->

## Related pages

- [Floor lamps](/floor)

<!-- /rankpilot -->
`);
    const mdx = editDocument('src/content/oak.mdx', MD, c, o).content;
    expect(mdx).toContain('{/* rankpilot abc123-CHG-insert_section */}');
    expect(mdx).toContain('Up to \\{x\\} years, \\<2 kg.');
  });
  it('reads back what a person changed or took out', () => {
    const list = [ch('replace_title', 'New | Acme', 'Oak lamps | Acme'), ch('insert_section', 'A text.\nMore.'), ch('insert_link', '[floor lamps](/floor)')];
    for (const [file, src] of [['oak.md', MD], ['oak.html', HTML.replace('Lamps &amp; more', 'Oak lamps')]] as const) {
      const { content } = editDocument(file, src, list, o);
      expect(changesInDocument(file, content, list, o.scope)).toEqual(list);
      expect(changesInDocument(file, content.replace('A text.', 'My text.').replace(/New(?= \||"|<)/, 'Mine'), list, o.scope).map((c) => c.after.split('\n')[0]!.replace(' | Acme', ''))).toEqual(['Mine', 'My text.', '[floor lamps](/floor)']);
      expect(changesInDocument(file, src, list, o.scope)).toEqual([]);
    }
  });
});

describe('a pull request for a website that is not built with Next.js', () => {
  const plan = (files: Record<string, string>, path: string, changes: ReturnType<typeof ch>[]) =>
    planChanges({ view: { paths: Object.keys(files), read: async (p) => files[p]! }, usable: [{ page: { pageUrl: at(path), changes } as never, changes: changes as never }], handoffId: 'xxabc123' });
  it('changes the page itself and adds the file that tells Bing about changes', async () => {
    const p = await plan({ 'index.html': HTML, 'lamps.html': HTML }, '/lamps', [ch('replace_title', 'Oak lamps | Acme', 'Lamps & more | Acme')]);
    expect(p).toMatchObject({ anyMatch: true, indexNow: 'rankpilot-indexnow.txt', pages: [{ matchedFile: 'lamps.html', results: [{ status: 'applied', file: 'lamps.html', type: 'replace_title' }] }] });
    expect(p.files.map((f) => f.path)).toEqual(['lamps.html', 'rankpilot-indexnow.txt']);
    expect(p.files[1]!.content).toMatch(/^[0-9a-f]{32}$/);
    expect(p.unwired.size).toBe(0);
  });
  it('leaves a page alone that has no file of its own', async () => {
    const p = await plan({ 'index.html': HTML }, '/nowhere', [ch('replace_title', 'New')]);
    expect(p.files).toEqual([]);
    expect(p.pages[0]!.results[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/looked for Next\.js routes, HTML and Markdown pages/) });
  });
});
