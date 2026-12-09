import type { SeoAuditReport } from '../../seo-auditor/types';
import type { Guidance, Level, Priority, RecCategory, Recommendation } from '../types';

export interface PageInput {
  auditId: string;
  url: string;
  report: SeoAuditReport;
}

/** A recommendation before the engine numbers it and fills defaults. */
export type Draft = Omit<Recommendation, 'id' | 'status' | 'priority' | 'priorityReason' | 'guidance' | 'verification' | 'research' | 'requiresResearch' | 'researchNeeded' | 'affectedComponent' | 'affectedUrls' | 'scope' | 'origin'> &
  Partial<Pick<Recommendation, 'affectedComponent' | 'affectedUrls' | 'scope' | 'origin' | 'requiresResearch' | 'researchNeeded'>> & {
    guidance?: Partial<Guidance>;
    verification?: Partial<Recommendation['verification']> & { howToVerify: string };
    /** inputs to our own prioritisation */
    severity: 'critical' | 'high' | 'medium' | 'low' | 'informational';
    ruleStatus: 'failed' | 'warning' | 'opportunity';
    pages?: number;
    blocksIndexing?: boolean;
    /** a priority set from other evidence (the competitor comparison), with its reason; never critical */
    priorityOverride?: { priority: Exclude<Priority, 'critical'>; reason: string };
  };

const SEVERITY_POINTS = { critical: 4, high: 3, medium: 2, low: 1, informational: 0.3 } as const;

/**
 * Our own business priority, separate from Google's severity: a failed rule counts fully, a warning 60%, a pure opportunity
 * (no rule failed) 40%. A change affecting many pages counts for more, and an indexing blocker is always critical. Returns the
 * reason in words so a reader can disagree with it.
 */
export function prioritize(d: Pick<Draft, 'severity' | 'ruleStatus' | 'impact'> & { pages?: number; blocksIndexing?: boolean }): { priority: Priority; reason: string } {
  if (d.blocksIndexing) return { priority: 'critical', reason: 'It stops Google indexing the page as itself, so nothing else about the page can help until it is fixed.' };
  const weight = d.ruleStatus === 'failed' ? 1 : d.ruleStatus === 'warning' ? 0.6 : 0.4;
  const spread = d.pages && d.pages > 1 ? Math.min(1.5, 1 + Math.log10(d.pages) * 0.5) : 1;
  const impactBoost = d.impact === 'high' ? 1.15 : d.impact === 'low' ? 0.8 : 1;
  const points = SEVERITY_POINTS[d.severity] * weight * spread * impactBoost;
  const how = `${d.ruleStatus === 'failed' ? 'a failed' : d.ruleStatus === 'warning' ? 'a warned' : 'an opportunity (nothing failed)'} ${d.severity}-severity check${d.pages && d.pages > 1 ? ` affecting ${d.pages} pages` : ''}, expected impact ${d.impact}`;
  // critical is reserved for indexing blockers and failed critical checks
  if (d.severity === 'critical' && d.ruleStatus === 'failed') return { priority: 'critical', reason: `Based on ${how}: a critical check failed.` };
  if (points >= 2.6) return { priority: 'high', reason: `Based on ${how}.` };
  if (points >= 1.2) return { priority: 'medium', reason: `Based on ${how}.` };
  if (points >= 0.55) return { priority: 'low', reason: `Based on ${how}.` };
  return { priority: 'optional', reason: `Based on ${how}; worth doing only if time allows.` };
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
export const norm = (s: string) => oneLine(s).toLowerCase();

/** Sentences of a text, in order (a coarse split; used only to quote context that really exists on the page). */
export function sentences(text: string): string[] {
  return oneLine(text)
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
}

export const pageText = (r: SeoAuditReport) => r.extracted.mainContent.text ?? '';

export function levelFromEffort(e: 'low' | 'medium' | 'high'): Level {
  return e;
}

export type { Level, RecCategory };
