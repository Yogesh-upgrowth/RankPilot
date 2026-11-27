import { describe, expect, it } from 'vitest';
import { plausibleLabel } from '../../../src/modules/page-draft-generator/engine/table';

describe('plausibleLabel: a table row must be named like a name', () => {
  it('accepts project and place names, with an optional short number', () => {
    for (const l of ['Godrej Verano', 'Sector 45', 'DLF Phase', 'Sobha Strada', 'Tower A 12']) expect(plausibleLabel(l), l).toBe(true);
  });
  it('rejects fragments of figures and symbols (a real run produced "Lakh28~" and "Cr67~")', () => {
    for (const l of ['Lakh28~', 'Cr67~', 'Cr104~', 'Lakh', '28~', '9%', 'Crore 5', '', 'sq ft']) expect(plausibleLabel(l), l).toBe(false);
  });
});
