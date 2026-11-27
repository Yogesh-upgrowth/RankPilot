import { describe, expect, it } from 'vitest';
import { applyChanges } from '../../../src/modules/draft-reauditor/engine/applyChanges';

const ch = { id: 'c1', recommendationId: 'r1', type: 'insert_section', target: '<h1>', before: null, after: 'Sector 21, Gurgaon pin code: 122016.' };

describe('applyChanges insert under <h1>', () => {
  it('inserts directly after the first h1 (exact)', () => {
    const r = applyChanges('<html><head></head><body><main><h1>Sector 21</h1><p>Intro</p><h2>More</h2></main></body></html>', [ch]);
    expect(r.applied[0]).toMatchObject({ applied: true, placement: 'exact' });
    expect(r.html).toContain('<h1>Sector 21</h1><p>Sector 21, Gurgaon pin code: 122016.</p><p>Intro</p>');
  });

  it('falls back to the approximate placement without an h1', () => {
    const r = applyChanges('<html><body><main><h2>More</h2></main></body></html>', [ch]);
    expect(r.applied[0]).toMatchObject({ applied: true, placement: 'approximate' });
    expect(r.html).toContain('pin code: 122016.');
  });
});
