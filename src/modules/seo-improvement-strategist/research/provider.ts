import { researchRefSchema, type Recommendation, type ResearchRef, type ResearchSummary } from '../types';

/**
 * Source lookup for recommendations that depend on current facts. Kept separate from the recommendation engine so a provider can be
 * swapped later. This phase ships no live provider: with none configured, a recommendation that needs verification is flagged
 * "requires research" and nothing is looked up or claimed as verified.
 */
export interface ResearchProvider {
  readonly name: string;
  readonly configured: boolean;
  /** Returns sources for the question, preferring official documentation, original research and institutional sources. */
  lookup(question: string): Promise<ResearchRef[]>;
}

export class NoResearchProvider implements ResearchProvider {
  readonly name = 'none';
  readonly configured = false;
  async lookup(): Promise<ResearchRef[]> {
    return [];
  }
}

export const researchRuntime: { provider: ResearchProvider } = { provider: new NoResearchProvider() };

const MAX_LOOKUPS = 8;

/**
 * Attaches sources to the recommendations that asked for them. A source is kept only if it has a title, a valid URL, an access date
 * and the finding it supports; anything malformed is dropped rather than repaired, so a reference can never be made up here.
 */
export async function attachResearch(recs: Recommendation[], requested: boolean, provider: ResearchProvider = researchRuntime.provider, now = new Date()): Promise<ResearchSummary> {
  const needing = recs.filter((r) => r.requiresResearch);
  if (!requested) return { requested: false, provider: null, note: needing.length ? `${needing.length} recommendation${needing.length === 1 ? ' needs' : 's need'} verification against current sources; research was not requested, so none was done.` : 'No recommendation needed external verification.' };
  if (!provider.configured) return { requested: true, provider: null, note: `Research was requested but no research provider is configured. ${needing.length} recommendation${needing.length === 1 ? ' stays' : 's stay'} marked "requires research"; nothing was verified.` };
  let done = 0;
  for (const r of needing.slice(0, MAX_LOOKUPS)) {
    try {
      const found = await provider.lookup(r.researchNeeded ?? r.issue);
      const valid = found.map((f) => researchRefSchema.safeParse({ ...f, accessedAt: f.accessedAt || now.toISOString() })).filter((x) => x.success).map((x) => x.data!);
      if (valid.length) {
        r.research = valid.slice(0, 6);
        done += 1;
      }
    } catch {
      /* a failed lookup leaves the recommendation flagged, never verified */
    }
  }
  return { requested: true, provider: provider.name, note: `${done} of ${Math.min(needing.length, MAX_LOOKUPS)} lookups returned usable sources.${needing.length > MAX_LOOKUPS ? ` ${needing.length - MAX_LOOKUPS} further items were not looked up (cost limit).` : ''}` };
}
