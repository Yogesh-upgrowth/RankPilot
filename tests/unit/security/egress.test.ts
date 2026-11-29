import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { BaseProvider } from '../../../src/modules/content-generation/providers/base';
import type { LLMGenerationRequest, LLMGenerationResult } from '../../../src/modules/content-generation/providers/interfaces';
import { assertAiAllowed, scrubOutbound } from '../../../src/shared/security/egress';

describe('outbound prompt scrubbing', () => {
  it('removes credentials of every common shape', () => {
    const t = [
      'key gsk_abcdefghijklmnopqrstuvwxyz0123 and ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ01',
      'mongodb+srv://admin:SuperSecret1@cluster0.example.net/db',
      'token: abcdefghijklmnop',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijklmnop',
      'https://x.test/a?api_key=zzzz1234&x=1',
    ].join('\n');
    const { text, redactions } = scrubOutbound(t);
    for (const secret of ['gsk_abc', 'ghp_ABC', 'SuperSecret1', 'abcdefghijklmnop', 'MIIEow', 'eyJhbGci', 'zzzz1234']) expect(text).not.toContain(secret);
    expect(text).toContain('mongodb+srv://[redacted]@cluster0.example.net/db');
    expect(redactions.secrets).toBeGreaterThanOrEqual(6);
  });

  it('removes e-mail addresses and phone numbers but keeps prices, pin codes, years and RERA numbers', () => {
    const page = 'Call +91 98765 43210 or 0124-4567890, mail sales@homz.example. 3 BHK from ₹1,25,00,000 in Sector 76, pin 122004, possession 2027, RERA GGM/412/144/2020/108.';
    const { text, redactions } = scrubOutbound(page);
    expect(text).not.toMatch(/98765|4567890|sales@/);
    expect(text).toContain('[phone]');
    expect(text).toContain('[email]');
    for (const kept of ['₹1,25,00,000', '122004', '2027', 'GGM/412/144/2020/108', 'Sector 76']) expect(text).toContain(kept);
    expect(redactions).toMatchObject({ emails: 1, phones: 2 });
  });

  it('removes Search Console figures quoted in recommendations', () => {
    const rec = 'This page had 900 impressions and 2 clicks at average position 3.2 (CTR 0.2%) in the last 90 days.';
    const { text, redactions } = scrubOutbound(rec);
    expect(text).not.toMatch(/900|3\.2|0\.2%/);
    expect(text).toContain('[n] impressions');
    expect(redactions.searchData).toBeGreaterThanOrEqual(3);
  });

  it('leaves ordinary page text alone', () => {
    const plain = 'Spacious 3 BHK apartments near Golf Course Road with clubhouse and 24x7 security.';
    expect(scrubOutbound(plain)).toEqual({ text: plain, redactions: { secrets: 0, emails: 0, phones: 0, searchData: 0 } });
  });
});

class CapturingProvider extends BaseProvider {
  readonly name = 'groq';
  readonly model = 'test-model';
  seen: LLMGenerationRequest[] = [];
  constructor(readonly synthetic = false) {
    super();
  }
  protected async callProvider(r: LLMGenerationRequest): Promise<LLMGenerationResult> {
    this.seen.push(r);
    return { text: '{}', provider: this.name, model: this.model, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop' };
  }
}

describe('the provider choke point', () => {
  const saved = config.privacy.aiEgress;
  afterEach(() => { config.privacy.aiEgress = saved; });

  it('sends the scrubbed prompt, never the original', async () => {
    const p = new CapturingProvider();
    await p.generateText({ task: 'page_draft', system: 'secret: abcdefghijklmn', prompt: 'Email owner@site.example; 950 impressions at position 4.1' });
    expect(p.seen).toHaveLength(1);
    expect(p.seen[0]!.prompt).not.toMatch(/owner@site|950|4\.1/);
    expect(p.seen[0]!.system).not.toContain('abcdefghijklmn');
  });

  it('refuses to send anything when the data policy turns AI off', async () => {
    config.privacy.aiEgress = false;
    const p = new CapturingProvider();
    await expect(p.generateText({ task: 'page_draft', system: 's', prompt: 'p' })).rejects.toMatchObject({ code: 'AI_EGRESS_OFF' });
    expect(p.seen).toHaveLength(0);
    expect(() => assertAiAllowed('seo_audit')).toThrow(/AI_EGRESS=off/);
  });

  it('does not touch prompts of a synthetic (mock) provider, which sends nothing anywhere', async () => {
    config.privacy.aiEgress = false;
    const p = new CapturingProvider(true);
    await p.generateText({ task: 'page_draft', system: 's', prompt: 'mail a@b.example' });
    expect(p.seen[0]!.prompt).toBe('mail a@b.example');
  });
});
