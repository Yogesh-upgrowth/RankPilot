import { normalizeUrl, normWords, wordCount } from '../../content-generation/utils/text';
import type { ValidationInput } from '../types/context';
import { clip, type Collector } from '../utils/collector';
import type { ParsedDoc } from '../utils/doc';

const norm = (s: string) => normWords(s).join(' ');

export function analyzeTechnical(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const c = input.content;

  // ---- tech.h1_single
  {
    const extraH1 = doc.bodyHeadings.filter((h) => h.level === 1);
    const issues = [];
    let credit = 1;
    if (!c.title.trim()) {
      credit = 0;
      issues.push({ title: 'Missing H1 title', description: 'The document has no title, so there is no H1.', severity: 'critical' as const, location: { field: 'title' as const }, recommendation: 'Add one clear H1 that states the topic and includes the target keyword naturally.', evidence: { currentH1: null, targetKeyword: c.targeting.primaryKeyword } });
    }
    if (extraH1.length > 0) {
      credit = 0;
      issues.push({ title: 'Multiple H1 headings', description: `The body adds ${extraH1.length} more H1 heading(s) on top of the title.`, severity: 'high' as const, location: { field: 'section' as const, sectionId: extraH1[0].segment.location.sectionId ?? null, heading: extraH1[0].text }, recommendation: 'Keep exactly one H1 (the title). Demote the others to H2 or H3.', evidence: { h1Count: 1 + extraH1.length, headings: [c.title, ...extraH1.map((h) => h.text)].slice(0, 6) } });
    }
    col.record('tech.h1_single', credit, credit === 1 ? 'Exactly one H1 (the title).' : 'H1 problems found.', issues);
  }

  // ---- tech.heading_hierarchy
  {
    const issues = [];
    if (c.sections.length === 0) {
      issues.push({ title: 'No sections', description: 'The document has no H2/H3 sections.', severity: 'high' as const, location: { field: 'content' as const }, recommendation: 'Break the content into H2 sections that follow the brief outline.', evidence: { sections: 0 } });
    } else {
      if (c.sections[0].level !== 2) issues.push({ title: 'First section is not an H2', description: 'Sections must start at H2 (the H1 is the title); the first section is an H3.', severity: 'high' as const, location: { field: 'section' as const, sectionId: c.sections[0].id, heading: c.sections[0].heading }, recommendation: 'Promote the first section to H2.', evidence: { firstSectionLevel: c.sections[0].level } });
      const bad = c.sections.filter((s) => s.level !== 2 && s.level !== 3);
      if (bad.length) issues.push({ title: 'Unsupported heading level', description: 'Sections must be H2 or H3.', severity: 'high' as const, location: { field: 'section' as const, sectionId: bad[0].id, heading: bad[0].heading }, recommendation: 'Use H2 for main sections and H3 for their sub-sections.', evidence: { levels: bad.map((s) => ({ heading: s.heading, level: s.level })).slice(0, 8) } });
    }
    const skipped = doc.bodyHeadings.filter((h) => h.level > 1 && h.level > ((c.sections.find((s) => s.id === h.segment.location.sectionId)?.level ?? 2) + 1));
    if (skipped.length) issues.push({ title: 'Skipped heading level', description: 'A heading inside a section jumps more than one level down.', severity: 'medium' as const, location: { field: 'section' as const, sectionId: skipped[0].segment.location.sectionId ?? null, heading: skipped[0].text }, recommendation: 'Do not skip levels (for example H2 straight to H4).', evidence: { headings: skipped.map((h) => `H${h.level} ${h.text}`).slice(0, 6) } });
    col.record('tech.heading_hierarchy', Math.max(0, 1 - 0.4 * issues.length), issues.length ? `${issues.length} hierarchy problem(s).` : 'Heading levels are well formed.', issues);
  }

  // ---- tech.heading_duplicates
  {
    const all = [{ text: c.title, id: null as string | null, kind: 'H1' }, ...c.sections.map((s) => ({ text: s.heading, id: s.id as string | null, kind: `H${s.level}` }))].filter((h) => h.text.trim());
    const groups = new Map<string, typeof all>();
    for (const h of all) groups.set(norm(h.text), [...(groups.get(norm(h.text)) ?? []), h]);
    const dups = [...groups.values()].filter((g) => g.length > 1);
    const dupCount = dups.reduce((n, g) => n + g.length - 1, 0);
    col.record('tech.heading_duplicates', all.length ? 1 - dupCount / all.length : 1, dups.length ? `${dups.length} duplicated heading(s).` : 'No duplicated headings.', dups.slice(0, 8).map((g) => ({ title: 'Duplicate heading', description: `The heading "${clip(g[0].text, 80)}" appears ${g.length} times.`, location: { field: 'section' as const, sectionId: g[1].id, heading: g[1].text }, recommendation: 'Give each section a distinct heading that describes what is unique about it.', evidence: { heading: g[0].text, occurrences: g.length } })));
  }

  // ---- tech.empty_sections
  if (c.sections.length === 0) col.skip('tech.empty_sections', 'The document has no sections.');
  else {
    const min = col.cfg<number>('tech.empty_sections', 'minWords');
    const issues = [];
    let bad = 0;
    for (const s of c.sections) {
      const w = wordCount(s.content.replace(/[#*_`>[\]()-]/g, ' '));
      if (!s.heading.trim()) {
        bad += 1;
        issues.push({ title: 'Section without a heading', description: 'A section has body text but an empty heading.', severity: 'high' as const, location: { field: 'section' as const, sectionId: s.id }, recommendation: 'Add a descriptive heading.', evidence: { words: w } });
      } else if (w < 3) {
        bad += 1;
        issues.push({ title: `Empty section: ${clip(s.heading, 60)}`, description: 'The section has a heading but no meaningful content.', severity: 'high' as const, location: { field: 'section' as const, sectionId: s.id, heading: s.heading }, recommendation: 'Write the section or remove its heading.', evidence: { words: w } });
      } else if (w < min) {
        bad += 0.5;
        issues.push({ title: `Thin section: ${clip(s.heading, 60)}`, description: `The section has only ${w} words (recommended minimum ${min}).`, severity: 'low' as const, location: { field: 'section' as const, sectionId: s.id, heading: s.heading }, recommendation: 'Expand the section with specific, useful detail or merge it with a neighbouring section.', evidence: { words: w, minWords: min } });
      }
    }
    col.record('tech.empty_sections', 1 - bad / c.sections.length, issues.length ? `${issues.length} empty or thin section(s).` : 'Every section has content.', issues.slice(0, 12));
  }

  // ---- tech.slug_quality
  if (!c.slug.trim()) {
    if (c.purpose === 'improve_existing') col.skip('tech.slug_quality', 'Existing page: the URL already exists and is not changed by this content.');
    else col.fail('tech.slug_quality', 'No slug.', [{ title: 'Missing URL slug', description: 'The content has no URL slug.', severity: 'medium', location: { field: 'slug' }, recommendation: 'Add a short, lowercase, hyphenated slug that describes the page.', evidence: { slug: '' } }]);
  } else {
    const maxLen = col.cfg<number>('tech.slug_quality', 'maxLength');
    const maxWords = col.cfg<number>('tech.slug_quality', 'maxWords');
    const problems: string[] = [];
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(c.slug)) problems.push('Use only lowercase letters, digits and single hyphens.');
    if (c.slug.length > maxLen) problems.push(`Shorten the slug (${c.slug.length} characters, recommended at most ${maxLen}).`);
    if (c.slug.split('-').length > maxWords) problems.push(`Use fewer words (${c.slug.split('-').length}, recommended at most ${maxWords}).`);
    if (/^\d+$/.test(c.slug) || /\b\d{6,}\b/.test(c.slug)) problems.push('Avoid opaque numeric identifiers.');
    col.record('tech.slug_quality', Math.max(0, 1 - 0.34 * problems.length), problems.length ? 'Slug could be improved.' : 'Slug is clean.', problems.length ? [{ title: 'URL slug could be improved', description: problems.join(' '), severity: 'low', location: { field: 'slug' }, recommendation: problems.join(' '), evidence: { slug: c.slug } }] : []);
  }

  // ---- tech.formatting
  {
    const maxP = col.cfg<number>('tech.formatting', 'maxParagraphWords');
    const issues = [];
    const raw = doc.segments.filter((s) => /<\s*(script|iframe|style|object|embed)\b/i.test(s.text));
    if (raw.length) issues.push({ title: 'Raw script or embed HTML in content', description: 'The content contains <script>, <iframe>, <style>, <object> or <embed> markup.', severity: 'high' as const, location: raw[0].location, recommendation: 'Remove raw executable/embed markup; it must never be published from generated content.', evidence: { sections: raw.map((s) => s.label).slice(0, 5) } });
    const fences = doc.segments.filter((s) => (s.text.match(/```/g) ?? []).length % 2 === 1);
    if (fences.length) issues.push({ title: 'Unclosed code fence', description: 'A Markdown code fence is opened but never closed.', severity: 'low' as const, location: fences[0].location, recommendation: 'Close the code block.', evidence: { sections: fences.map((s) => s.label).slice(0, 5) } });
    const long = doc.paragraphs.filter((p) => p.words > maxP);
    if (long.length) issues.push({ title: 'Very long paragraphs', description: `${long.length} paragraph(s) exceed ${maxP} words, which is hard to scan.`, severity: 'low' as const, location: long[0].segment.location, recommendation: 'Split long paragraphs and use lists or sub-headings where it helps.', evidence: { longest: Math.max(...long.map((p) => p.words)), recommendedMax: maxP, count: long.length } });
    col.record('tech.formatting', Math.max(0, 1 - 0.5 * issues.length), issues.length ? `${issues.length} formatting problem(s).` : 'No formatting problems found.', issues);
  }

  // ---- tech.image_alt
  if (doc.images.length === 0) col.skip('tech.image_alt', 'The content contains no images.');
  else {
    const generic = /^(image|photo|picture|img|screenshot|graphic|banner)(\s*\d*)?$/i;
    const missing = doc.images.filter((i) => !i.alt);
    const weak = doc.images.filter((i) => i.alt && (generic.test(i.alt) || /\.(png|jpe?g|webp|gif|svg)$/i.test(i.alt) || i.alt.length > 125));
    const issues = [
      ...missing.slice(0, 10).map((i) => ({ title: 'Image without alt text', description: 'An image has no alt attribute text.', severity: 'medium' as const, location: i.segment.location, recommendation: 'Describe what the image shows in a short sentence; use an empty alt only for purely decorative images.', evidence: { src: clip(i.src, 120) } })),
      ...weak.slice(0, 5).map((i) => ({ title: 'Weak image alt text', description: 'Alt text is generic, a filename, or very long.', severity: 'low' as const, location: i.segment.location, recommendation: 'Write a specific description under about 125 characters.', evidence: { alt: clip(i.alt, 120), src: clip(i.src, 120) } })),
    ];
    col.record('tech.image_alt', 1 - (missing.length + weak.length * 0.5) / doc.images.length, `${doc.images.length} image(s) checked, ${missing.length} without alt text.`, issues);
  }

  // ---- tech.canonical
  if (c.purpose !== 'improve_existing' || !input.sourcePage) col.skip('tech.canonical', 'Only applies when improving an existing crawled page.');
  else {
    const sp = input.sourcePage;
    if (!sp.canonical) col.record('tech.canonical', 0.5, 'The existing page declares no canonical URL.', [{ title: 'Existing page has no canonical URL', description: 'Module 1 found no <link rel="canonical"> on the page being improved.', severity: 'low', location: { field: 'links' }, recommendation: 'Add a self-referencing canonical tag when the content is updated.', evidence: { pageUrl: sp.url } }]);
    else if (normalizeUrl(sp.canonical) !== normalizeUrl(sp.url)) col.fail('tech.canonical', 'Canonical points elsewhere.', [{ title: 'Canonical URL points to a different page', description: 'The existing page canonicalises to another URL, so improving this page may have no effect in search.', severity: 'medium', location: { field: 'links' }, recommendation: 'Confirm which URL should rank and fix the canonical before publishing changes.', evidence: { pageUrl: sp.url, canonical: sp.canonical }, requiresHumanReview: true }]);
    else col.pass('tech.canonical', 'Canonical points at the page itself.');
  }
}
