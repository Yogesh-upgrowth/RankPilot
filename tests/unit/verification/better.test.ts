import { describe, expect, it } from 'vitest';
import { aboutItself, belongs, descriptionFine, notBetter, spread, titleFine } from '../../../src/modules/verification/better';

const S = 'https://www.homzrealtor.com';
const title = (path: string, before: string | null, after: string, more: object = {}) => notBetter({ type: 'replace_title', before, after, url: `${S}${path}`, ...more });

describe('the first live pull request: 15 changes, one of them an improvement', () => {
  const P = '/project-listing/gurgaon';
  it.each([
    ['another name put first', `${P}/sectors/sector-37d`, 'Sector 37D Gurgaon: Map, Societies, Flat Prices & Pin Codes', 'BPTP Park Generations Sector 37D Gurgaon', 'It starts with something else'],
    ['words taken away', `${P}/sectors/sector-70`, 'Sector 70 Gurgaon: Map, Societies, Flat Prices & Pin Codes', 'Sector 70 Gurgaon: Map, Societies and Flat Prices', 'It only takes words away'],
    ['the place left out', `${P}/dlf-alameda-independent-floors`, 'DLF Alameda Independent Floors, Sector 73 Gurgaon – Price', 'DLF Alameda Independent Floors Gurgaon: Price', 'It leaves out what the page is about'],
    ['a trending topic instead of the page', `${P}/godrej-icon`, 'Godrej Icon, Sector 88A Gurgaon – Price List & Location', 'Godrej Icon – pre launch projects in Gurgaon', 'It leaves out what the page is about'],
    ['a trending topic first', `${P}/godrej-habitat`, 'Godrej Habitat, Sector 3 Gurgaon – Price List & Location', 'Pre launch projects in Gurgaon – Godrej Habitat, Sector 3', 'It starts with something else'],
    ['the wrong kind of page', `${P}/godrej-summit`, 'Godrej Summit, Sector 104 Gurgaon – Price List & Location', 'Godrej Summit – Real Estate Company in Gurgaon, Sector 104', 'It swaps words without a reason'],
    ['empty words for useful ones', `${P}/sobha-altus`, 'Sobha Altus, Sector 106 Gurgaon – Price List & Location', 'Sobha Altus Sector 106 Gurgaon | Sobha Residential Project', 'It swaps words without a reason'],
    ['the same on the next page', `${P}/godrej-astra`, 'Godrej Astra, Sector 54 Gurgaon – Price List & Location', 'Godrej Astra Gurgaon | Real Estate Project in Sector 54', 'It swaps words without a reason'],
    ['a broad search first', `${P}/raheja-maheshwara`, 'Raheja Maheshwara, Gurgaon – Price, Resale & Rent', 'House in Gurgaon: Raheja Maheshwara Price & Resale', 'It starts with something else'],
    ['a broad search instead of the page', `${P}/adani-oyster-greens`, 'Adani Oyster Greens, Sector 102 Gurgaon – Price & Location', 'Adani Oyster Greens – house in gurugram for sale, Sector 102', 'It leaves out what the page is about'],
    ['a guess for what works', `${P}/adani-veris`, 'Adani Veris, Sector 56 Gurgaon – Price List & Location', 'Adani Veris, Sector 56 Gurgaon – 4 BHK House Prices & Details', 'It swaps words without a reason'],
  ])('%s', (_n, path, before, after, why) => {
    expect(title(path, before, after)?.title).toBe(why);
    // the broad searches these came from are no evidence for a page about one project
    expect(title(path, before, after, { searches: ['house in gurgaon', 'pre launch projects in gurgaon', 'real estate company in gurgaon'] })?.title).toBe(why);
  });
  it('the one that keeps everything and adds the sizes stays', () => {
    expect(title(`${P}/adani-samsara-arya`, 'Adani Samsara Arya, Sector 60 Gurgaon – Price List', 'Adani Samsara Arya Sector 60 Gurgaon Price List | Buy 3 & 4 BHK')).toBeNull();
  });

  it('says which words are missing', () => {
    expect(title('/x/dlf-alameda-independent-floors', 'DLF Alameda Independent Floors, Sector 73 Gurgaon – Price', 'DLF Alameda Independent Floors Gurgaon: Price')!.detail).toContain('“Sector 73”');
    expect(title('/sectors/sector-70', 'Sector 70 Gurgaon: Map, Societies, Flat Prices & Pin Codes', 'Sector 70 Gurgaon: Map, Societies and Flat Prices')!.detail).toContain('“Pin Codes”');
  });
  it('a state the page does not claim is refused, one it does claim is not', () => {
    const t = ['Godrej Icon, Sector 88A Gurgaon – Price List & Location', 'Godrej Icon, Sector 88A Gurgaon: Pre-Launch Price List & Location'] as const;
    expect(title('/godrej-icon', ...t, { pageText: 'Godrej Icon is a residential project.' })!.title).toBe('It claims something the page does not say');
    expect(title('/godrej-icon', ...t, { pageText: 'Godrej Icon is a pre launch project.' })).toBeNull();
    expect(title('/godrej-icon', ...t)).toBeNull(); // the page is not known: claims are not judged
  });
  it('text that sends the visitor elsewhere, or repeats the page', () => {
    const add = (after: string, pageText: string | null = null) => notBetter({ type: 'insert_section', before: null, after, url: `${S}${P}/godrej-summit`, pageText })?.title ?? null;
    expect(add('Photos and plans\n\nPhotos and detailed floor plans for Godrej Summit are available in the official brochure and the floor‑plan section of the project page.')).toBe('It talks about the page instead of its subject');
    const own = 'Adani Oyster Greens floor plans, brochure and construction status. Adani Oyster Greens documents come from the developer and change with each launch phase. Request the current version and an advisor sends it.';
    expect(add(own, `Welcome. ${own} More below.`)).toBe('The page says this already');
    expect(add('Is Godrej Summit ready? Yes: the towers in Sector 104 are finished and people live there.', 'Godrej Summit, Sector 104. The towers are finished. People live there.')).toBeNull();
  });
  it('text about the page instead of its subject', () => {
    const after = 'This heading shows which developers own DTCP licences in Sector 86. The accompanying table lists each developer and the count of licences they hold. It helps readers identify the most active builders in the area.';
    expect(notBetter({ type: 'insert_section', before: null, after, url: `${S}/dtcp-licensed-colonies-gurgaon/sector-86` })!.title).toBe('It talks about the page instead of its subject');
    expect(aboutItself('Three developers hold licences in Sector 86: Pyramid Infratech has four, the most.')).toBeNull();
    expect(aboutItself('This page lists all colonies.', 'Welcome. This page lists all colonies!')).toBeNull(); // the page's own words
    expect(aboutItself('Our tool helps users track time across projects.')).toBeNull();
  });
});

describe('real improvements pass, on any kind of website', () => {
  it.each([
    ['searched words added', `${S}/sectors/sector-37d`, 'Sector 37D Gurgaon: Map, Societies, Flat Prices & Pin Codes', 'Sector 37D Gurgaon: Flats for Sale, Map, Prices & Pin Codes', ['sector 37d gurgaon flats for sale']],
    ['a title too short', 'https://acme-dental.co.uk/', 'Home', 'Dental Clinic in Leeds: Check-ups and Implants', []],
    ['a title too long', 'https://shoeshop.example/running-shoes', 'Buy Running Shoes Online | Best Running Shoes for Men and Women at Low Prices | ShoeShop', 'Running Shoes for Men and Women | ShoeShop', []],
    ['no title yet', 'https://shoeshop.example/p/83921', null, 'Trail Shoe X4: Sizes, Weight and Grip', []],
    ['a short title replaced', 'https://homes.example/wakad', 'Wakad flats', '2 & 3 BHK Flats for Sale in Wakad, Pune | Homes', []],
    ['an address that says nothing', 'https://shoeshop.example/p/83921', 'Trail Shoe X4 – Sizes and Colours', 'Trail Shoe X4 – Sizes, Colours, Weight and Grip', []],
    ['more said, nothing lost', 'https://tool.example/pricing', 'Pricing for Teams and Companies', 'Pricing for Teams and Companies: Plans and Limits', ['tool pricing']],
    ['led by what people type', `${S}/sectors/sector-70`, 'Sector 70 Gurgaon: Map, Societies and Flat Prices', 'Flats for Sale in Sector 70 Gurgaon: Map, Societies, Prices', ['flats for sale in sector 70 gurgaon']],
  ])('%s', (_n, url, before, after, searches) => expect(notBetter({ type: 'replace_title', before, after, url, searches })).toBeNull());

  it('knows the subject from the title where the address says nothing', () => {
    const to = (after: string) => notBetter({ type: 'replace_title', before: 'Trail Shoe X4 – Sizes and Colours', after, url: 'https://shoeshop.example/p/83921' })?.title;
    expect(to('Best Running Shoes for Men – Sizes and Colours')).toBe('It leaves out what the page is about');
    const c = spread(['https://shoeshop.example/p/83921']);
    expect(belongs('trail shoe x4 weight', 'https://shoeshop.example/p/83921', c, 'Trail Shoe X4 – Sizes and Colours')).toBe(true);
    expect(belongs('running shoes for men', 'https://shoeshop.example/p/83921', c, 'Trail Shoe X4 – Sizes and Colours')).toBe(false);
    expect(titleFine('Trail Shoe X4 – Sizes and Colours', 'https://shoeshop.example/p/83921', ['running shoes'])).toBe(true);
  });
  it('keeps the words people search for', () => {
    expect(title('/sectors/sector-70', 'Sector 70 Gurgaon: Map, Societies, Flat Prices & Pin Codes', 'Sector 70 Gurgaon: Map, Societies, Flat Prices & Reviews', { searches: ['sector 70 gurgaon pin code'] })!.title).toBe('It drops words people search for');
    expect(title('/sectors/sector-70', 'Sector 70 Gurgaon: Map, Societies, Flat Prices & Pin Codes', 'Sector 70 Gurgaon: Map, Societies, Flat Prices & Reviews', { searches: ['sector 70 gurgaon'] })!.title).toBe('It swaps words without a reason');
  });
  it('descriptions name the page and keep its main search', () => {
    const d = (before: string | null, after: string, searches: string[] = []) => notBetter({ type: 'replace_meta_description', before, after, url: `${S}/sectors/sector-70`, h1: 'Sector 70 Gurgaon', searches });
    expect(d(null, 'See the map, the societies and the pin codes of Sector 70 in Gurgaon, with the roads around it.')).toBeNull();
    expect(d(null, 'Find the best homes for your family with maps and more, all in one place for you today.')!.title).toBe('It does not say what the page is about');
    expect(d('Sector 70 Gurgaon flats: societies, prices and the way to the metro, in one overview of the sector.', 'Sector 70 Gurgaon: societies, prices and the way to the metro, in one overview of the sector.', ['sector 70 flats'])!.detail).toContain('“flats”');
  });
});

describe('what needs no new wording, and which page a search belongs to', () => {
  it('a title that names the page and holds its main search is left alone', () => {
    const t = 'Sector 37D Gurgaon: Map, Societies, Flat Prices & Pin Codes';
    expect(titleFine(t, `${S}/sectors/sector-37d`, ['sector 37d gurgaon'])).toBe(true);
    expect(titleFine(t, `${S}/sectors/sector-37d`, ['sector 37d gurgaon rent'])).toBe(false);
    expect(titleFine('Home', S)).toBe(false);
    expect(titleFine(null, S)).toBe(false);
    expect(descriptionFine('Map, societies, prices and pin codes of Sector 37D in Gurgaon, with the roads and schools around it.', `${S}/sectors/sector-37d`, ['sector 37d gurgaon'])).toBe(true);
  });
  it('a broad search is not about one item, a search for the item is', () => {
    const urls = ['godrej-icon', 'godrej-habitat', 'godrej-air', 'godrej-meridien', 'dlf-the-camellias', 'dlf-alameda-independent-floors', 'sector-37d', 'sector-70', 'sector-86', 'sector-88a'].map((x) => `${S}/project-listing/gurgaon/${x}`);
    const c = spread(urls);
    const b = (q: string, x: string) => belongs(q, `${S}/project-listing/gurgaon/${x}`, c);
    expect([b('pre launch projects in gurgaon', 'godrej-icon'), b('godrej projects in gurgaon', 'godrej-habitat'), b('bptp park generations', 'sector-37d'), b('sector 38 flats', 'sector-37d')]).toEqual([false, false, false, false]);
    expect([b('godrej icon price', 'godrej-icon'), b('camellias price', 'dlf-the-camellias'), b('sector 70 gurgaon flats price', 'sector-70')]).toEqual([true, true, true]);
  });
});
