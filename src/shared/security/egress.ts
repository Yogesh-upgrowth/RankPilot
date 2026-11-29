import mongoose, { Schema, type Model } from 'mongoose';
import { config } from '../../config';
import { AppError } from '../errors';
import { logger } from '../logger';

/**
 * The single exit for data sent to an AI provider. Every prompt passes through `prepareEgress` (called by the provider
 * base class), which
 *   1. refuses outright when the data policy turns AI off (AI_EGRESS=off),
 *   2. removes credentials, e-mail addresses, phone numbers and Search Console figures from the text, and
 *   3. records one ledger row per call with metadata only (task, provider, model, size, what was removed).
 * Nothing else in RankPilot talks to an AI provider directly.
 */

export interface Redactions {
  secrets: number;
  emails: number;
  phones: number;
  searchData: number;
}

type Rule = { kind: keyof Redactions; re: RegExp; replace: string | ((m: string, ...a: string[]) => string) };

const RULES: Rule[] = [
  // credentials first, so nothing below can split them
  { kind: 'secrets', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, replace: '[redacted key]' },
  { kind: 'secrets', re: /\b(mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis):\/\/[^\s:@/]+:[^\s@/]+@/gi, replace: '$1://[redacted]@' },
  { kind: 'secrets', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: '[redacted token]' },
  { kind: 'secrets', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gsk_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abpr]-[A-Za-z0-9-]{10,})\b/g, replace: '[redacted token]' },
  { kind: 'secrets', re: /\b(api[_-]?key|authorization|bearer|token|secret|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{8,}["']?/gi, replace: '$1: [redacted]' },
  { kind: 'secrets', re: /([?&](?:key|api_key|apikey|token|access_token|sig|signature)=)[^&\s"']+/gi, replace: '$1[redacted]' },
  { kind: 'emails', re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replace: '[email]' },
  // 10 to 13 digits written as a phone number (spaces, dashes, brackets, a leading +); not prices (commas) or decimals
  {
    kind: 'phones',
    // commas and dots are not part of the pattern, so the parts of a price like 1,25,00,000 are each too short to match
    re: /(?<![\w.,/])\+?\d[\d\s()-]{8,18}\d(?![\w/])/g,
    replace: (m: string) => {
      const digits = m.replace(/\D/g, '').length;
      return digits >= 10 && digits <= 13 ? '[phone]' : m;
    },
  },
  // Search Console numbers that recommendations quote (private business data)
  { kind: 'searchData', re: /\b\d[\d,]*(?:\.\d+)?\s+(impressions?|clicks?)\b/gi, replace: '[n] $1' },
  { kind: 'searchData', re: /\b(average\s+position|position)\s+\d+(?:\.\d+)?/gi, replace: '$1 [n]' },
  { kind: 'searchData', re: /\b(CTR\s*(?:of\s*)?)\d+(?:\.\d+)?\s*%/gi, replace: '$1[n]%' },
  { kind: 'searchData', re: /\b\d+(?:\.\d+)?\s*%\s*(CTR|click[- ]through)/gi, replace: '[n]% $1' },
];

/** Each rule with a non-global copy of its pattern, used to expand `$1` in string replacements. */
const COMPILED = RULES.map((r) => ({ ...r, single: new RegExp(r.re.source, r.re.flags.replace('g', '')) }));

export function scrubOutbound(text: string): { text: string; redactions: Redactions } {
  const redactions: Redactions = { secrets: 0, emails: 0, phones: 0, searchData: 0 };
  let out = text;
  for (const r of COMPILED) {
    out = out.replace(r.re, (...args: any[]) => {
      const m = args[0] as string;
      const next = typeof r.replace === 'function' ? r.replace(m, ...args.slice(1)) : m.replace(r.single, r.replace);
      if (next !== m) redactions[r.kind] += 1;
      return next;
    });
  }
  return { text: out, redactions };
}

/** Throws when the data policy forbids sending anything to an AI provider. */
export function assertAiAllowed(task: string): void {
  if (!config.privacy.aiEgress) throw new AppError(403, 'AI_EGRESS_OFF', `AI is turned off by this server's data policy (AI_EGRESS=off), so "${task}" was not sent anywhere.`);
}

// ------------------------------------------------------------------------------------------------------------ ledger
const ledgerSchema = new Schema(
  {
    at: { type: Date, default: () => new Date(), index: true },
    provider: { type: String, required: true },
    model: { type: String, default: null },
    task: { type: String, required: true },
    /** the page or repository the prompt was about (your own address), never the prompt itself */
    subject: { type: String, default: null },
    chars: { type: Number, required: true },
    redactions: { type: Schema.Types.Mixed, default: {} },
    expiresAt: { type: Date, default: null },
  },
  { versionKey: false },
);
ledgerSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AiEgressLog: Model<any> = mongoose.models.AiEgressLog ?? mongoose.model('AiEgressLog', ledgerSchema, 'ai_egress_log');

export interface EgressRecord {
  provider: string;
  model: string | null;
  task: string;
  subject?: string | null;
  chars: number;
  redactions: Redactions;
}

/** Best effort: a ledger failure never blocks the call, and nothing is written when the database is not connected. */
export function recordEgress(r: EgressRecord): void {
  if (mongoose.connection.readyState !== 1) return;
  const days = config.privacy.egressLogDays;
  AiEgressLog.create({ ...r, at: new Date(), expiresAt: days > 0 ? new Date(Date.now() + days * 86_400_000) : null }).catch((err) => logger.warn({ err: (err as Error).message }, 'AI egress ledger write failed'));
}

/** Totals for the status page. */
export async function egressSummary(days = 7): Promise<{ days: number; calls: number; chars: number; byTask: Record<string, number>; redactions: Redactions; last: Date | null }> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = (await AiEgressLog.find({ at: { $gte: since } }, { task: 1, chars: 1, redactions: 1, at: 1 }).sort({ at: -1 }).limit(5000).lean()) as unknown as Array<{ task: string; chars: number; redactions: Partial<Redactions>; at: Date }>;
  const red: Redactions = { secrets: 0, emails: 0, phones: 0, searchData: 0 };
  const byTask: Record<string, number> = {};
  let chars = 0;
  for (const r of rows) {
    chars += r.chars;
    byTask[r.task] = (byTask[r.task] ?? 0) + 1;
    for (const k of Object.keys(red) as (keyof Redactions)[]) red[k] += r.redactions?.[k] ?? 0;
  }
  return { days, calls: rows.length, chars, byTask, redactions: red, last: rows[0]?.at ?? null };
}
