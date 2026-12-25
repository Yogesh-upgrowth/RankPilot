import { InventoryPage } from '../url-inventory/models';
import type { LeanDoc } from '../url-inventory/models';

/**
 * The website's address as visitors see it, without a trailing slash. A domain property (sc-domain:example.com) does not
 * say whether the site uses www, so the most viewed page Search Console knows decides.
 */
export async function siteOrigin(siteUrl: string): Promise<string> {
  if (/^https?:\/\//i.test(siteUrl)) return new URL(siteUrl).origin;
  const host = siteUrl.replace(/^sc-domain:/i, '').toLowerCase();
  const top = (await InventoryPage.findOne({ siteUrl, missingSince: null }, { url: 1 }).sort({ impressions: -1 }).lean()) as LeanDoc | null;
  try {
    return top ? new URL(top.url).origin : `https://${host}`;
  } catch {
    return `https://${host}`;
  }
}
