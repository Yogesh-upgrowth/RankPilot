import OpenAI from 'openai';
import { config } from '../../../config';
import { ServiceUnavailableError } from '../../../shared/errors';
import { BaseProvider } from './base';
import { ProviderError, type LLMGenerationRequest, type LLMGenerationResult } from './interfaces';

/**
 * How long a 429 asks us to wait: the `retry-after` header (seconds), else the "try again in 10.38s / 1m2.5s / 250ms" text that Groq and
 * OpenAI put in the message. Returns undefined when neither is present.
 */
export function rateLimitWaitMs(err: { message?: string; headers?: unknown }): number | undefined {
  const h = err.headers as { get?: (k: string) => string | null } | Record<string, string> | undefined;
  const header = typeof (h as { get?: unknown })?.get === 'function' ? (h as { get: (k: string) => string | null }).get('retry-after') : (h as Record<string, string> | undefined)?.['retry-after'];
  const secs = header !== null && header !== undefined ? Number(header) : NaN;
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
  const m = /try again in\s+(?:(\d+(?:\.\d+)?)m(?!s))?\s*(?:(\d+(?:\.\d+)?)s)?\s*(?:(\d+(?:\.\d+)?)ms)?/i.exec(err.message ?? '');
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return undefined;
  return Math.ceil(Number(m[1] ?? 0) * 60_000 + Number(m[2] ?? 0) * 1000 + Number(m[3] ?? 0));
}

/** OpenAI adapter (official `openai` SDK, Chat Completions). Model and credentials come only from configuration. */
export class OpenAiProvider extends BaseProvider {
  readonly name: string;
  readonly model: string;
  private client: OpenAI;

  /** `brand` lets other OpenAI-compatible services (Groq) reuse this adapter with their own base URL, key and model. */
  constructor(
    opts: { apiKey?: string; model?: string; baseUrl?: string } = config.content.openai,
    brand: { name: string; keyVar: string; modelVar: string } = { name: 'openai', keyVar: 'OPENAI_API_KEY', modelVar: 'OPENAI_MODEL' },
  ) {
    super();
    this.name = brand.name;
    if (!opts.apiKey) throw new ServiceUnavailableError(`CONTENT_AI_PROVIDER=${brand.name} requires ${brand.keyVar}`);
    if (!opts.model) throw new ServiceUnavailableError(`CONTENT_AI_PROVIDER=${brand.name} requires ${brand.modelVar} (model names are never hard-coded)`);
    this.model = opts.model;
    // Retries are owned by BaseProvider so they are counted once and logged.
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl, timeout: config.content.providerTimeoutMs, maxRetries: 0 });
  }

  protected async callProvider(req: LLMGenerationRequest): Promise<LLMGenerationResult> {
    try {
      const res = await this.client.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt },
        ],
        max_completion_tokens: req.maxTokens ?? config.content.maxTokens,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.json ? { response_format: { type: 'json_object' as const } } : {}),
      });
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
      if (err instanceof OpenAI.APIError) {
        const status = err.status;
        throw new ProviderError(`OpenAI request failed${status ? ` (${status})` : ''}: ${err.message}`, status === undefined || status === 408 || status === 409 || status === 429 || status >= 500, status, status === 429 ? rateLimitWaitMs(err) : undefined);
      }
      throw new ProviderError(`OpenAI request failed: ${(err as Error).message}`, true);
    }
  }
}
