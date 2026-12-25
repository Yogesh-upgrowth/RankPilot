import OpenAI from 'openai';
import { config } from '../../../config';
import { ServiceUnavailableError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { BaseProvider, requestTimeout } from './base';
import { ProviderError, type LLMGenerationRequest, type LLMGenerationResult } from './interfaces';

/**
 * How long a 429 asks us to wait: the `retry-after` header (seconds); else OpenRouter's `x-ratelimit-reset` (a time in
 * epoch milliseconds); else the "try again in 10.38s / 1m2.5s / 250ms" text of Groq and OpenAI, Gemini's "retry in 23.4s"
 * or its `"retryDelay": "23s"`. Returns undefined when none is present.
 */
export function rateLimitWaitMs(err: { message?: string; headers?: unknown }, now = Date.now()): number | undefined {
  const h = err.headers as { get?: (k: string) => string | null } | Record<string, string> | undefined;
  const read = (k: string) => (typeof (h as { get?: unknown })?.get === 'function' ? (h as { get: (k: string) => string | null }).get(k) : (h as Record<string, string> | undefined)?.[k]);
  const header = read('retry-after');
  const secs = header !== null && header !== undefined ? Number(header) : NaN;
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
  const reset = Number(read('x-ratelimit-reset') ?? NaN);
  if (Number.isFinite(reset) && reset > 1e12) return Math.max(0, Math.ceil(reset - now));
  const msg = err.message ?? '';
  const m = /(?:try again|retry) in\s+(?:(\d+(?:\.\d+)?)m(?!s))?\s*(?:(\d+(?:\.\d+)?)s)?\s*(?:(\d+(?:\.\d+)?)ms)?/i.exec(msg);
  if (m && (m[1] !== undefined || m[2] !== undefined || m[3] !== undefined)) return Math.ceil(Number(m[1] ?? 0) * 60_000 + Number(m[2] ?? 0) * 1000 + Number(m[3] ?? 0));
  const d = /retryDelay\W{1,4}(\d+(?:\.\d+)?)s/i.exec(msg);
  return d ? Math.ceil(Number(d[1]) * 1000) : undefined;
}

/** How an OpenAI-compatible service differs from OpenAI. Defaults are OpenAI's own behaviour. */
export interface CompatOptions {
  /** OpenAI and Groq take max_completion_tokens; Gemini, OpenRouter and Ollama document max_tokens. */
  maxTokensParam?: 'max_completion_tokens' | 'max_tokens';
  /** Ask for response_format json_object when the caller wants JSON (the reply is parsed and validated either way). */
  jsonMode?: boolean;
  /** Put the system prompt at the top of the user message, for models that refuse a system role. */
  foldSystem?: boolean;
  headers?: Record<string, string>;
}

/** A 400 that says the model does not take JSON mode or a system message: retried once without them. */
const COMPAT_REFUSAL = /response_format|json[ _]?mode|json_object|system (?:role|message|prompt|instruction)|developer instruction|instruction is not enabled/i;

/** OpenAI adapter (official `openai` SDK, Chat Completions). Model and credentials come only from configuration. */
export class OpenAiProvider extends BaseProvider {
  readonly name: string;
  readonly model: string;
  private client: OpenAI;

  private readonly compat: Required<Omit<CompatOptions, 'headers'>>;
  private compatAdjusted = false;

  /** `brand` lets other OpenAI-compatible services (Groq, Gemini, OpenRouter, Ollama) reuse this adapter with their own base URL, key and model. */
  constructor(
    opts: { apiKey?: string; model?: string; baseUrl?: string } = config.content.openai,
    brand: { name: string; keyVar: string; modelVar: string } = { name: 'openai', keyVar: 'OPENAI_API_KEY', modelVar: 'OPENAI_MODEL' },
    compat: CompatOptions = {},
  ) {
    super();
    this.name = brand.name;
    if (!opts.apiKey) throw new ServiceUnavailableError(`CONTENT_AI_PROVIDER=${brand.name} requires ${brand.keyVar}`);
    if (!opts.model) throw new ServiceUnavailableError(`CONTENT_AI_PROVIDER=${brand.name} requires ${brand.modelVar} (model names are never hard-coded)`);
    this.model = opts.model;
    this.compat = { maxTokensParam: compat.maxTokensParam ?? 'max_completion_tokens', jsonMode: compat.jsonMode ?? true, foldSystem: compat.foldSystem ?? false };
    // Retries are owned by BaseProvider so they are counted once and logged.
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl, timeout: config.content.providerTimeoutMs, maxRetries: 0, ...(compat.headers ? { defaultHeaders: compat.headers } : {}) });
  }

  protected async callProvider(req: LLMGenerationRequest): Promise<LLMGenerationResult> {
    const c = this.compat;
    const max = req.maxTokens ?? config.content.maxTokens;
    try {
      const res = await this.client.chat.completions.create({
        model: this.model,
        messages: c.foldSystem
          ? [{ role: 'user', content: `${req.system}\n\n---\n\n${req.prompt}` }]
          : [
              { role: 'system', content: req.system },
              { role: 'user', content: req.prompt },
            ],
        ...(c.maxTokensParam === 'max_tokens' ? { max_tokens: max } : { max_completion_tokens: max }),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.json && c.jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
      }, { timeout: requestTimeout() });
      const choice = res.choices[0];
      const finish = choice?.finish_reason;
      return {
        text: choice?.message?.content ?? '',
        provider: this.name,
        model: res.model ?? this.model,
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
        finishReason: finish === 'stop' ? 'stop' : finish === 'length' ? 'length' : finish === 'content_filter' ? 'refusal' : 'other',
      };
    } catch (err) {
      const label = this.name === 'openai' ? 'OpenAI' : this.name;
      if (err instanceof OpenAI.APIError) {
        const status = err.status;
        // Some models (e.g. Gemma) refuse JSON mode or a system role: drop both once, for good, and ask again.
        if (status === 400 && !this.compatAdjusted && (c.jsonMode || !c.foldSystem) && COMPAT_REFUSAL.test(err.message)) {
          this.compatAdjusted = true;
          c.jsonMode = false;
          c.foldSystem = true;
          logger.warn({ provider: this.name, model: this.model }, 'The service refused JSON mode or a system message; asking again without them');
          return this.callProvider(req);
        }
        throw new ProviderError(`${label} request failed${status ? ` (${status})` : ''}: ${err.message}`, status === undefined || status === 408 || status === 409 || status === 429 || status >= 500, status, status === 429 ? rateLimitWaitMs(err) : undefined);
      }
      throw new ProviderError(`${label} request failed: ${(err as Error).message}`, true);
    }
  }
}
