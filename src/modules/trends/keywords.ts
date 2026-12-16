/**
 * The topics RankPilot looks at by itself: real estate searches for Gurgaon, in groups. Each run picks a few at random
 * from those not looked at lately, so over time every one is covered. Add or remove lines freely; nothing else changes.
 */
export const GURGAON_KEYWORDS: { group: string; keywords: string[] }[] = [
  {
    group: 'Sectors',
    keywords: ['Sector 56 Gurgaon', 'Sector 57 Gurgaon', 'Sector 65 Gurgaon', 'Sector 67 Gurgaon', 'Sector 70 Gurgaon', 'Sector 79 Gurgaon', 'Sector 81 Gurgaon', 'Sector 82 Gurgaon', 'Sector 84 Gurgaon', 'Sector 89 Gurgaon', 'Sector 95 Gurgaon', 'Sector 102 Gurgaon', 'Sector 104 Gurgaon', 'Sector 106 Gurgaon', 'Sector 108 Gurgaon', 'Sector 109 Gurgaon', 'Sector 112 Gurgaon'],
  },
  {
    group: 'Roads and areas',
    keywords: ['Golf Course Road Gurgaon property', 'Golf Course Extension Road Gurgaon', 'Dwarka Expressway Gurgaon property', 'Sohna Road Gurgaon property', 'Southern Peripheral Road Gurgaon', 'New Gurgaon property', 'MG Road Gurgaon property'],
  },
  {
    group: 'Developers',
    keywords: ['DLF projects Gurgaon', 'M3M projects Gurgaon', 'Godrej Properties Gurgaon', 'Signature Global Gurgaon', 'Emaar Gurgaon', 'Smartworld Gurgaon', 'Sobha Gurgaon', 'Tata Housing Gurgaon', 'Ireo Gurgaon', 'Experion Gurgaon', 'Elan Gurgaon', 'Adani Realty Gurgaon', 'Whiteland Gurgaon'],
  },
  {
    group: 'Kinds of property',
    keywords: ['2 BHK flats in Gurgaon', '3 BHK flats in Gurgaon', '4 BHK apartments in Gurgaon', 'luxury apartments in Gurgaon', 'affordable housing in Gurgaon', 'ready to move flats in Gurgaon', 'new launch projects in Gurgaon', 'plots in Gurgaon', 'builder floors in Gurgaon', 'villas in Gurgaon', 'commercial office space in Gurgaon', 'flats for rent in Gurgaon', 'PG in Gurgaon'],
  },
  {
    group: 'Buying questions',
    keywords: ['is Gurgaon good for property investment', 'Gurgaon property price trends', 'best societies in Gurgaon', 'how to check RERA registration Gurgaon', 'home loan for flat in Gurgaon', 'resale flats in Gurgaon'],
  },
];

export const ALL_KEYWORDS: { group: string; keyword: string }[] = GURGAON_KEYWORDS.flatMap((g) => g.keywords.map((keyword) => ({ group: g.group, keyword })));

/**
 * Starting phrases for Discover. A run takes a couple at random, asks Google's search box what people type after each
 * (one letter at a time), and the real searches that come back become the topics. Nothing here is a topic itself.
 */
export const DISCOVER_SEEDS = [
  'gurgaon property',
  'flats in gurgaon',
  'gurgaon real estate',
  'new launch gurgaon',
  'apartments in gurgaon',
  'villas in gurgaon',
  'plots in gurgaon',
  'commercial property gurgaon',
  'ready to move flats gurgaon',
  'builder floor gurgaon',
  'luxury apartments gurgaon',
  'affordable housing gurgaon',
  'flats for rent in gurgaon',
  '3 bhk flats gurgaon',
  'sector gurgaon property',
  'new gurgaon projects',
];
