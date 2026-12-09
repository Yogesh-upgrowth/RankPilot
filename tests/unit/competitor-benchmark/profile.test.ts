import { describe, expect, it } from 'vitest';
import { factsFromSnapshot, profileOf } from '../../../src/modules/competitor-benchmark/engine/profile';
import { filterOutline, headingTerms } from '../../../src/modules/competitor-benchmark/engine/topics';
import { inferPageType } from '../../../src/modules/competitor-benchmark/engine/pageType';
import type { ExtractedSnapshot } from '../../../src/modules/seo-auditor/types';
import { blankProfile, htmlPage, profileFromHtml } from '../../competitor-helpers';
import { tokens } from '../../../src/shared/text/terms';

describe('filterOutline', () => {
  it('drops boilerplate, listing data and repeated listing cards, keeps real subtopics', () => {
    const cards = ['3 BHK Flat in Baner Pune', '2 BHK Flat in Baner Pune', '4 BHK Flat in Baner Pune', '3 BHK Flat in Baner Road', '2 BHK Flat in Baner Road', '1 BHK Flat in Baner Pune'];
    const { outline, repeated, boilerplate, listingData } = filterOutline([
      { level: 2, text: 'Price Trends in Baner' },
      { level: 3, text: 'Schools near Baner' },
      { level: 2, text: 'Related Projects' },
      { level: 2, text: 'Contact us' },
      { level: 2, text: '₹ 85 Lakh onwards' },
      { level: 3, text: '1,050 sq ft carpet' },
      { level: 4, text: 'Too deep to count' },
      { level: 2, text: 'Price trends in Baner' }, // duplicate
      ...cards.map((text) => ({ level: 3, text })),
    ]);
    expect(outline.map((h) => h.text)).toEqual(['Price Trends in Baner', 'Schools near Baner']);
    expect(repeated).toBe(6);
    expect(boilerplate).toBe(2);
    expect(listingData).toBe(2);
  });

  it('does not treat a few configuration sections or "Home loans" as boilerplate', () => {
    const { outline } = filterOutline([
      { level: 2, text: 'Home loans for flats in Baner' },
      { level: 2, text: '2 BHK flats in Baner' },
      { level: 2, text: '3 BHK flats in Baner' },
      { level: 2, text: '4 BHK flats in Baner' },
    ]);
    expect(outline).toHaveLength(4);
  });
});

describe('headingTerms', () => {
  it('removes the keyword words, generic words and filler', () => {
    const kw = new Set(tokens('2 bhk flats in baner'));
    expect(headingTerms('Price Trends of 2 BHK in Baner', kw)).toEqual(expect.arrayContaining(['price trend', 'trend']));
    expect(headingTerms('Price Trends of 2 BHK in Baner', kw)).not.toContain('baner');
    expect(headingTerms('Overview', kw)).toEqual([]);
    expect(headingTerms('Best flats for sale', kw)).toEqual([]);
  });
});

describe('profileOf (fetched page)', () => {
  it('reads FAQ markup, whitelisted top-level schema types, ItemList size, tables and content images', () => {
    const html = htmlPage({
      title: 'Flats in Baner | Homz',
      h1: 'Flats in Baner',
      headings: [[2, 'Price trends in Baner'], [2, 'Frequently asked questions']],
      jsonLd: [
        { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Is Baner safe?', acceptedAnswer: { '@type': 'Answer', text: 'Yes.' } }] },
        { '@context': 'https://schema.org', '@graph': [{ '@type': 'BreadcrumbList', itemListElement: [] }, { '@type': 'CollectionPage', mainEntity: { '@type': 'ItemList', numberOfItems: 42, itemListElement: [{ '@type': 'ListItem', position: 1 }] } }] },
        { '@type': 'Offer', price: 1 },
      ],
      images: ['https://cdn.x/a.jpg', 'https://cdn.x/b.jpg', 'https://cdn.x/logo.png', 'https://cdn.x/icon.svg', 'https://cdn.x/a.jpg?w=2'],
      tables: 2,
    });
    const { profile } = profileFromHtml(html);
    expect(profile.title).toBe('Flats in Baner | Homz');
    expect(profile.h1).toBe('Flats in Baner');
    expect(profile.faq).toMatchObject({ present: true, questions: ['Is Baner safe?'] });
    expect(profile.faq.via).toEqual(expect.arrayContaining(['FAQPage', 'heading']));
    expect(profile.schemaTypes).toEqual(['BreadcrumbList', 'CollectionPage', 'FAQPage', 'ItemList']);
    expect(profile.schemaTypes).not.toContain('Offer');
    expect(profile.itemCount).toBe(42);
    expect(profile.tables).toBe(2);
    expect(profile.images).toBe(2);
    expect(profile.wordCount).toBeGreaterThan(10);
  });

  it('detects an FAQ from three question headings', () => {
    const { profile } = profileFromHtml(htmlPage({ headings: [[2, 'Is Baner safe?'], [2, 'How far is Hinjewadi?'], [3, 'What do flats cost?']] }));
    expect(profile.faq).toMatchObject({ present: true, via: ['questions'] });
    expect(profile.faq.questions).toHaveLength(3);
  });
});

describe('profileOf (stored audit snapshot)', () => {
  it('leaves tables and lists unknown (null), never 0', () => {
    const snap = {
      seo: { title: 'T', metaDescription: null },
      headings: { items: [{ level: 1, text: 'H', order: 0 }, { level: 2, text: 'Schools near Baner', order: 1 }], counts: {} },
      mainContent: { method: 'readability', wordCount: 420, paragraphCount: 4, text: 'text', textTruncated: true, byline: null },
      images: { total: 0, withoutAltAttribute: 0, items: [], itemsTruncated: false },
      structuredData: { jsonLdBlocks: 0, jsonLdParseErrors: 0, schemaTypes: ['BreadcrumbList', 'ListItem'], microdataTypes: [], rdfaTypes: [], jsonLd: [], jsonLdTruncated: false, openGraph: {}, twitterCard: {} },
    } as unknown as ExtractedSnapshot;
    const f = factsFromSnapshot(snap);
    expect(f.textTruncated).toBe(true);
    const p = profileOf(f);
    expect(p.tables).toBeNull();
    expect(p.lists).toBeNull();
    expect(p.wordCount).toBe(420);
    expect(p.schemaTypes).toEqual(['BreadcrumbList']);
    expect(p.outline).toEqual([{ level: 2, text: 'Schools near Baner' }]);
  });
});

describe('inferPageType', () => {
  it('uses the chosen content type first', () => {
    expect(inferPageType('category_page', null, 'https://x.in/blog/a')).toEqual({ type: 'category', inferred: false, basis: expect.any(String) });
  });
  it('infers from the URL and the page', () => {
    expect(inferPageType(undefined, null, 'https://x.in/').type).toBe('home');
    expect(inferPageType(undefined, blankProfile({ schemaTypes: ['ItemList'] }), 'https://x.in/baner').type).toBe('category');
    expect(inferPageType(undefined, blankProfile({ repeatedHeadings: 12 }), 'https://x.in/baner').type).toBe('category');
    expect(inferPageType(undefined, blankProfile(), 'https://x.in/blog/baner-guide')).toMatchObject({ type: 'article', inferred: true });
    expect(inferPageType(undefined, blankProfile(), 'https://x.in/baner').type).toBe('other');
  });
});
