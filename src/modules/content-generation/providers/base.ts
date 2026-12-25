import crypto from 'node:crypto';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { msLeft } from '../../../shared/runtime/background';
import { assertAiAllowed, recordEgress, scrubOutbound } from '../../../shared/security/egress';
import {
  ProviderError,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMStructuredRequest,
  type ResponseCache,
  type StructuredResult,
} from './interfaces';

export class InvalidModelOutputError extends AppError {
  constructor(message: string, details?: unknown) {
    super(502, 'INVALID_MODEL_OUTPUT', message, details);
  }
}

export class ProviderFailureError extends AppError {
  constructor(message: string) {
    super(502, 'PROVIDER_FAILURE', message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Extracts the first balanced top-level JSON object/array from text that may contain fences or prose. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const attempts: string[] = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) attempts.push(fenced[1].trim());
  const start = trimmed.search(/[{[]/);
  if (start >= 0) {
    const open = trimmed[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        attempts.push(trimmed.slice(start, i + 1));
        break;
      }
    }
  }
  let lastErr: unknown;
  for (const a of attempts) {
    try {
      return JSON.parse(a);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Response is not valid JSON (${(lastErr as Error)?.message ?? 'parse error'})`);
}

/** How long one request may take: never longer than the invocation it is made in. */
export const requestTimeout = (): number => Math.max(5_000, Math.min(config.content.providerTimeoutMs, msLeft() ?? Number.POSITIVE_INFINITY));

export const cacheKey = (parts: string[]) => crypto.createHash('sha256').update(parts.join('\u0001')).digest('hex');

/**
 * Shared behaviour for every adapter: transient-error retry with backoff, plus structured output that is parsed
 * safely, validated against a Zod schema and retried (strictly bounded) with a correction prompt. Malformed output is
 * never returned to callers.
 */
export abstract class BaseProvider implements LLMProvider {
  abstract readonly name: string;
  abstract readonly model: string | null;
  readonly synthetic: boolean = false;
  /** Overridable so tests do not wait on real backoff. */
  retryBaseDelayMs = 500;
  maxRetries = config.content.providerRetries;
  /** Waits for a rate limit that told us how long to wait. A wait longer than the cap (e.g. a daily limit) is not waited out. */
  maxRateLimitRetries = 4;
  maxRateLimitWaitMs = 45_000;
  /** Off in the fallback chain: a rate limit there moves to the next service instead of backing off on this one. */
  retryRateLimitsWithBackoff = true;
  maxStructuredRetries = config.content.structuredRetries;
  cache: ResponseCache | null = null;

  protected abstract callProvider(request: LLMGenerationRequest): Promise<LLMGenerationResult>;

  /**
   * The only path to an external AI provider: the data policy is enforced, the prompt is scrubbed (credentials, e-mail,
   * phone numbers, Search Console figures) and the call is recorded in the egress ledger (metadata only). A synthetic
   * provider sends nothing anywhere, so it is exempt.
   */
  private prepareEgress(request: LLMGenerationRequest): LLMGenerationRequest {
    if (this.synthetic) return request;
    assertAiAllowed(request.task);
    const s = scrubOutbound(request.system);
    const p = scrubOutbound(request.prompt);
    const redactions = { secrets: s.redactions.secrets + p.redactions.secrets, emails: s.redactions.emails + p.redactions.emails, phones: s.redactions.phones + p.redactions.phones, searchData: s.redactions.searchData + p.redactions.searchData };
    const subject = (request.context as { url?: unknown; repo?: unknown } | undefined)?.url ?? (request.context as { repo?: unknown } | undefined)?.repo;
    recordEgress({ provider: this.name, model: this.model, task: request.task, subject: typeof subject === 'string' ? subject.slice(0, 300) : null, chars: s.text.length + p.text.length, redactions });
    return { ...request, system: s.text, prompt: p.text };
  }

  async generateText(original: LLMGenerationRequest): Promise<LLMGenerationResult> {
    const request = this.prepareEgress(original);
    let attempt = 0;
    let rateLimited = 0;
    for (;;) {
      try {
        return await this.callProvider(request);
      } catch (err) {
        const retryable = err instanceof ProviderError ? err.retryable : false;
        // A rate limit that says how long to wait is retried after that wait (own, larger budget): a tokens-per-minute limit clears by itself.
        const wait = err instanceof ProviderError && err.status === 429 ? err.retryAfterMs : undefined;
        if (wait !== undefined && retryable && rateLimited < this.maxRateLimitRetries && wait <= this.maxRateLimitWaitMs) {
          const delay = wait + 500;
          rateLimited += 1;
          logger.warn({ provider: this.name, rateLimited, delay }, 'LLM rate limit reached, waiting as the service asked, then retrying');
          await sleep(delay);
          continue;
        }
        if (!retryable || attempt >= this.maxRetries || (!this.retryRateLimitsWithBackoff && err instanceof ProviderError && err.status === 429)) {
          if (err instanceof ProviderError || err instanceof AppError) throw err;
          throw new ProviderFailureError(`Provider request failed: ${(err as Error).message}`);
        }
        const delay = this.retryBaseDelayMs * 2 ** attempt;
        logger.warn({ provider: this.name, attempt: attempt + 1, delay, err: (err as Error).message }, 'LLM request failed, retrying');
        attempt += 1;
        await sleep(delay);
      }
    }
  }

  async generateStructuredOutput<T>(request: LLMStructuredRequest<T>): Promise<StructuredResult<T>> {
    const model = this.model ?? 'unknown';
    const key = request.cacheable && !request.bypassCache && this.cache ? cacheKey([this.name, model, request.task, request.system, request.prompt]) : null;
    if (key && this.cache) {
      const hit = await this.cache.get(key);
      if (hit) {
        const parsed = request.schema.safeParse(hit.data);
        if (parsed.success) return { data: parsed.data, provider: hit.provider, model: hit.model, usage: { inputTokens: 0, outputTokens: 0 }, attempts: 0, fromCache: true };
      }
    }

    const usage = { inputTokens: 0, outputTokens: 0 };
    let prompt = request.prompt;
    let lastProblem = '';
    const max = Math.max(0, this.maxStructuredRetries);
    for (let attempt = 0; attempt <= max; attempt++) {
      const result = await this.generateText({
        task: request.task,
        system: request.system,
        prompt,
        maxTokens: request.maxTokens,
        temperature: request.temperature,
        json: true,
        context: request.context,
      });
      usage.inputTokens += result.usage.inputTokens;
      usage.outputTokens += result.usage.outputTokens;
      if (result.finishReason === 'refusal') throw new ProviderFailureError('The model declined to produce this content');

      let problem: string | null = null;
      try {
        const json = extractJson(result.text);
        const parsed = request.schema.safeParse(json);
        if (parsed.success) {
          if (key && this.cache) await this.cache.set(key, { data: parsed.data, model: result.model, provider: result.provider }, config.content.cacheTtlDays * 86400_000);
          return { data: parsed.data, provider: result.provider, model: result.model, usage, attempts: attempt + 1, fromCache: false };
        }
        problem = parsed.error.issues
          .slice(0, 8)
          .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
          .join('; ');
      } catch (err) {
        problem = (err as Error).message;
      }
      if (result.finishReason === 'length') problem += ' (the response was cut off at the token limit; produce a shorter response)';
      lastProblem = problem;
      logger.warn({ provider: this.name, task: request.task, attempt: attempt + 1, problem }, 'LLM output failed validation');
      prompt =
        `${request.prompt}\n\n---\nYour previous reply was rejected: ${problem}\n` +
        `Reply again with ONLY one valid JSON value matching this shape, with no prose and no code fences:\n${request.shape}`;
    }
    throw new InvalidModelOutputError(`The model did not return valid ${request.task} output after ${max + 1} attempt(s): ${lastProblem}`, { task: request.task, attempts: max + 1 });
  }
}
