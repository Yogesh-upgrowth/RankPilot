import { describe, expect, it } from 'vitest';
import { checkFacts, extractFacts } from '../../../src/modules/page-draft-generator/engine/factGuard';

// the live sector-21 page text, shortened: the pin is the NEAREST post office's, not the sector's
const PAGE = 'Sector 21, Gurgaon: nearest pin codes and public registersPin code 122016 · DundaheraNearest post office plus 2 more. Metro: Cyber City station, 2.4 km away. Prices start from ₹1.2 Cr.';

describe('extractFacts', () => {
  it('finds pin codes, prices, distances, percentages, years and phone numbers', () => {
    const kinds = extractFacts('Pin 122016, from ₹1.2 Cr, 2.4 km, 8% yield, built 2021, call 9876543210').map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(['pin_code', 'price', 'distance', 'percentage', 'year', 'phone']));
  });
  it('does not read a 10-digit phone number as a pin code', () => {
    expect(extractFacts('call 9876543210').map((f) => f.kind)).toEqual(['phone']);
  });
});

describe('checkFacts', () => {
  it('holds a figure that is not on the page, in the context or in the replaced text', () => {
    const r = checkFacts('Sector 21 pin code: 122008.', { pageText: PAGE });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ fact: '122008', issue: 'not_on_page' });
  });

  it('holds the sector-21 case: the page says "nearest" next to the pin, the new text drops it', () => {
    const r = checkFacts('Sector 21, Gurgaon, Haryana pin code: 122016.', { pageText: PAGE });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ fact: '122016', issue: 'qualifier_dropped' });
    expect(r[0]!.detail).toMatch(/nearest/i);
  });

  it('lets the figure through when the new text keeps the qualifier', () => {
    expect(checkFacts('The nearest post office has pin code 122016.', { pageText: PAGE })).toEqual([]);
  });

  it('lets a figure through when the page states it without a qualifier', () => {
    expect(checkFacts('The metro station is 2.4 km away.', { pageText: 'Cyber City station, 2.4 km. Opened daily.'.padEnd(10) })).toEqual([]);
  });

  it('accepts a figure the user supplied as context', () => {
    expect(checkFacts('Call 9876543210.', { pageText: 'No numbers here.', context: 'Sales phone: 9876543210' })).toEqual([]);
  });

  it('does not flag a figure that is already in the text being replaced', () => {
    expect(checkFacts('Pin code 122016.', { pageText: 'Nothing.', before: 'Old text with 122016 in it' })).toEqual([]);
  });

  it('matches prices regardless of spacing and commas', () => {
    expect(checkFacts('Priced at ₹ 1,20,000.', { pageText: 'Price is ₹120000 only.' })).toEqual([]);
  });

  it('returns nothing for text with no figures', () => {
    expect(checkFacts('A short intro about the sector.', { pageText: PAGE })).toEqual([]);
  });
});
