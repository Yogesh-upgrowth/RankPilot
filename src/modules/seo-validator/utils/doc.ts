import type { IssueLocation } from '../types';
import type { ValidationInput } from '../types/context';
import { wordCount } from '../../content-generation/utils/text';

export interface Segment {
  key: string;
  label: string;
  text: string;
  location: IssueLocation;
}

export interface MdLink {
  anchor: string;
  url: string;
  segment: Segment;
  /** Sentence (or surrounding text) the link sits in. */
  context: string;
}
export interface MdImage {
  alt: string;
  src: string;
  segment: Segment;
}
export interface MdHeading {
  level: number;
  text: string;
  segment: Segment;
}

export interface ParsedDoc {
  segments: Segment[];
  /** Introduction, sections (heading + text), conclusion and FAQs as one plain string. */
  fullText: string;
  /** Same, with Markdown syntax removed. */
  plainText: string;
  words: number;
  headings: { level: number; text: string; sectionId: string | null }[];
  bodyHeadings: MdHeading[];
  links: MdLink[];
  images: MdImage[];
  sentences: { text: string; segment: Segment }[];
  paragraphs: { text: string; words: number; segment: Segment }[];
}

const MD_LINK = /(?<!!)\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g;
const MD_IMG = /!\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g;
const HTML_IMG = /<img\b[^>]*>/gi;
const MD_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/gm;

export const stripMarkdown = (s: string): string =>
  s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(MD_IMG, ' $1 ')
    .replace(MD_LINK, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__|\*|_|`)/g, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[ \t]+/g, ' ');

export const splitSentences = (s: string): string[] =>
  s
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])|\n{2,}/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);

export function segmentsOf(input: ValidationInput): Segment[] {
  const c = input.content;
  const out: Segment[] = [];
  if (c.introduction.trim()) out.push({ key: 'introduction', label: 'Introduction', text: c.introduction, location: { field: 'introduction' } });
  for (const s of c.sections) out.push({ key: `section:${s.id}`, label: s.heading, text: s.content, location: { field: 'section', sectionId: s.id, heading: s.heading } });
  if (c.conclusion.trim()) out.push({ key: 'conclusion', label: 'Conclusion', text: c.conclusion, location: { field: 'conclusion' } });
  c.faqs.forEach((f, i) => out.push({ key: `faq:${i}`, label: f.question, text: `${f.question}\n${f.answer}`, location: { field: 'faq', sectionId: f.id ?? null, heading: f.question } }));
  return out;
}

export function parseDoc(input: ValidationInput): ParsedDoc {
  const segments = segmentsOf(input);
  const links: MdLink[] = [];
  const images: MdImage[] = [];
  const bodyHeadings: MdHeading[] = [];
  const sentences: ParsedDoc['sentences'] = [];
  const paragraphs: ParsedDoc['paragraphs'] = [];
  for (const seg of segments) {
    for (const m of seg.text.matchAll(MD_LINK)) {
      const idx = m.index ?? 0;
      const around = seg.text.slice(Math.max(0, idx - 140), idx + m[0].length + 140);
      links.push({ anchor: m[1].trim(), url: m[2].trim(), segment: seg, context: stripMarkdown(around) });
    }
    for (const m of seg.text.matchAll(MD_IMG)) images.push({ alt: m[1].trim(), src: m[2].trim(), segment: seg });
    for (const m of seg.text.matchAll(HTML_IMG)) {
      const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
      const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
      images.push({ alt: (alt?.[1] ?? alt?.[2] ?? '').trim(), src: src?.[1] ?? src?.[2] ?? '', segment: seg });
    }
    for (const m of seg.text.matchAll(MD_HEADING)) bodyHeadings.push({ level: m[1].length, text: m[2].trim(), segment: seg });
    const plain = stripMarkdown(seg.text);
    for (const p of plain.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)) paragraphs.push({ text: p, words: wordCount(p), segment: seg });
    for (const t of splitSentences(plain)) sentences.push({ text: t, segment: seg });
  }
  const c = input.content;
  const fullText = [c.introduction, ...c.sections.map((s) => `${s.heading}\n${s.content}`), c.conclusion, ...c.faqs.map((f) => `${f.question}\n${f.answer}`)].join('\n\n');
  const plainText = stripMarkdown(fullText);
  return {
    segments,
    fullText,
    plainText,
    words: wordCount(plainText),
    headings: c.sections.map((s) => ({ level: s.level, text: s.heading, sectionId: s.id })),
    bodyHeadings,
    links,
    images,
    sentences,
    paragraphs,
  };
}

/** Hostname without a leading www., or null when the URL cannot be parsed. */
export const hostOf = (u: string): string | null => {
  try {
    return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
};
