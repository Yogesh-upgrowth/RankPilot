import { z } from 'zod';

export const scanBody = z.object({
  /** a Search Console property exactly as listed, e.g. "sc-domain:example.com" or "https://www.example.com/" */
  siteUrl: z.string().trim().min(3).max(500),
  days: z.number().int().min(1).max(90).default(90),
  minImpressions: z.number().int().min(1).max(1_000_000).default(15),
  maxPages: z.number().int().min(1).max(100).default(60),
});
export type ScanBody = z.infer<typeof scanBody>;

export const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });

export type GapKind = 'description' | 'title' | 'answer_block';
export interface Gap {
  kind: GapKind;
  term: string;
  proposed: string | null;
  basis: string;
}
export type PageStatus = 'gap' | 'no_gap' | 'unreachable' | 'pending';
export interface ScanPage {
  url: string;
  impressions: number;
  clicks: number;
  ctr: number;
  position: number;
  status: PageStatus;
  gaps: Gap[];
  error: string | null;
}
export type ScanStatus = 'queued' | 'running' | 'completed' | 'failed';
