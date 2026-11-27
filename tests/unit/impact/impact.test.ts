import { describe, expect, it } from 'vitest';
import { computeDelta, decideVerdict } from '../../../src/modules/impact-tracker/services/verdict';

const m = (clicks: number, impressions: number, ctr: number, position = 5) => ({ clicks, impressions, ctr, position });

describe('impact verdict', () => {
  it('improved: CTR up 0.5+ points and clicks not down', () => {
    expect(decideVerdict(m(20, 1000, 0.02), m(30, 1000, 0.03)).verdict).toBe('improved');
  });
  it('worse: clicks down more than 20% and impressions not down as much', () => {
    expect(decideVerdict(m(100, 2000, 0.05), m(60, 1900, 0.0316)).verdict).toBe('worse');
  });
  it('no clear change when clicks fall only because impressions fell as much', () => {
    expect(decideVerdict(m(100, 2000, 0.05), m(60, 1200, 0.05)).verdict).toBe('no clear change');
  });
  it('too little data under 30 impressions in either window', () => {
    expect(decideVerdict(m(1, 10, 0.1), m(9, 900, 0.01)).verdict).toBe('too little data');
    expect(decideVerdict(m(9, 900, 0.01), m(1, 29, 0.03)).verdict).toBe('too little data');
  });
  it('computes ctr change in percentage points and position change', () => {
    expect(computeDelta(m(10, 500, 0.02, 8), m(15, 500, 0.03, 6))).toEqual({ clicks: 5, impressions: 0, ctrPercentagePoints: 1, position: -2 });
  });
});
