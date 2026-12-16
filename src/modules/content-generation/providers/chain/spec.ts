import { config } from '../../../../config';
import type { LLMTask } from '../interfaces';

/**
 * The free AI chain: an ordered list of services, best first. When one hits a limit (per minute, per day, credits used
 * up) the next one answers, down to the last. Models come only from AI_CHAIN_BRAIN / AI_CHAIN_WRITER, never from code.
 */
export const BRANDS = ['anthropic', 'groq', 'gemini', 'openrouter', 'ollama', 'openai'] as const;
export type Brand = (typeof BRANDS)[number];
export type Role = 'brain' | 'writer';

export interface ChainEntry {
  brand: Brand;
  model: string;
  /** brand:model, the key for cooldowns and usage (a further Groq key adds #2, #3 ...) */
  id: string;
  /** which of the Groq keys this entry uses (0 = the first) */
  keyIndex?: number;
}

/** One entry per Groq key, in order: when the first key hits its limit the next one answers. */
export function expandGroq(e: ChainEntry): ChainEntry[] {
  if (e.brand !== 'groq') return [e];
  const n = Math.max(1, config.content.groq.keys.length);
  return Array.from({ length: n }, (_, i) => (i === 0 ? { ...e, keyIndex: 0 } : { ...e, keyIndex: i, id: `${e.id}#${i + 1}` }));
}

/** "groq:openai/gpt-oss-120b, ollama:gemma4:e2b" -> entries. The model may itself contain ':' and '/'. */
export function parseChain(spec: string): { entries: ChainEntry[]; invalid: string[] } {
  const entries: ChainEntry[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const raw of spec.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const i = part.indexOf(':');
    const brand = (i > 0 ? part.slice(0, i) : '').trim().toLowerCase() as Brand;
    const model = i > 0 ? part.slice(i + 1).trim() : '';
    if (!BRANDS.includes(brand) || !model) {
      invalid.push(part);
      continue;
    }
    const id = `${brand}:${model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push({ brand, model, id });
  }
  return { entries, invalid };
}

/** Page text and other high-volume writing goes to the writer chain; planning, audits and reviews to the brain chain. */
const WRITER_TASKS = new Set<LLMTask>(['content', 'section_rewrite', 'faq_answer', 'metadata', 'refresh', 'page_draft', 'outline_section']);
export const roleOf = (task: LLMTask): Role => (WRITER_TASKS.has(task) ? 'writer' : 'brain');

export function chainFor(role: Role): ChainEntry[] {
  const spec = role === 'writer' && config.ai.chainWriter.trim() ? config.ai.chainWriter : config.ai.chainBrain;
  return parseChain(spec).entries.flatMap(expandGroq);
}

const KEY_VAR: Record<Brand, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  groq: 'GROQ_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  ollama: 'OLLAMA_BASE_URL',
  openai: 'OPENAI_API_KEY',
};

/** Why an entry cannot be used at all (no key, or it could cost money while AI_FREE_ONLY is on); null when it can. */
export function entryBlocker(e: ChainEntry): string | null {
  if (config.ai.freeOnly) {
    if (e.brand === 'openai') return 'OpenAI has no free tier, and AI_FREE_ONLY is on';
    if (e.brand === 'openrouter' && !e.model.endsWith(':free')) return 'not a :free OpenRouter model, and AI_FREE_ONLY is on';
  }
  const has: Record<Brand, unknown> = {
    anthropic: config.content.anthropic.apiKey,
    groq: config.content.groq.keys[e.keyIndex ?? 0] ?? (e.keyIndex ? undefined : config.content.groq.apiKey),
    gemini: config.ai.gemini.apiKey,
    openrouter: config.ai.openrouter.apiKey,
    ollama: config.ai.ollama.baseUrl,
    openai: config.content.openai.apiKey,
  };
  return has[e.brand] ? null : `${KEY_VAR[e.brand]} is not set`;
}

/** What each service gives for free, in words (limits change; the live figures are on each service's own page). */
export const FREE_NOTE: Record<Brand, string> = {
  anthropic: 'Monthly API credits that come with the Claude Team plan (a Team owner claims them on claude.ai by linking the Console organization). With no card on the account, it stops when they run out until next month.',
  groq: 'Free plan, limits per model (requests and tokens per minute and per day): console.groq.com/settings/limits.',
  gemini: 'Google AI Studio free tier, per project; the daily count resets at midnight Pacific time. Never turn on billing for that project.',
  openrouter: 'Models ending in :free cost nothing; about 50 requests a day in total until 10 credits are bought (do not buy).',
  ollama: 'Runs on your own computer: free and unlimited, but only while the computer, Ollama and the tunnel are on.',
  openai: 'Paid only.',
};

export const keyVarOf = (b: Brand) => KEY_VAR[b];
