import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { OutOfTime, msLeft, needTime } from '../../../shared/runtime/background';
import { healthOf, recordUse, rest, restingUntil } from '../../../shared/quota/serviceHealth';
import { AnthropicProvider } from './anthropicProvider';
import { BaseProvider } from './base';
import { chainFor, entryBlocker, expandGroq, FREE_NOTE, keyVarOf, parseChain, roleOf, type ChainEntry, type Role } from './chain/spec';
import { ProviderError, type LLMGenerationRequest, type LLMGenerationResult } from './interfaces';
import { OpenAiProvider } from './openaiProvider';

const MIN = 60_000;
const HOUR = 60 * MIN;
const keyOf = (e: ChainEntry) => `ai:${e.id}`;
/** When every service is resting for a short while (keys of one Groq account share one per-minute budget), the chain waits for the first to be free and asks once more, rather than giving up. */
const PATIENCE_MS = 40_000;
/** What one answer may take. With less time than this left, asking would only be cut off. */
const ANSWER_MS = 45_000;
/** A longer rest is a daily limit or a rejected key: the work then goes on without AI instead of waiting for it. */
const WORTH_WAITING_MS = 20 * MIN;
/** The smallest request each model refused for its size ("Limit 1000, Requested 1800"): no waiting makes a larger one fit. */
const refusedSize = new Map<string, number>();
const modelOf = (e: ChainEntry) => `${e.brand}:${e.model}`;
const sizeOf = (r: LLMGenerationRequest) => Math.ceil((r.system.length + r.prompt.length) / 4) + (r.maxTokens ?? 0);
const neverFits = (message: string): boolean => {
  const m = /Limit:? (\d+)[\s\S]*?Requested:? (\d+)/i.exec(message);
  return Boolean(m && Number(m[2]) > Number(m[1]));
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a failure means for the service that failed: why, and how long to leave it alone (0 = only this request). */
export function classifyFailure(err: unknown): { reason: string; restMs: number } {
  if (!(err instanceof ProviderError)) return { reason: (err as Error)?.message?.slice(0, 120) || 'failed', restMs: 2 * MIN };
  const s = err.status;
  const m = err.message;
  if (s === 429 && neverFits(m)) return { reason: 'request too large for this service', restMs: 0 };
  if (s === 429) {
    const daily = /per[ -]?day|daily|\bRPD\b|\bTPD\b|free-models-per-day/i.test(m);
    if (err.retryAfterMs !== undefined) return { reason: daily ? 'daily limit reached' : 'rate limit', restMs: Math.max(err.retryAfterMs, 2000) };
    return daily ? { reason: 'daily free limit reached', restMs: HOUR } : { reason: 'rate limit', restMs: MIN };
  }
  if (s === 402 || /credit balance is too low|insufficient (?:credits|balance|funds)|out of credits/i.test(m)) return { reason: 'credits used up', restMs: 6 * HOUR };
  if (s === 401 || s === 403) return { reason: 'key rejected', restMs: 6 * HOUR };
  if (s === 404) return { reason: 'model not offered to this key', restMs: 6 * HOUR };
  if (s === 413) return { reason: 'request too large for this service', restMs: 0 };
  if (s === 400 || s === 422) return { reason: `request refused (${s})`, restMs: 0 };
  if (s === undefined || s === 408 || s >= 500) return { reason: 'service unavailable', restMs: 2 * MIN };
  return { reason: `HTTP ${s}`, restMs: 0 };
}

/** Builds the adapter for one entry. OpenAI-compatible services share one adapter with their own address and quirks. */
export function buildEntry(e: ChainEntry): BaseProvider {
  const brand = (name: string) => ({ name, keyVar: keyVarOf(e.brand), modelVar: 'AI_CHAIN_BRAIN / AI_CHAIN_WRITER' });
  switch (e.brand) {
    case 'anthropic':
      return new AnthropicProvider({ apiKey: config.content.anthropic.apiKey, model: e.model });
    case 'groq':
      return new OpenAiProvider({ apiKey: config.content.groq.keys[e.keyIndex ?? 0] ?? config.content.groq.apiKey, model: e.model, baseUrl: config.content.groq.baseUrl }, brand('groq'), { jsonMode: false });
    case 'gemini':
      // Gemma models on the Gemini API may refuse JSON mode; the reply is parsed and validated either way.
      return new OpenAiProvider({ apiKey: config.ai.gemini.apiKey, model: e.model, baseUrl: config.ai.gemini.baseUrl }, brand('gemini'), { maxTokensParam: 'max_tokens', jsonMode: !/^gemma/i.test(e.model) });
    case 'openrouter':
      return new OpenAiProvider({ apiKey: config.ai.openrouter.apiKey, model: e.model, baseUrl: config.ai.openrouter.baseUrl }, brand('openrouter'), { maxTokensParam: 'max_tokens', headers: { 'X-Title': 'RankPilot' } });
    case 'ollama':
      // Ollama ignores the key; when it sits behind scripts/ollama-gate.mjs the key is the gate's password.
      return new OpenAiProvider({ apiKey: config.ai.ollama.apiKey ?? 'ollama', model: e.model, baseUrl: config.ai.ollama.baseUrl }, brand('ollama'), { maxTokensParam: 'max_tokens' });
    case 'openai':
      return new OpenAiProvider({ ...config.content.openai, model: e.model });
  }
}

/** Replaceable in tests: how an entry's adapter is built. */
export const chainDeps = { build: buildEntry };

/**
 * The free AI chain as one provider. Each request goes to the best service of its role (brain or writer) that is not
 * resting; a limit, used-up credits or an outage sends it to the next one at once, and the failed service rests for as
 * long as the limit lasts. Each service records its own egress (data policy, scrubbing, ledger) in BaseProvider.
 */
export class ChainProvider extends BaseProvider {
  readonly name = 'chain';
  readonly model: string | null;
  private readonly adapters = new Map<string, BaseProvider>();

  /** `fixedPlan` makes every request use that list (the Groq key pool); otherwise the AI_CHAIN settings decide. */
  constructor(private readonly fixedPlan?: ChainEntry[]) {
    super();
    this.model = (fixedPlan ?? chainFor('brain')).find((e) => !entryBlocker(e))?.id ?? null;
  }

  protected async callProvider(): Promise<LLMGenerationResult> {
    throw new Error('ChainProvider routes each request in generateText');
  }

  private adapter(e: ChainEntry): BaseProvider {
    let p = this.adapters.get(e.id);
    if (!p) {
      p = chainDeps.build(e);
      p.maxRetries = Math.min(1, config.content.providerRetries);
      p.maxRateLimitRetries = 1;
      p.maxRateLimitWaitMs = config.ai.waitMs;
      p.retryRateLimitsWithBackoff = false;
      this.adapters.set(e.id, p);
    }
    return p;
  }

  async generateText(request: LLMGenerationRequest): Promise<LLMGenerationResult> {
    const role = roleOf(request.task);
    const plan = this.fixedPlan ?? chainFor(role);
    if (!plan.length) throw new AppError(503, 'AI_CHAIN_EMPTY', `CONTENT_AI_PROVIDER=chain but AI_CHAIN_BRAIN is empty: list the services to use, best first (docs/free-stack.md).`);
    for (let pass = 0; ; pass++) {
    const skipped: string[] = [];
    let soonest: number | null = null;
    // the account a model's limit belongs to (Groq names it in the error), to spot keys that share one budget
    const limited = new Map<string, { account: string; count: number }>();
    for (const e of plan) {
      const blocked = entryBlocker(e);
      if (blocked) {
        skipped.push(`${e.id}: ${blocked}`);
        continue;
      }
      if (sizeOf(request) >= (refusedSize.get(modelOf(e)) ?? Number.POSITIVE_INFINITY)) {
        skipped.push(`${e.id}: a request of this size is more than it allows in a minute`);
        continue;
      }
      const resting = await restingUntil(keyOf(e));
      if (resting) {
        soonest = soonest === null ? resting.until : Math.min(soonest, resting.until);
        skipped.push(`${e.id}: ${resting.reason}, resting until ${new Date(resting.until).toISOString()}`);
        continue;
      }
      needTime(ANSWER_MS);
      try {
        const res = await this.adapter(e).generateText(request);
        void recordUse(keyOf(e), { ok: true, inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens });
        if (skipped.length) logger.info({ role, used: e.id, skipped }, 'AI chain: answered by a later service');
        return res;
      } catch (err) {
        // The data policy refuses every service alike: stop here.
        if (err instanceof AppError && err.code === 'AI_EGRESS_OFF') throw err;
        // a request that ended with the invocation says nothing about the service
        needTime(3_000);
        const v = classifyFailure(err);
        if (/too large/.test(v.reason)) refusedSize.set(modelOf(e), Math.min(sizeOf(request), refusedSize.get(modelOf(e)) ?? Number.POSITIVE_INFINITY));
        logger.warn({ role, service: e.id, reason: v.reason, restMs: v.restMs, err: (err as Error).message?.slice(0, 300) }, 'AI chain: service failed, trying the next one');
        void recordUse(keyOf(e), { ok: false, error: `${v.reason}: ${(err as Error).message ?? ''}` });
        if (v.restMs > 0) {
          await rest(keyOf(e), v.restMs, v.reason);
          const until = Date.now() + v.restMs;
          soonest = soonest === null ? until : Math.min(soonest, until);
          // two keys of one model refused by the same account: the other keys of that model share the limit, so they rest too
          const account = /organization `?(org_\w+)/.exec(String((err as Error).message))?.[1];
          if (account && /limit/.test(v.reason)) {
            const k = `${e.brand}:${e.model}`;
            const seen = limited.get(k);
            const count = seen && seen.account === account ? seen.count + 1 : 1;
            limited.set(k, { account, count });
            if (count >= 2) for (const s of plan.slice(plan.indexOf(e) + 1)) if (s.brand === e.brand && s.model === e.model) await rest(keyOf(s), v.restMs, v.reason);
          }
        }
        // a refused request says why in the service's own words; the other reasons are already plain
        const why = (err instanceof ProviderError && (err.status === 400 || err.status === 413 || err.status === 422)) ? ` - ${String(err.message).replace(/\s+/g, ' ').slice(0, 220)}` : '';
        skipped.push(`${e.id}: ${v.reason}${why}`);
      }
    }
    const wait = soonest === null ? undefined : Math.max(1000, soonest - Date.now());
    const left = msLeft();
    // work that can be carried on waits as long as its time lasts; a person who waits for the answer is not kept longer than once
    if (wait !== undefined && (left === null ? pass === 0 && wait <= PATIENCE_MS : pass < 30 && wait <= WORTH_WAITING_MS && wait + ANSWER_MS < left)) {
      logger.info({ role, waitMs: wait }, 'AI chain: every service is resting for a short while; waiting, then asking again');
      await pause(wait + 500);
      continue;
    }
    if (wait !== undefined && left !== null && wait <= WORTH_WAITING_MS) throw new OutOfTime('Every AI service rests for a few minutes; the work goes on after that.');
    throw new ProviderError(`No AI service in the ${role} chain could answer. ${skipped.join('; ')}`, wait !== undefined, 429, wait);
    }
  }
}

export interface ChainEntryStatus {
  id: string;
  brand: string;
  model: string;
  usable: boolean;
  blocker: string | null;
  restingUntil: string | null;
  reason: string | null;
  today: { requests: number; failures: number; inputTokens: number; outputTokens: number; lastError: string | null };
  free: string;
}

/** The chains as the status page shows them: order, what is missing, what rests, and today's use. No network calls. */
export async function chainStatus(): Promise<{ freeOnly: boolean; roles: { role: Role; entries: ChainEntryStatus[]; invalid: string[]; usable: number }[] }> {
  const roles: Role[] = ['brain', 'writer'];
  const specs = roles.map((r) => ({ role: r, parsed: parseChain(r === 'writer' && config.ai.chainWriter.trim() ? config.ai.chainWriter : config.ai.chainBrain) }));
  const health = await healthOf([...new Set(specs.flatMap((s) => s.parsed.entries.flatMap(expandGroq).map(keyOf)))]);
  return {
    freeOnly: config.ai.freeOnly,
    roles: specs.map(({ role, parsed }) => {
      const entries = parsed.entries.flatMap(expandGroq).map((e) => {
        const h = health.get(keyOf(e))!;
        const blocker = entryBlocker(e);
        return { id: e.id, brand: e.brand, model: e.model, usable: !blocker, blocker, restingUntil: h.restingUntil, reason: h.reason, today: h.today, free: FREE_NOTE[e.brand] };
      });
      return { role, entries, invalid: parsed.invalid, usable: entries.filter((x) => x.usable).length };
    }),
  };
}

/** True when the brain chain has at least one service with its key set. */
export const chainConfigured = () => chainFor('brain').some((e) => !entryBlocker(e));
