import { genericAdapter } from './generic';
import { homzrealtorAdapter } from './homzrealtor';
import type { SiteAdapter } from './types';

const ADAPTERS: SiteAdapter[] = [homzrealtorAdapter];

/** The adapter for a Search Console property (or a URL of it); the generic one when no adapter knows the site. */
export function adapterFor(siteUrl: string): SiteAdapter {
  return ADAPTERS.find((a) => a.matches(siteUrl)) ?? genericAdapter;
}

export type { SiteAdapter } from './types';
