import { config } from '../../../config';
import type { PageSpeedEvidence } from '../types';

const PSI_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

type Metric = { percentile?: number; category?: string } | undefined;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Core Web Vitals from the PageSpeed Insights API (a Google-supported source).
 *  - "field" = real-user data from the Chrome UX Report, present only for pages/origins with enough traffic.
 *  - "lab"   = a Lighthouse simulation. It is reported separately and is NEVER used to claim real-user performance.
 * Any failure yields available:false with a reason. Nothing is estimated or invented.
 * The API key (optional) is sent as a query parameter and is never logged or stored.
 */
export async function fetchPageSpeed(pageUrl: string, enabled: boolean, fetchImpl: typeof fetch = fetch): Promise<PageSpeedEvidence> {
  if (!enabled) return { available: false, reason: 'PageSpeed Insights was not requested (AUDIT_PSI_ENABLED is off and the audit did not ask for it).' };
  const strategy = 'mobile' as const;
  const params = new URLSearchParams({ url: pageUrl, strategy, category: 'performance' });
  if (config.audit.psiApiKey) params.set('key', config.audit.psiApiKey);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.audit.psiTimeoutMs);
  try {
    const res = await fetchImpl(`${PSI_ENDPOINT}?${params.toString()}`, { signal: ctrl.signal, headers: { accept: 'application/json' } });
    if (!res.ok) {
      const reason = res.status === 429 ? 'The PageSpeed Insights API quota was exceeded (HTTP 429). Add PAGESPEED_API_KEY or retry later.' : `The PageSpeed Insights API returned HTTP ${res.status}.`;
      return { available: false, reason };
    }
    const json = (await res.json()) as any;
    const le = json?.loadingExperience;
    const m = le?.metrics as Record<string, Metric> | undefined;
    const lcp = num(m?.LARGEST_CONTENTFUL_PAINT_MS?.percentile);
    const inp = num(m?.INTERACTION_TO_NEXT_PAINT?.percentile);
    const clsRaw = num(m?.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile);
    const hasField = lcp !== null || inp !== null || clsRaw !== null;
    const audits = json?.lighthouseResult?.audits ?? {};
    return {
      available: true,
      fetchedAt: new Date().toISOString(),
      strategy,
      field: hasField
        ? { available: true, overallCategory: typeof le?.overall_category === 'string' ? le.overall_category : null, lcpMs: lcp, inpMs: inp, cls: clsRaw === null ? null : clsRaw / 100 }
        : { available: false, note: 'No real-user (field) data exists for this page; Chrome UX Report needs enough traffic.' },
      lab: {
        performanceScore: num(json?.lighthouseResult?.categories?.performance?.score),
        lcpMs: num(audits['largest-contentful-paint']?.numericValue),
        cls: num(audits['cumulative-layout-shift']?.numericValue),
        tbtMs: num(audits['total-blocking-time']?.numericValue),
      },
    };
  } catch (err) {
    const aborted = (err as Error).name === 'AbortError';
    return { available: false, reason: aborted ? 'The PageSpeed Insights request timed out.' : 'The PageSpeed Insights request failed.' };
  } finally {
    clearTimeout(timer);
  }
}
