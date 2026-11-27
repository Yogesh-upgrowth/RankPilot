import fs from 'node:fs';
import path from 'node:path';
import { extractPage } from '../src/modules/scraper/extractors';
import type { ExtractedPage } from '../src/modules/scraper/types';

export const FIXTURE_DIR = path.resolve(__dirname, 'fixtures');

export function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
}

export function extractFixture(name: string, url = 'https://example.com/dir/page', statusCode = 200): ExtractedPage {
  return extractPage({
    html: readFixture(name),
    requestedUrl: url,
    finalUrl: url,
    statusCode,
    contentType: 'text/html',
    xRobotsTag: null,
    redirectChain: [],
  });
}

export const HTML_FIXTURES = [
  'standard.html',
  'different-ids-classes.html',
  'no-meta-description.html',
  'multiple-h1.html',
  'missing-alt.html',
  'relative-links.html',
  'jsonld.html',
  'empty-content.html',
  'js-dependent.html',
  'malformed.html',
];
