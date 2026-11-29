import type { ZodType } from 'zod';

export type LLMTask =
  | 'strategy'
  | 'brief'
  | 'outline'
  | 'outline_section'
  | 'content'
  | 'section_rewrite'
  | 'metadata'
  | 'faq_answer'
  | 'quality_review'
  | 'refresh'
  // Module 4 (SEO validator) reuses this provider layer for its optional semantic review.
  | 'seo_validation'
  // Agent 1 (Google SEO & AIO auditor) reuses this provider layer for its optional AI-assisted checks.
  | 'seo_audit'
  // Agent 2 (SEO improvement strategist) reuses it for its optional content-gap analysis.
  | 'seo_strategy'
  // Module 3 (page draft generator) drafts approved recommendations as traceable changes.
  | 'page_draft'
  // The GitHub publisher's literal code edits: sends repository source, so it is off unless AI_CODE_EDITS=true.
  | 'code_edit';

export interface LLMGenerationRequest {
  task: LLMTask;
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  /** Ask the provider for a JSON object response when it supports a JSON mode. */
  json?: boolean;
  /**
   * Structured, non-prompt facts for the task. Real providers ignore this (they only see `prompt`); the mock provider
   * builds its deterministic output from it. Never contains secrets.
   */
  context?: unknown;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LLMGenerationResult {
  text: string;
  provider: string;
  model: string;
  usage: LLMUsage;
  finishReason: 'stop' | 'length' | 'refusal' | 'other';
}

export interface LLMStructuredRequest<T> {
  task: LLMTask;
  system: string;
  prompt: string;
  schema: ZodType<T>;
  /** Plain-text description of the JSON shape, included in prompts and correction prompts. */
  shape: string;
  maxTokens?: number;
  temperature?: number;
  context?: unknown;
  /** Allow the response cache. Only for deterministic, project-agnostic-safe requests. */
  cacheable?: boolean;
  /** Skip the cache even if cacheable (explicit "regenerate"). */
  bypassCache?: boolean;
}

export interface StructuredResult<T> {
  data: T;
  provider: string;
  model: string;
  usage: LLMUsage;
  attempts: number;
  fromCache: boolean;
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string | null;
  /** True for the mock provider: output is synthetic and must be labelled as such everywhere. */
  readonly synthetic: boolean;
  generateText(request: LLMGenerationRequest): Promise<LLMGenerationResult>;
  /** Validates against the request's Zod schema, retrying with a correction prompt within a strict limit. */
  generateStructuredOutput<T>(request: LLMStructuredRequest<T>): Promise<StructuredResult<T>>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly status?: number,
    /** How long the service asked us to wait before retrying (rate limits), in milliseconds. */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface ResponseCache {
  get(key: string): Promise<{ data: unknown; model: string; provider: string } | null>;
  set(key: string, value: { data: unknown; model: string; provider: string }, ttlMs: number): Promise<void>;
}
