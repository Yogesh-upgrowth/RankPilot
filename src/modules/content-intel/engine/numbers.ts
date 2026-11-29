/**
 * Numbers as Indian property text writes them, turned into comparable values. "₹1.2 Cr", "1.20 crore", "Rs 120 lakh" and
 * "12,000,000" are the same price; "2.4 km" and "2,400 m" the same distance. Grounding compares these values, never the
 * spelling, so a claim is matched to the page even when it is worded differently, and a figure that only looks similar
 * ("1.2 Cr" against "12 Cr") is not.
 */

export type Quantity =
  | { kind: 'money'; value: number; per: 'total' | 'sqft' | 'sqm' | 'sqyd' | 'month' | 'year' }
  | { kind: 'length'; metres: number }
  | { kind: 'duration'; minutes: number }
  | { kind: 'percent'; value: number }
  | { kind: 'area'; sqft: number };

const MULT: Record<string, number> = {
  cr: 1e7, crs: 1e7, crore: 1e7, crores: 1e7,
  l: 1e5, lac: 1e5, lacs: 1e5, lakh: 1e5, lakhs: 1e5, lkh: 1e5,
  k: 1e3, thousand: 1e3,
  mn: 1e6, million: 1e6,
  bn: 1e9, billion: 1e9,
};

const PER: [RegExp, Exclude<Extract<Quantity, { kind: 'money' }>['per'], 'total'>][] = [
  [/(?:\/|per|a)\s*(?:sq\.?\s*ft|sqft|sq\.?\s*feet|square\s*f(?:ee|oo)t|psf)\b/i, 'sqft'],
  [/(?:\/|per|a)\s*(?:sq\.?\s*m(?:tr|eter|etre)?s?|sqm|square\s*met(?:er|re)s?)\b/i, 'sqm'],
  [/(?:\/|per|a)\s*(?:sq\.?\s*y(?:ar)?ds?|sq\.?\s*yd|square\s*yards?|gaj)\b/i, 'sqyd'],
  [/(?:\/|per|a)\s*(?:month|mo|mth|pm)\b|\bmonthly\b|\bp\.m\.?/i, 'month'],
  [/(?:\/|per|a)\s*(?:year|yr|annum|pa)\b|\bannually\b|\bp\.a\.?/i, 'year'],
];

/** "1,23,456.5" (Indian grouping) or "123,456.5" or "1.2" -> number. */
export function parseNumber(raw: string): number | null {
  const s = raw.replace(/[,\s]/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;

/** A money amount: currency mark and/or a crore/lakh word, with an optional "per sq ft / month" tail. */
export function parseMoney(text: string): Extract<Quantity, { kind: 'money' }> | null {
  const m = new RegExp(String.raw`(?:₹|\brs\.?|\binr)?\s*(${NUM})\s*(crores?|crs?|cr|lakhs?|lacs?|lac|lkh|l|k|thousand|mn|million|bn|billion)?\b`, 'i').exec(text);
  if (!m) return null;
  const n = parseNumber(m[1]!);
  if (n === null) return null;
  const unit = (m[2] ?? '').toLowerCase().replace(/\.$/, '');
  const value = n * (MULT[unit] ?? 1);
  const tail = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 24);
  const per = PER.find(([re]) => re.test(tail))?.[1] ?? 'total';
  return { kind: 'money', value, per };
}

export function parseLength(text: string): Extract<Quantity, { kind: 'length' }> | null {
  const m = new RegExp(String.raw`(${NUM})\s*-?\s*(kms?|kilomet(?:er|re)s?|mtrs?|met(?:er|re)s?|m|miles?|mi)\b`, 'i').exec(text);
  if (!m) return null;
  const n = parseNumber(m[1]!);
  if (n === null) return null;
  const u = m[2]!.toLowerCase();
  const metres = /^k/.test(u) ? n * 1000 : /^mi/.test(u) ? n * 1609.344 : n;
  return { kind: 'length', metres };
}

export function parseDuration(text: string): Extract<Quantity, { kind: 'duration' }> | null {
  const m = new RegExp(String.raw`(${NUM})\s*(?:-\s*)?(mins?|minutes?|hrs?|hours?)\b`, 'i').exec(text);
  if (!m) return null;
  const n = parseNumber(m[1]!);
  if (n === null) return null;
  return { kind: 'duration', minutes: /^h/i.test(m[2]!) ? n * 60 : n };
}

export function parsePercent(text: string): Extract<Quantity, { kind: 'percent' }> | null {
  const m = new RegExp(String.raw`(${NUM})\s*(?:%|per\s*cent|percent)`, 'i').exec(text);
  const n = m ? parseNumber(m[1]!) : null;
  return n === null ? null : { kind: 'percent', value: n };
}

export function parseArea(text: string): Extract<Quantity, { kind: 'area' }> | null {
  const m = new RegExp(String.raw`(${NUM})\s*(sq\.?\s*ft|sqft|square\s*f(?:ee|oo)t|sq\.?\s*m(?:tr|eter|etre)?s?|sqm|sq\.?\s*y(?:ar)?ds?|sq\.?\s*yd|gaj|acres?)\b`, 'i').exec(text);
  if (!m) return null;
  const n = parseNumber(m[1]!);
  if (n === null) return null;
  const u = m[2]!.toLowerCase();
  const sqft = /acre/.test(u) ? n * 43560 : /y/.test(u) || u === 'gaj' ? n * 9 : /m/.test(u) && !/ft|feet|foot/.test(u) ? n * 10.7639 : n;
  return { kind: 'area', sqft };
}

/** Two quantities are the same figure when they measure the same thing and differ by at most `tolerance` (relative). */
export function sameQuantity(a: Quantity, b: Quantity, tolerance = 0.005): boolean {
  if (a.kind !== b.kind) return false;
  const close = (x: number, y: number) => Math.abs(x - y) <= Math.max(Math.abs(x), Math.abs(y)) * tolerance;
  switch (a.kind) {
    case 'money':
      return a.per === (b as typeof a).per && close(a.value, (b as typeof a).value);
    case 'length':
      return close(a.metres, (b as typeof a).metres);
    case 'duration':
      return close(a.minutes, (b as typeof a).minutes);
    case 'percent':
      return close(a.value, (b as typeof a).value);
    case 'area':
      return close(a.sqft, (b as typeof a).sqft);
  }
}

/** Every quantity of one kind in a text (used to look for a claim's figure on the page). */
export function quantitiesIn(text: string, kind: Quantity['kind']): Quantity[] {
  const out: Quantity[] = [];
  const parse = { money: parseMoney, length: parseLength, duration: parseDuration, percent: parsePercent, area: parseArea }[kind] as (t: string) => Quantity | null;
  const starts = new RegExp(String.raw`(?:₹|\brs\.?\s*|\binr\s*)?\d`, 'gi');
  for (const m of text.matchAll(starts)) {
    const at = m.index ?? 0;
    if (at > 0 && /[\d.,]/.test(text[at - 1]!)) continue; // inside a number already read
    const q = parse(text.slice(at, at + 48));
    if (q) out.push(q);
  }
  return out;
}
