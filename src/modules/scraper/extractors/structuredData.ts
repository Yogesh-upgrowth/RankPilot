import type { CheerioAPI } from 'cheerio';
import type { StructuredData } from '../types';

function collectTypes(node: unknown, out: Set<string>, depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 8) return;
  if (Array.isArray(node)) return node.forEach((n) => collectTypes(n, out, depth + 1));
  const obj = node as Record<string, unknown>;
  const t = obj['@type'];
  if (typeof t === 'string') out.add(t);
  else if (Array.isArray(t)) t.filter((x): x is string => typeof x === 'string').forEach((x) => out.add(x));
  for (const v of Object.values(obj)) collectTypes(v, out, depth + 1);
}

export function extractStructuredData($: CheerioAPI): StructuredData {
  const jsonLd: unknown[] = [];
  let parseErrors = 0;
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      jsonLd.push(JSON.parse(raw));
    } catch {
      parseErrors++;
    }
  });

  const types = new Set<string>();
  collectTypes(jsonLd, types);

  const openGraph: Record<string, string> = {};
  const twitterCard: Record<string, string> = {};
  $('meta').each((_, el) => {
    const key = ($(el).attr('property') ?? $(el).attr('name') ?? '').toLowerCase();
    const content = $(el).attr('content');
    if (content === undefined) return;
    if (key.startsWith('og:')) openGraph[key.slice(3)] ??= content;
    else if (key.startsWith('twitter:')) twitterCard[key.slice(8)] ??= content;
  });

  return { jsonLd, jsonLdParseErrors: parseErrors, schemaTypes: [...types], openGraph, twitterCard };
}
