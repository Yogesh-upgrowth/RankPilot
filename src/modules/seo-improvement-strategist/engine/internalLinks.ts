import type { LinkSuggestion } from '../types';
import { clip, oneLine, pageText, sentences, type Draft, type PageInput } from './util';

const WEAK_ANCHOR = /^(click here|here|read more|learn more|more|this|link|this link|view|view more|details|continue|see more|know more|go|visit)$/i;
const TOO_GENERIC = new Set(['home', 'blog', 'about', 'about us', 'contact', 'contact us', 'services', 'products', 'login', 'sign in', 'sign up', 'faq', 'news', 'menu']);

const key = (u: string): string => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '') || '/'}`;
  } catch {
    return u;
  }
};

/** The phrase that names a page: its main heading, or its title before a brand separator. Too generic or too long to match is dropped. */
export function topicPhrase(p: PageInput): string | null {
  const h1 = p.report.extracted.headings.items.find((h) => h.level === 1)?.text;
  const t = p.report.extracted.seo.title;
  const raw = oneLine(h1 ?? (t ? t.split(/\s+[|–—-]\s+/)[0]! : ''));
  const wordsN = raw.split(/\s+/).filter(Boolean).length;
  if (!raw || wordsN > 7 || raw.length < 8 || TOO_GENERIC.has(raw.toLowerCase())) return null;
  return raw;
}

/** The first exact (case-insensitive, whole-word) occurrence of a phrase in text, as it is written there, with its sentence. */
function find(text: string, phrase: string): { anchor: string; context: string } | null {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?<![\\w])${esc}(?![\\w])`, 'i').exec(text);
  if (!m) return null;
  const ctx = sentences(text).find((s) => s.toLowerCase().includes(m[0].toLowerCase())) ?? oneLine(text.slice(Math.max(0, m.index - 80), m.index + m[0].length + 80));
  return { anchor: m[0], context: clip(ctx, 380) };
}

const linksTo = (from: PageInput, to: PageInput) => {
  const target = key(to.url);
  const finalTarget = key(to.report.overview.finalUrl);
  return from.report.extracted.links.items.some((l) => {
    if (!l.isInternal) return false;
    try {
      const k = key(new URL(l.href, from.url).toString());
      return k === target || k === finalTarget;
    } catch {
      return false;
    }
  });
};

/**
 * Internal-link suggestions built only from the audited pages. A link is suggested from page A to page B only when A's own text
 * already contains B's topic phrase verbatim and A does not link to B; the anchor is that phrase as A writes it and the context
 * is the sentence it sits in. Every URL named is a page that was audited (so it exists and answered). With no peer pages the
 * engine cannot name any, and says so instead of guessing.
 */
export function internalLinkRecommendations(p: PageInput, peers: PageInput[]): Draft[] {
  const r = p.report;
  const out: Draft[] = [];
  const by = new Map(r.ruleResults.map((x) => [x.ruleId, x]));
  const others = peers.filter((q) => q.url !== p.url && key(q.url) !== key(p.url) && q.report.overview.httpStatus < 400);
  const text = pageText(r);

  // ---- no internal links at all
  const none = by.get('LNK-001');
  if (none && (none.status === 'failed' || none.status === 'warning') && !none.synthetic) {
    out.push({
      pageUrl: p.url,
      title: 'Link this page to related pages on the site',
      category: 'internal_linking',
      issue: clip(none.reason, 690),
      evidence: { sourceRuleIds: ['LNK-001'], observed: `Internal links found: ${r.extracted.links.internal}. ${others.length ? `${others.length} other audited pages could be linked.` : 'No other pages were audited, so no specific destinations can be named.'}`, affectedSection: 'Links', quotes: [] },
      whyItMatters: 'Internal links are how Google discovers related pages and how readers move to the next thing they need.',
      recommendedAction: 'Add contextual links, inside the text, to the pages a reader would want next. Use anchor text that describes the destination.',
      guidance: { requiredPoints: ['Link from the sentence where the topic comes up.', 'Use descriptive anchor text.'] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.8,
      developerAction: false,
      severity: none.severity,
      ruleStatus: none.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: LNK-001 should pass.', reauditRules: ['LNK-001'] },
    });
  }

  // ---- links out: this page already names another audited page's topic but does not link to it
  const outbound: LinkSuggestion[] = [];
  for (const q of others) {
    const phrase = topicPhrase(q);
    if (!phrase || linksTo(p, q)) continue;
    const hit = find(text, phrase);
    if (hit) outbound.push({ sourceUrl: p.url, destinationUrl: q.url, anchorText: clip(hit.anchor, 150), insertionContext: hit.context, reason: `This page already mentions "${clip(phrase, 70)}", the subject of ${q.url}, without linking to it.` });
  }
  if (outbound.length) {
    out.push({
      pageUrl: p.url,
      title: `Link ${Math.min(outbound.length, 5)} phrase${outbound.length === 1 ? '' : 's'} in this page to the pages they describe`,
      category: 'internal_linking',
      issue: `The text already names the subject of ${outbound.length} other audited page${outbound.length === 1 ? '' : 's'} but does not link to ${outbound.length === 1 ? 'it' : 'them'}.`,
      evidence: { sourceRuleIds: [], observed: outbound.slice(0, 5).map((l) => `"${l.anchorText}" → ${l.destinationUrl}`).join('; '), affectedSection: 'Main content', quotes: outbound.slice(0, 3).map((l) => clip(l.anchorText, 100)) },
      whyItMatters: 'A reader who meets a topic mid-page often wants the full page on it, and the link tells Google those pages are related.',
      recommendedAction: 'Turn the phrases below into links to the named pages. Link only where it helps the reader, not every occurrence.',
      guidance: { links: outbound.slice(0, 5), requiredPoints: ['Link the first natural mention only.'] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.7,
      developerAction: false,
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'The page should link to each listed destination from the quoted phrase.', expectedTextPresent: outbound.slice(0, 3).map((l) => l.anchorText) },
    });
  }

  // ---- links in: other audited pages name this page's topic but do not link here
  const me = topicPhrase(p);
  if (me) {
    const inbound: LinkSuggestion[] = [];
    for (const q of others) {
      if (linksTo(q, p)) continue;
      const hit = find(pageText(q.report), me);
      if (hit) inbound.push({ sourceUrl: q.url, destinationUrl: p.url, anchorText: clip(hit.anchor, 150), insertionContext: hit.context, reason: `${q.url} already mentions "${clip(me, 70)}" without linking to this page.` });
    }
    if (inbound.length) {
      out.push({
        pageUrl: p.url,
        title: `Get ${Math.min(inbound.length, 5)} related page${inbound.length === 1 ? '' : 's'} to link here`,
        category: 'internal_linking',
        issue: `${inbound.length} other audited page${inbound.length === 1 ? ' mentions' : 's mention'} this page's subject without linking to it.`,
        evidence: { sourceRuleIds: [], observed: inbound.slice(0, 5).map((l) => `${l.sourceUrl} ("${l.anchorText}")`).join('; '), affectedSection: null, quotes: [] },
        whyItMatters: "Pages that other pages on the site link to are easier for Google to find and are treated as more important within the site.",
        recommendedAction: 'On each source page, link the quoted phrase to this page.',
        guidance: { links: inbound.slice(0, 5), requiredPoints: ['Use the quoted phrase as the anchor.'] },
        impact: 'medium',
        effort: 'low',
        confidence: 0.7,
        developerAction: false,
        severity: 'low',
        ruleStatus: 'opportunity',
        verification: { howToVerify: 'Each listed source page should link to this URL from the quoted phrase.' },
      });
    }
  }

  // ---- vague anchors (LNK-002), with a better anchor where the destination is an audited page
  const vague = r.extracted.links.items.filter((l) => l.isInternal && WEAK_ANCHOR.test(oneLine(l.anchorText)));
  const lnk2 = by.get('LNK-002');
  if (vague.length || (lnk2 && (lnk2.status === 'failed' || lnk2.status === 'warning') && !lnk2.synthetic)) {
    const fixes: LinkSuggestion[] = [];
    for (const l of vague) {
      let dest: PageInput | undefined;
      try {
        const k = key(new URL(l.href, p.url).toString());
        dest = others.find((q) => key(q.url) === k || key(q.report.overview.finalUrl) === k);
      } catch {
        /* skip a malformed href */
      }
      const phrase = dest ? topicPhrase(dest) : null;
      if (dest && phrase) fixes.push({ sourceUrl: p.url, destinationUrl: dest.url, anchorText: clip(phrase, 150), insertionContext: `Replace the link text "${clip(l.anchorText, 40)}".`, reason: `"${clip(l.anchorText, 40)}" says nothing about ${dest.url}; its own heading is "${clip(phrase, 70)}".` });
    }
    out.push({
      pageUrl: p.url,
      title: 'Replace vague link text with text that describes the destination',
      category: 'internal_linking',
      issue: lnk2 ? clip(lnk2.reason, 690) : `${vague.length} internal link${vague.length === 1 ? ' uses' : 's use'} text such as "${clip(vague[0]!.anchorText, 30)}".`,
      evidence: { sourceRuleIds: lnk2 ? ['LNK-002'] : [], observed: vague.slice(0, 5).map((l) => `"${clip(l.anchorText, 30)}" → ${clip(l.href, 80)}`).join('; ') || clip(lnk2?.reason ?? '', 300), affectedSection: 'Links', quotes: vague.slice(0, 3).map((l) => clip(l.anchorText, 60)) },
      whyItMatters: "Google uses link text to understand what the destination is about, and descriptive text also helps readers decide whether to click.",
      recommendedAction: 'Rewrite each such link so the text names the destination. Suggestions are given where the destination page was audited.',
      guidance: { links: fixes.slice(0, 8), requiredPoints: ['Describe the destination in a few words.', 'Avoid "click here" and "read more".'] },
      impact: 'low',
      effort: 'low',
      confidence: 0.85,
      developerAction: false,
      severity: lnk2?.severity ?? 'low',
      ruleStatus: lnk2 ? (lnk2.status === 'failed' ? 'failed' : 'warning') : 'opportunity',
      verification: { howToVerify: 'Re-run the audit: LNK-002 should pass.', reauditRules: ['LNK-002'] },
    });
  }
  return out;
}
