import { describe, expect, it } from 'vitest';
import { detectClaims, markClaims, reviewClaims } from '../../../src/modules/content-intel/engine/claims';
import { groundClaims } from '../../../src/modules/content-intel/engine/grounding';
import { parseMoney, quantitiesIn, sameQuantity } from '../../../src/modules/content-intel/engine/numbers';

const kinds = (t: string) => detectClaims(t).map((c) => `${c.kind}:${c.text}`);

describe('numbers', () => {
  it('reads Indian money in every spelling as one value', () => {
    const a = parseMoney('₹1.2 Cr')!;
    for (const s of ['1.20 crore', 'Rs. 120 lakh', 'INR 12,000,000', '₹ 1,20,00,000']) expect(sameQuantity(a, parseMoney(s)!), s).toBe(true);
    expect(sameQuantity(a, parseMoney('12 Cr')!)).toBe(false);
    expect(parseMoney('₹12,500 per sq ft')).toEqual({ kind: 'money', value: 12500, per: 'sqft' });
    expect(parseMoney('₹35,000 a month')).toEqual({ kind: 'money', value: 35000, per: 'month' });
  });
  it('finds quantities of one kind in running text', () => {
    expect(quantitiesIn('Cyber City metro is 2.4 km away; the airport 18 km.', 'length')).toHaveLength(2);
  });
});

describe('detectClaims', () => {
  it('flags prices, rates and rents', () => {
    expect(kinds('3 BHK flats from ₹1.2 Cr in Sector 65')).toContain('price:₹1.2 Cr');
    expect(kinds('Asking 95 lakh, negotiable')).toContain('price:95 lakh');
    expect(kinds('Rates average ₹12,500/sq ft')).toContain('price:₹12,500/sq ft');
    expect(kinds('Rent ₹35,000 a month')).toContain('price:₹35,000 a month');
    expect(detectClaims('Prices start at 1.5 crore').map((c) => c.kind)).toContain('price');
  });
  it('flags RERA numbers and any RERA status', () => {
    expect(detectClaims('Registered as RC/REP/HARERA/GGM/339/71/2019/33').map((c) => c.kind)).toEqual(['rera']);
    expect(detectClaims('HRERA registration no. GGM/123/2023/45').map((c) => c.kind)).toEqual(['rera']);
    const approved = detectClaims('The project is RERA approved.');
    expect(approved[0]!.kind).toBe('rera');
    expect(approved[0]!.forbidden).toMatch(/never says/);
    expect(detectClaims('Check the RERA page').map((c) => c.kind)).toEqual(['rera']);
  });
  it('flags distances, travel times and vague proximity', () => {
    expect(kinds('Cyber City metro is 2.4 km away')).toContain('distance:2.4 km');
    expect(kinds('a 5-minute walk to the school')).toEqual(['distance:5-minute walk']);
    expect(kinds('10 minutes from Golf Course Road')).toEqual(['distance:10 minutes from']);
    expect(detectClaims('within walking distance of the market')[0]).toMatchObject({ kind: 'distance', vague: true });
    expect(kinds('300 m from the main road')).toEqual(['distance:300 m']);
  });
  it('flags returns and possession dates', () => {
    expect(detectClaims('expect 8% rental yield').map((c) => c.kind)).toEqual(['returns']);
    expect(detectClaims('assured returns for 3 years').map((c) => c.kind)).toEqual(['returns']);
    expect(detectClaims('Possession by Dec 2026').map((c) => c.kind)).toEqual(['possession']);
    expect(detectClaims('possession expected in Q3 2027').map((c) => c.kind)).toEqual(['possession']);
  });
  it('leaves ordinary listing words alone', () => {
    for (const t of ['3 BHK Flats for Sale in Sector 65, Gurgaon', '2 BHK, 1,450 sq ft, 4th floor', 'Updated in 2026', 'Ready to move flats in Gurgaon', 'Top 10 tips for buyers']) expect(detectClaims(t), t).toEqual([]);
  });
  it('flags counts the site computes, which go stale when frozen in a title', () => {
    expect(kinds('143 Flats for Sale in Sector 65')).toEqual(['count:143 Flats']);
    expect(kinds('20 projects in Sector 21')).toEqual(['count:20 projects']);
    expect(kinds('1,200+ verified listings')).toEqual(['count:1,200+ verified listings']);
  });
  it('explains what to check and marks it in place', () => {
    const r = reviewClaims('Flats from ₹1.2 Cr, 2 km from the metro');
    expect(r.requiresApproval).toBe(true);
    expect(r.reasons.join(' ')).toMatch(/price .*distance/);
    expect(markClaims('Flats from ₹1.2 Cr')).toBe('Flats from [[price: ₹1.2 Cr]]');
    expect(reviewClaims('3 BHK flats in Sector 65').requiresApproval).toBe(false);
  });
});

describe('groundClaims', () => {
  const page = { name: 'page text', text: 'Asking prices start from ₹1.20 crore. The nearest metro, Sector 55-56, is approx. 2.4 km away. Pin code 122011.' };
  it('matches a figure by value even when spelled differently, and catches a dropped qualifier', () => {
    const g = groundClaims('3 BHK at ₹1.2 Cr, 2.4 km from the metro', [page]);
    expect(g.map((x) => x.status)).toEqual(['qualifier_dropped', 'qualifier_dropped']);
    const ok = groundClaims('3 BHK from ₹1.2 Cr, about 2.4 km from the metro', [page]);
    expect(ok.map((x) => x.status)).toEqual(['grounded', 'grounded']);
    expect(ok[0]!.evidence!.excerpt).toContain('1.20 crore');
  });
  it('reports figures nothing backs, and vague claims as vague', () => {
    expect(groundClaims('Only ₹95 lakh', [page])[0]!.status).toBe('not_found');
    expect(groundClaims('walking distance to the metro', [page])[0]!.status).toBe('vague');
  });
});
