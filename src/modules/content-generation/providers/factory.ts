import { config } from '../../../config';
import { MongoResponseCache } from '../models';
import { AnthropicProvider } from './anthropicProvider';
import type { LLMProvider } from './interfaces';
import { MockProvider } from './mockProvider';
import { OpenAiProvider } from './openaiProvider';
import type { BaseProvider } from './base';

export const GROQ_BRAND = { name: 'groq', keyVar: 'GROQ_API_KEY', modelVar: 'GROQ_MODEL' } as const;

/** Test/ops seam: inject a provider (e.g. a configured MockProvider) without touching the pipeline. */
export const contentRuntime: { provider?: LLMProvider } = {};

let cached: { key: string; provider: LLMProvider } | undefined;

/** Builds the provider named by CONTENT_AI_PROVIDER. Throws a clear 503 when credentials or the model are missing. */
export function createProvider(name = config.content.provider): LLMProvider {
  let p: BaseProvider;
  switch (name) {
    case 'openai':
      p = new OpenAiProvider();
      break;
    case 'anthropic':
      p = new AnthropicProvider();
      break;
    case 'groq':
      p = new OpenAiProvider(config.content.groq, GROQ_BRAND);
      break;
    default:
      p = new MockProvider();
  }
  p.cache = new MongoResponseCache();
  return p;
}

export function getProvider(): LLMProvider {
  if (contentRuntime.provider) return contentRuntime.provider;
  const key = `${config.content.provider}|${config.content.openai.model ?? ''}|${config.content.anthropic.model ?? ''}|${config.content.groq.model ?? ''}`;
  if (!cached || cached.key !== key) cached = { key, provider: createProvider() };
  return cached.provider;
}

export function resetProviderCache() {
  cached = undefined;
}

export function providerStatus() {
  const name = config.content.provider;
  const model = name === 'openai' ? config.content.openai.model : name === 'anthropic' ? config.content.anthropic.model : name === 'groq' ? config.content.groq.model : 'mock-1';
  const configured =
    name === 'mock' ||
    (name === 'openai' ? !!(config.content.openai.apiKey && config.content.openai.model) : name === 'groq' ? !!(config.content.groq.apiKey && config.content.groq.model) : !!(config.content.anthropic.apiKey && config.content.anthropic.model));
  return {
    provider: name,
    model: model ?? null,
    configured,
    synthetic: name === 'mock',
    note: name === 'mock' ? 'Mock provider: deterministic placeholder text, no external calls.' : configured ? null : 'Provider selected but its API key and/or model is not configured.',
    limits: {
      maxTokens: config.content.maxTokens,
      providerRetries: config.content.providerRetries,
      structuredRetries: config.content.structuredRetries,
      maxJobsPerProjectPerDay: config.content.maxJobsPerProjectPerDay || null,
      projectTokenLimit: config.content.projectTokenLimit || null,
      projectBudgetUsd: config.content.projectBudgetUsd ?? null,
    },
    pricingConfigured: config.content.usdPerMTokInput !== undefined && config.content.usdPerMTokOutput !== undefined,
  };
}
