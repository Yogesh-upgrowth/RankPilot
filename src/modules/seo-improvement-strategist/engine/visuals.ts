import type { VisualGuidance } from '../types';
import { sectionsOf } from './content';
import { clip, oneLine, pageText, type Draft, type PageInput } from './util';

const GENERIC_ALT = /^(image|img|photo|picture|pic|banner|logo|icon|untitled|graphic|screenshot|thumbnail|dsc[_-]?\d+|img[_-]?\d+|\d+)$/i;
const FILE_LIKE = /\.(jpe?g|png|gif|webp|svg|avif)$/i;

const PROCESS = /\b(step[\s-]?\d|step[\s-]by[\s-]step|follow these steps|how to (?:set up|install|configure|create|apply|file|register|submit|connect|enable))\b/i;
const SOFTWARE = /\b(click|menu|settings|dashboard|button|tab|sign in|log in|login|toolbar|screen|app|navigate to)\b/i;
const COMPARE = /\b(vs\.?|versus|compared (?:to|with)|difference between|pros and cons|which is better|comparison)\b/i;

type ImageItem = PageInput['report']['extracted']['images']['items'][number];

/** Images whose alt is missing or describes nothing (the same test the per-page alt-text item uses). */
export function altProblemImages(r: PageInput['report']): ImageItem[] {
  return r.extracted.images.items.filter((i) => !i.src.startsWith('data:') && (!i.hasAltAttribute || (i.alt !== null && i.alt.trim() !== '' && (GENERIC_ALT.test(i.alt.trim()) || FILE_LIKE.test(i.alt.trim())))));
}

/** One image file across pages: absolute, without query or fragment. */
export function imageKey(src: string, pageUrl: string): string {
  try {
    const u = new URL(src, pageUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return src.split(/[?#]/)[0]!;
  }
}

/** The section of the page text that contains a character offset, or null when sections could not be located. */
function sectionAt(p: PageInput, index: number) {
  return sectionsOf(p.report).find((s) => index >= s.start && index < s.end) ?? null;
}

/**
 * Visual recommendations. A visual is proposed only where the page's own text shows a need: a step-by-step process (diagram or
 * screenshot), a comparison (table), or an image problem the audit measured (missing or unhelpful alt text). Nothing is proposed to
 * raise an image count, and no chart or figure is ever invented: a table or chart may only use numbers the page already states.
 */
export function visualRecommendations(p: PageInput): Draft[] {
  const r = p.report;
  const out: Draft[] = [];
  const text = pageText(r);
  const images = r.extracted.images;
  const words = r.extracted.mainContent.wordCount;
  const by = new Map(r.ruleResults.map((x) => [x.ruleId, x]));

  // ---- alt text that does not describe anything (the audit counts missing alt; this also catches useless alt)
  const unhelpful = images.items.filter((i) => i.hasAltAttribute && i.alt !== null && i.alt.trim() !== '' && (GENERIC_ALT.test(i.alt.trim()) || FILE_LIKE.test(i.alt.trim())));
  const missing = images.items.filter((i) => !i.hasAltAttribute);
  const alt = by.get('ONP-009');
  if (unhelpful.length || (alt && (alt.status === 'failed' || alt.status === 'warning') && !alt.synthetic)) {
    const sample = [...missing, ...unhelpful].slice(0, 4);
    out.push({
      pageUrl: p.url,
      title: `Write descriptive alt text for ${missing.length + unhelpful.length || 'the flagged'} image${missing.length + unhelpful.length === 1 ? '' : 's'}`,
      category: 'image_alt_text',
      issue: `${missing.length} image${missing.length === 1 ? ' has' : 's have'} no alt attribute and ${unhelpful.length} ${unhelpful.length === 1 ? 'has' : 'have'} alt text that describes nothing (such as "image" or a file name).`,
      evidence: { sourceRuleIds: alt ? ['ONP-009'] : [], observed: sample.map((i) => `${clip(i.src.split('?')[0]!, 70)}${i.alt ? ` (alt "${clip(i.alt, 30)}")` : ' (no alt)'}`).join('; ') || 'See the audit finding.', affectedSection: 'Images', quotes: [] },
      whyItMatters: "Google uses alt text and the surrounding text to understand an image, and it is how people using screen readers learn what an image shows.",
      recommendedAction: 'For each meaningful image, write alt text that says what the image shows in context, in one short phrase. Mark purely decorative images with an empty alt="".',
      guidance: { requiredPoints: ['Describe what is in the image, not "image of".', 'Do not stuff keywords.', 'Use alt="" for decoration.'], currentValue: sample[0]?.alt ?? null },
      impact: 'medium',
      effort: 'low',
      confidence: 0.9,
      developerAction: false,
      affectedComponent: 'img alt attributes',
      severity: alt?.severity ?? 'medium',
      ruleStatus: alt?.status === 'failed' ? 'failed' : alt ? 'warning' : 'opportunity',
      verification: { howToVerify: 'Re-run the audit: ONP-009 should pass and each listed image should have alt text that describes it.', reauditRules: ['ONP-009'] },
    });
  }

  // ---- a process explained in text alone
  const proc = PROCESS.exec(text);
  if (proc && images.total === 0) {
    const sec = sectionAt(p, proc.index);
    const where = sec ? `Within the section "${clip(sec.heading, 70)}"` : 'Beside the step-by-step instructions';
    const subject = sec?.heading ?? r.extracted.headings.items.find((h) => h.level === 1)?.text ?? r.overview.pageTitle ?? 'the process';
    const software = SOFTWARE.test(text);
    const visual: VisualGuidance = software
      ? { type: 'screenshot', suggestedLocation: where, purpose: 'Show the reader exactly where to click or what the screen looks like at the key steps, which text alone cannot do.', description: `Annotated screenshots of the main steps in "${clip(subject, 80)}", cropped to the relevant part of the screen.`, caption: `Key steps in ${clip(subject, 80)}`, altText: `Screenshot showing a step in ${clip(subject, 90)}`, origin: 'screenshot', requiredSource: 'Take the screenshots yourself from the current version of the product.' }
      : { type: 'diagram', suggestedLocation: where, purpose: 'Show the order and relationship of the steps at a glance before the reader works through the text.', description: `A simple numbered flow of the steps described under "${clip(subject, 80)}", using only the steps the page already states.`, caption: `The steps in ${clip(subject, 80)}`, altText: `Diagram of the steps in ${clip(subject, 100)}`, origin: 'diagram', requiredSource: null };
    out.push({
      pageUrl: p.url,
      title: software ? `Add screenshots to the steps in "${clip(subject, 60)}"` : `Add a diagram of the steps in "${clip(subject, 60)}"`,
      category: software ? 'image_addition' : 'diagram_addition',
      issue: 'The page explains a step-by-step process in text only, and has no image anywhere on the page.',
      evidence: { sourceRuleIds: [], observed: `Process wording found ("${clip(oneLine(proc[0]), 60)}"); images on the page: 0.`, affectedSection: sec?.heading ?? null, quotes: [clip(oneLine(proc[0]), 100)] },
      whyItMatters: 'Readers follow a procedure faster when they can see it. This is a usability reason; adding an image is not a ranking guarantee.',
      recommendedAction: software ? 'Add annotated screenshots at the steps where a reader could get lost, and give each a caption and alt text.' : 'Add one simple diagram showing the steps in order, with a caption and alt text.',
      guidance: { visual, suggestedPosition: where, requiredPoints: ['Use only steps and facts the page already states.', 'Add a caption and alt text.'] },
      impact: 'medium',
      effort: 'medium',
      confidence: 0.6,
      developerAction: false,
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'The section should contain the visual with a caption and descriptive alt text.', expectedTextPresent: [visual.caption] },
    });
  }

  // ---- a comparison written as prose
  const cmp = COMPARE.exec(text);
  if (cmp && !/<table/i.test(text) && words >= 200) {
    const sec = sectionAt(p, cmp.index);
    const subject = sec?.heading ?? r.extracted.headings.items.find((h) => h.level === 1)?.text ?? 'the comparison';
    const visual: VisualGuidance = { type: 'table', suggestedLocation: sec ? `Within the section "${clip(sec.heading, 70)}"` : 'Where the comparison is first made', purpose: 'Let the reader compare the options on the same points side by side.', description: 'A table with one column per option and one row per point the page already compares, using only figures and facts stated on the page.', caption: `Comparison: ${clip(subject, 80)}`, altText: `Table comparing the options discussed in ${clip(subject, 90)}`, origin: 'original', requiredSource: null };
    out.push({
      pageUrl: p.url,
      title: `Present the comparison in "${clip(subject, 60)}" as a table`,
      category: 'table_addition',
      issue: `The page compares options ("${clip(oneLine(cmp[0]), 40)}") in running text, which makes the points hard to compare.`,
      evidence: { sourceRuleIds: [], observed: `Comparison wording found: "${clip(oneLine(cmp[0]), 60)}".`, affectedSection: sec?.heading ?? null, quotes: [clip(oneLine(cmp[0]), 100)] },
      whyItMatters: 'A table lets a reader scan the same attributes across options, and gives search systems a clean structure to read.',
      recommendedAction: 'Add a simple HTML table of the points the text already compares. Keep every value traceable to what the page states or to a source you cite.',
      guidance: { visual, requiredPoints: ['One row per compared point, one column per option.', 'Do not add figures that are not in the text or a cited source.'] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.55,
      developerAction: false,
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'The page should contain an HTML table covering the compared points.', expectedTextPresent: [] },
    });
  }

  // ---- too many images for the amount of text
  if (images.total >= 15 && words > 0 && words / images.total < 60) {
    out.push({
      pageUrl: p.url,
      title: `Review ${images.total} images against ${words} words of text`,
      category: 'user_experience',
      issue: `The page has ${images.total} images for ${words} words, about one image per ${Math.round(words / images.total)} words, so the images may be decoration rather than explanation.`,
      evidence: { sourceRuleIds: [], observed: `${images.total} images, ${words} words of main content.`, affectedSection: 'Images', quotes: [] },
      whyItMatters: 'Images that do not support the nearby text slow the page and distract the reader.',
      recommendedAction: 'Check each image: keep those that explain something, remove or replace those that only decorate, and lazy-load the rest.',
      guidance: { requiredPoints: ['Keep an image only if it explains or shows something relevant.'] },
      impact: 'low',
      effort: 'medium',
      confidence: 0.5,
      developerAction: false,
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'Each remaining image should have a clear purpose in its section.' },
    });
  }
  return out;
}
