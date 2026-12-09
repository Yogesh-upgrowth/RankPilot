import { z } from 'zod';

const domain = z.string().trim().min(3).max(253);
const rank = { harmonicPos: z.number().int().positive().nullish(), harmonicVal: z.number().nullish(), prPos: z.number().int().positive().nullish(), prVal: z.number().nullish() };

export const settingsBody = z.object({ ours: z.array(domain).max(25).optional(), competitors: z.array(domain).max(25).optional() });
export const bingBody = z.object({ siteUrl: z.string().url().max(500), maxPages: z.number().int().min(1).max(50).optional(), detailPages: z.number().int().min(1).max(5).optional() });
export const csvBody = z.object({ target: domain, source: z.enum(['gsc', 'csv']).optional(), csv: z.string().min(1).max(900_000) });
export const ccBody = z.object({
  release: z.string().regex(/^[a-z0-9-]{3,80}$/),
  totalDomains: z.number().int().positive().nullish(),
  finalize: z.boolean().optional(),
  targets: z.array(z.object({ domain, rank: z.object(rank).nullish(), refDomains: z.array(z.object({ domain, ...rank })).max(20_000) })).min(1).max(30),
});
export const verifyBody = z.object({ target: domain.optional(), max: z.number().int().min(1).max(200).optional() });
const list = z.string().max(2000).optional().transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined));
export const summaryQuery = z.object({ domain });
export const gapQuery = z.object({ ours: domain.optional(), competitors: list, min: z.coerce.number().int().min(1).max(25).optional(), limit: z.coerce.number().int().min(1).max(1000).optional(), platforms: z.enum(['true', 'false']).optional().transform((v) => v === 'true') });
export const linksQuery = z.object({ target: domain, status: z.enum(['unverified', 'live', 'gone', 'error']).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });
