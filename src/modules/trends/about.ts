import { terms } from '../expert/engine/demand';
import { ExpertPage, ExpertStudy } from '../expert/models';
import type { LeanDoc } from './models';
import { isTopicPhrase, PLACE, REAL_ESTATE } from './phrases';

/** What a website is about, as far as choosing and writing topics needs it. */
export interface SiteAbout {
  name: string | null;
  about: string | null;
  /** property in Gurgaon, for which RankPilot has its own lists and filters; also assumed until a site was studied */
  property: boolean;
  /** may a page of this site be about this phrase? */
  fits: (phrase: string) => boolean;
}

/** Answers a page without verified figures cannot give. */
const NEEDS_FIGURES = /\b(prices?|pricing|costs?|rates?|fees?|salary|tax|legal|laws?|loan|emi|cheap|discount|coupon|offers?)\b|[₹$€£]|\d{3,}/i;

export async function siteAbout(siteUrl: string): Promise<SiteAbout> {
  const profile = ((await ExpertStudy.findOne({ siteUrl }, { 'data.profile': 1 }).lean()) as LeanDoc | null)?.data?.profile as { name?: string; about?: string } | undefined;
  if (!profile) return { name: null, about: null, property: true, fits: isTopicPhrase };
  const pages = (await ExpertPage.find({ siteUrl }, { url: 1, name: 1 }).limit(3000).lean()) as LeanDoc[];
  const texts = pages.map((p) => `${p.name ?? ''} ${decodeURI(String(p.url).replace(/%(?![0-9a-f]{2})/gi, '')).replace(/^https?:\/\/[^/]+/, '').replace(/[-_/]+/g, ' ')}`);
  const local = texts.filter((t) => PLACE.test(t) && REAL_ESTATE.test(t)).length;
  const property = (pages.length > 0 && local / pages.length >= 0.2) || (PLACE.test(profile.about ?? '') && REAL_ESTATE.test(profile.about ?? ''));
  const own = new Set(texts.flatMap((t) => terms(t)));
  return {
    name: profile.name ?? null,
    about: profile.about ?? null,
    property,
    fits: property ? isTopicPhrase : (k) => k.trim().length >= 6 && k.length <= 90 && !NEEDS_FIGURES.test(k) && terms(k).some((w) => own.has(w)),
  };
}
