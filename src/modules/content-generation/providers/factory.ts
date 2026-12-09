import { config } from '../../../config';
import { MongoResponseCache } from '../models';
import { AnthropicProvider } from './anthropicProvider';
import { ChainProvider, chainConfigured } from './chainProvider';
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
    case 'chain':
      p = new ChainProvider();
      break;
    default:
      p = new MockProvider();
  }
  p.cache = new MongoResponseCache();
  return p;
}

export function getProvider(): LLMProvider {
  if (contentRuntime.provider) return contentRuntime.provider;
  const key = `${config.content.provider}|${config.content.openai.model ?? ''}|${config.content.anthropic.model ?? ''}|${config.content.groq.model ?? ''}|${config.ai.chainBrain}|${config.ai.chainWriter}`;
  if (!cached || cached.key !== key) cached = { key, provider: createProvider() };
  return cached.provider;
}

export function resetProviderCache() {
  cached = undefined;
}

export function providerStatus() {
  const name = config.content.provider;
  const chain = name === 'chain' ? new ChainProvider() : null;
  const model = name === 'openai' ? config.content.openai.model : name === 'anthropic' ? config.content.anthropic.model : name === 'groq' ? config.content.groq.model : chain ? chain.model : 'mock-1';
  const configured =
    name === 'mock' ||
    (name === 'chain'
      ? chainConfigured()
      : name === 'openai'
        ? !!(config.content.openai.apiKey && config.content.openai.model)
        : name === 'groq'
          ? !!(config.content.groq.apiKey && config.content.groq.model)
          : !!(config.content.anthropic.apiKey && config.content.anthropic.model));
  return {
    provider: name,
    model: model ?? null,
    configured,
    synthetic: name === 'mock',
    note:
      name === 'mock'
        ? 'Mock provider: deterministic placeholder text, no external calls.'
        : configured
          ? null
          : name === 'chain'
            ? 'The AI chain has no service with its key set: set AI_CHAIN_BRAIN and at least one key (docs/free-stack.md).'
            : 'Provider selected but its API key and/or model is not configured.',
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

/** The model and readiness of a provider choice, for the status endpoints of other modules (no secrets, no network). */
export function describeChoice(name: string, models: { openai?: string; anthropic?: string } = {}): { model: string | null; configured: boolean } {
  const c = config.content;
  switch (name) {
    case 'mock':
      return { model: 'mock-1', configured: true };
    case 'chain':
      return { model: new ChainProvider().model, configured: chainConfigured() };
    case 'groq':
      return { model: c.groq.model ?? null, configured: !!(c.groq.apiKey && c.groq.model) };
    case 'openai': {
      const model = models.openai ?? c.openai.model ?? null;
      return { model, configured: !!(c.openai.apiKey && model) };
    }
    default: {
      const model = models.anthropic ?? c.anthropic.model ?? null;
      return { model, configured: !!(c.anthropic.apiKey && model) };
    }
  }
}
