import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../../config';
import { ServiceUnavailableError } from '../../../shared/errors';
import { BaseProvider, requestTimeout } from './base';
import { rateLimitWaitMs } from './openaiProvider';
import { ProviderError, type LLMGenerationRequest, type LLMGenerationResult } from './interfaces';

/** Anthropic adapter (official `@anthropic-ai/sdk`, Messages API). Model and credentials come only from configuration. */
export class AnthropicProvider extends BaseProvider {
  readonly name = 'anthropic';
  readonly model: string;
  private client: Anthropic;

  constructor(opts: { apiKey?: string; model?: string } = config.content.anthropic) {
    super();
    if (!opts.apiKey) throw new ServiceUnavailableError('CONTENT_AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY');
    if (!opts.model) throw new ServiceUnavailableError('CONTENT_AI_PROVIDER=anthropic requires ANTHROPIC_MODEL (model names are never hard-coded)');
    this.model = opts.model;
    // Retries are owned by BaseProvider so they are counted once and logged.
    this.client = new Anthropic({ apiKey: opts.apiKey, timeout: config.content.providerTimeoutMs, maxRetries: 0 });
  }

  protected async callProvider(req: LLMGenerationRequest): Promise<LLMGenerationResult> {
    try {
      const maxTokens = req.maxTokens ?? config.content.maxTokens;
      const params = {
        model: this.model,
        max_tokens: maxTokens,
        system: req.system,
        messages: [{ role: 'user' as const, content: req.prompt }],
        // Newer Claude models reject explicit sampling parameters, so temperature is only sent when configured.
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      };
      // Very large outputs must stream to avoid HTTP timeouts; everything else is a plain request.
      const res = maxTokens > 16000 ? await this.client.messages.stream(params, { timeout: requestTimeout() }).finalMessage() : await this.client.messages.create(params, { timeout: requestTimeout() });
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const stop = res.stop_reason;
      return {
        text,
        provider: this.name,
        model: res.model ?? this.model,
        usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
        finishReason: stop === 'end_turn' || stop === 'stop_sequence' ? 'stop' : stop === 'max_tokens' ? 'length' : stop === 'refusal' ? 'refusal' : 'other',
      };
    } catch (err) {
      if (err instanceof Anthropic.APIError) {
        const status = err.status;
        throw new ProviderError(`Anthropic request failed${status ? ` (${status})` : ''}: ${err.message}`, status === undefined || status === 408 || status === 409 || status === 429 || status >= 500, status, status === 429 ? rateLimitWaitMs(err) : undefined);
      }
      throw new ProviderError(`Anthropic request failed: ${(err as Error).message}`, true);
    }
  }
}
