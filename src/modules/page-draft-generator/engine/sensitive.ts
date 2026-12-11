import { reviewClaims } from '../../content-intel/engine/claims';

/** True when the text states a price, RERA number or status, distance, return or possession date. */
export const touchesSensitive = (text: string | null | undefined): boolean => !!text && reviewClaims(text).requiresApproval;

/**
 * Splits drafted changes into those that can go on and those that state or alter a sensitive claim. A change is left
 * out when its new text, or the text it replaces, holds such a claim: RankPilot never writes or rewrites those.
 */
export function splitSensitive<T extends { before: string | null; after: string }>(items: T[]): { kept: T[]; left: T[] } {
  const kept: T[] = [];
  const left: T[] = [];
  for (const c of items) (touchesSensitive(c.after) || touchesSensitive(c.before) ? left : kept).push(c);
  return { kept, left };
}
