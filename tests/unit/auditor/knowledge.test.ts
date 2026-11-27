import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AI_RULE_IDS } from '../../../src/modules/seo-auditor/ai/aiAssist';
import { EVALUATORS } from '../../../src/modules/seo-auditor/evaluators';
import { DEFAULT_KB_DIR, KnowledgeBaseError, getKnowledgeBase, loadKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { SEO_SCORE_CATEGORIES } from '../../../src/modules/seo-auditor/types';

const kb = getKnowledgeBase();

describe('knowledge base', () => {
  it('loads, is versioned, and every rule has an official Google source', () => {
    expect(kb.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(kb.rules.length).toBeGreaterThanOrEqual(50);
    for (const r of kb.rules) {
      const s = kb.sources.get(r.sourceId);
      expect(s, `${r.id} source`).toBeDefined();
      expect(s!.url, r.id).toMatch(/^https:\/\/developers\.google\.com\/(search|crawling)\//);
      expect(r.googleSays.length, `${r.id} googleSays`).toBeGreaterThan(20);
      expect(r.lastVerifiedAt, r.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('includes all nine primary sources the project brief lists', () => {
    const primary = [...kb.sources.values()].filter((s) => s.tier === 'primary').map((s) => s.url);
    for (const u of [
      'https://developers.google.com/search/docs',
      'https://developers.google.com/search/docs/essentials',
      'https://developers.google.com/search/docs/fundamentals/seo-starter-guide',
      'https://developers.google.com/search/docs/fundamentals/creating-helpful-content',
      'https://developers.google.com/search/docs/essentials/spam-policies',
      'https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics',
      'https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data',
      'https://developers.google.com/search/docs/appearance/ai-features',
      'https://developers.google.com/search/docs/fundamentals/ai-optimization-guide',
    ]) expect(primary).toContain(u);
  });

  it('has a deterministic evaluator (or an AI verdict path) for every rule, and none for unknown ids', () => {
    for (const r of kb.rules) {
      if (r.validationType === 'ai_assisted') expect(AI_RULE_IDS as readonly string[], r.id).toContain(r.id);
      else expect(EVALUATORS[r.id], `evaluator for ${r.id}`).toBeTypeOf('function');
    }
    const ids = new Set(kb.rules.map((r) => r.id));
    for (const id of Object.keys(EVALUATORS)) expect(ids.has(id), `${id} has no rule`).toBe(true);
  });

  it('classifies honestly: informational and spam rules are never scored; unverifiable kinds are not automated', () => {
    for (const r of kb.rules) {
      if (r.severity === 'informational') expect(r.scoring, r.id).toEqual({ seo: false, aio: false });
      if (r.category === 'spam_policies') expect(r.scoring.seo || r.scoring.aio, r.id).toBe(false);
      if (r.validationType === 'manual' || r.validationType === 'not_reliably_verifiable') expect(r.limitations, r.id).toBeTruthy();
    }
  });

  it('category weights cover exactly the SEO score categories and total 100', () => {
    expect(Object.keys(kb.scoring.seoCategoryWeights).sort()).toEqual([...SEO_SCORE_CATEGORIES].sort());
    expect(Object.values(kb.scoring.seoCategoryWeights).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('does not encode myths Google explicitly says to ignore', () => {
    const text = JSON.stringify(kb.rules.map((r) => `${r.id} ${r.name} ${r.description}`)).toLowerCase();
    for (const myth of ['llms.txt', 'keyword density', 'exactly one h1', 'ideal word count', 'chunk']) {
      // these may only appear in text that says NOT to require them
      for (const r of kb.rules) {
        const t = `${r.name} ${r.description}`.toLowerCase();
        if (t.includes(myth)) expect(t, `${r.id} mentions "${myth}"`).toMatch(/no |not |never|without|does not|do not/);
      }
    }
    expect(text).not.toContain('google ranking score of');
  });
});

describe('knowledge base loader validation', () => {
  const copyKb = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-'));
    fs.cpSync(DEFAULT_KB_DIR, dir, { recursive: true });
    return dir;
  };

  it('rejects a rule that cites an unknown source', () => {
    const dir = copyKb();
    const f = path.join(dir, 'rules', 'on-page-seo.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.rules[0].sourceId = 'made-up-source';
    fs.writeFileSync(f, JSON.stringify(j));
    expect(() => loadKnowledgeBase(dir)).toThrow(KnowledgeBaseError);
  });

  it('rejects a source that is not an official Google Search URL', () => {
    const dir = copyKb();
    const f = path.join(dir, 'sources.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.sources[0].url = 'https://some-seo-blog.example.com/rules';
    fs.writeFileSync(f, JSON.stringify(j));
    expect(() => loadKnowledgeBase(dir)).toThrow();
  });

  it('rejects duplicate rule ids and a scored informational rule', () => {
    const dir = copyKb();
    const f = path.join(dir, 'rules', 'on-page-seo.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.rules.push({ ...j.rules[0] });
    fs.writeFileSync(f, JSON.stringify(j));
    expect(() => loadKnowledgeBase(dir)).toThrow(/Duplicate rule id/);

    const dir2 = copyKb();
    const f2 = path.join(dir2, 'rules', 'on-page-seo.json');
    const j2 = JSON.parse(fs.readFileSync(f2, 'utf8'));
    const info = j2.rules.find((r: any) => r.severity === 'informational');
    info.scoring = { seo: true, aio: false };
    fs.writeFileSync(f2, JSON.stringify(j2));
    expect(() => loadKnowledgeBase(dir2)).toThrow(/informational/);
  });

  it('can disable a rule through the JSON file without touching code', () => {
    const dir = copyKb();
    const f = path.join(dir, 'rules', 'on-page-seo.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.rules.find((r: any) => r.id === 'ONP-010').enabled = false;
    fs.writeFileSync(f, JSON.stringify(j));
    expect(loadKnowledgeBase(dir).rules.find((r) => r.id === 'ONP-010')!.enabled).toBe(false);
  });
});
