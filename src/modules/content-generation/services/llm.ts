import { config } from '../../../config';
import type { LLMProvider, LLMStructuredRequest, StructuredResult } from '../providers/interfaces';
import { getProvider } from '../providers/factory';
import { emptyUsage, type TokenUsage } from '../types';
import { estimateTokens } from '../utils/text';

/** Cost in USD for a token count, or null when no price is configured (never guessed). Synthetic output costs nothing. */
export function costUsd(inputTokens: number, outputTokens: number, synthetic: boolean): number | null {
  if (synthetic) return 0;
  const { usdPerMTokInput: i, usdPerMTokOutput: o } = config.content;
  if (i === undefined || o === undefined) return null;
  return Math.round(((inputTokens * i + outputTokens * o) / 1_000_000) * 1e6) / 1e6;
}

/** Accumulates token usage and cost across the calls of one job. Cache hits are counted and cost nothing. */
export class UsageTracker {
  usage: TokenUsage = emptyUsage();
  provider: string | null = null;
  model: string | null = null;
  synthetic = false;

  record(res: { usage: { inputTokens: number; outputTokens: number }; fromCache: boolean; provider: string; model: string; attempts: number }, synthetic: boolean) {
    this.provider = res.provider;
    this.model = res.model;
    this.synthetic = synthetic;
    if (res.fromCache) {
      this.usage.cacheHits += 1;
      return;
    }
    this.usage.calls += Math.max(1, res.attempts);
    this.usage.inputTokens += res.usage.inputTokens;
    this.usage.outputTokens += res.usage.outputTokens;
    const c = costUsd(res.usage.inputTokens, res.usage.outputTokens, synthetic);
    this.usage.estimatedCostUsd = c === null || this.usage.estimatedCostUsd === null ? null : Math.round((this.usage.estimatedCostUsd + c) * 1e6) / 1e6;
  }
}

export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  calls: a.calls + b.calls,
  cacheHits: a.cacheHits + b.cacheHits,
  estimatedCostUsd: a.estimatedCostUsd === null || b.estimatedCostUsd === null ? null : a.estimatedCostUsd + b.estimatedCostUsd,
});

/** One structured LLM call with usage tracking and the configured token ceiling applied. */
export async function generate<T>(tracker: UsageTracker, req: LLMStructuredRequest<T>, provider: LLMProvider = getProvider()): Promise<StructuredResult<T>> {
  const res = await provider.generateStructuredOutput({ ...req, maxTokens: Math.min(req.maxTokens ?? config.content.maxTokens, config.content.maxTokens), temperature: req.temperature ?? config.content.temperature });
  tracker.record(res, provider.synthetic);
  return res;
}

/** Pre-flight estimate shown to the caller before a large job runs. Rough (chars/4); never presented as a bill. */
export function estimateJob(promptChars: number, maxOutputTokens: number, provider: LLMProvider = getProvider()) {
  const inputTokens = estimateTokens('x'.repeat(promptChars));
  const outputTokens = Math.min(maxOutputTokens, config.content.maxTokens);
  return { provider: provider.name, model: provider.model, estimatedInputTokens: inputTokens, maxOutputTokens: outputTokens, estimatedMaxCostUsd: costUsd(inputTokens, outputTokens, provider.synthetic), note: 'Estimate from prompt size (about 4 characters per token); actual usage is reported on the job.' };
}
