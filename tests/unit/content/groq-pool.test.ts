import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { BaseProvider } from '../../../src/modules/content-generation/providers/base';
import { chainFor, entryBlocker, expandGroq } from '../../../src/modules/content-generation/providers/chain/spec';
import { chainDeps, ChainProvider } from '../../../src/modules/content-generation/providers/chainProvider';
import { groqProvider } from '../../../src/modules/content-generation/providers/factory';
import { ProviderError, type LLMGenerationResult } from '../../../src/modules/content-generation/providers/interfaces';
import { resetServiceHealth } from '../../../src/shared/quota/serviceHealth';

const saved = { groq: { ...config.content.groq }, ai: { ...config.ai }, egress: config.privacy.aiEgress, build: chainDeps.build };
afterAll(() => {
  Object.assign(config.content.groq, saved.groq);
  Object.assign(config.ai, saved.ai);
  config.privacy.aiEgress = saved.egress;
  chainDeps.build = saved.build;
});

class Key extends BaseProvider {
  readonly name = 'groq';
  readonly model = 'm';
  calls = 0;
  constructor(readonly idx: number, private readonly limited: Set<number>) {
    super();
  }
  protected async callProvider(): Promise<LLMGenerationResult> {
    this.calls++;
    if (this.limited.has(this.idx)) throw new ProviderError('Groq request failed (429): Rate limit reached for model on tokens per day (TPD)', true, 429);
    return { text: JSON.stringify({ key: this.idx }), provider: 'groq', model: 'm', usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' };
  }
}

describe('Groq key pool', () => {
  const limited = new Set<number>();
  let built: Key[] = [];
  beforeEach(() => {
    resetServiceHealth();
    limited.clear();
    built = [];
    config.privacy.aiEgress = true;
    Object.assign(config.content.groq, { apiKey: 'k1', keys: ['k1', 'k2', 'k3'], model: 'm' });
    Object.assign(config.ai, { chainBrain: 'groq:m', chainWriter: '', freeOnly: true, waitMs: 1000 });
    chainDeps.build = (e) => {
      const k = new Key(e.keyIndex ?? 0, limited);
      built.push(k);
      return k;
    };
  });

  it('expands one Groq entry into one per key, in order', () => {
    const e = chainFor('brain');
    expect(e.map((x) => x.id)).toEqual(['groq:m', 'groq:m#2', 'groq:m#3']);
    expect(e.map((x) => x.keyIndex)).toEqual([0, 1, 2]);
    expect(e.every((x) => entryBlocker(x) === null)).toBe(true);
  });

  it('is one entry when there is a single key (as before)', () => {
    Object.assign(config.content.groq, { keys: [], apiKey: 'only' });
    expect(chainFor('brain').map((x) => x.id)).toEqual(['groq:m']);
    expect(entryBlocker(chainFor('brain')[0]!)).toBeNull();
    expect(expandGroq({ brand: 'groq', model: 'm', id: 'groq:m' })).toHaveLength(1);
  });

  it('moves to the next key when one hits its limit, and leaves the limited key resting', async () => {
    limited.add(0);
    const p = new ChainProvider();
    const r1 = await p.generateText({ task: 'page_draft', system: 's', prompt: 'p', json: true } as never);
    expect(JSON.parse(r1.text).key).toBe(1);
    limited.add(1);
    const r2 = await p.generateText({ task: 'page_draft', system: 's', prompt: 'p2', json: true } as never);
    expect(JSON.parse(r2.text).key).toBe(2);
    const key0 = built.find((k) => k.idx === 0)!;
    const callsBefore = key0.calls;
    await p.generateText({ task: 'page_draft', system: 's', prompt: 'p3', json: true } as never);
    expect(key0.calls).toBe(callsBefore);
  });

  it('fails clearly when every key is limited', async () => {
    [0, 1, 2].forEach((i) => limited.add(i));
    await expect(new ChainProvider().generateText({ task: 'page_draft', system: 's', prompt: 'p', json: true } as never)).rejects.toThrow(/No AI service/);
  });

  it('groqProvider is a pool only with more than one key', () => {
    expect(groqProvider()).toBeInstanceOf(ChainProvider);
    Object.assign(config.content.groq, { keys: ['k1'], apiKey: 'k1' });
    expect(groqProvider()).not.toBeInstanceOf(ChainProvider);
  });
});
