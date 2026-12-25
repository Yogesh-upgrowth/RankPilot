import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../src/config';
import { HandoffDoc } from '../src/modules/handoff/models';
import { API } from './fake-github';

/** A small Next.js site and change packs for it, for the tests of the pull request flow. */
export const SITE = 'https://www.acme.test';
export const ROUTE = (name: string) => `import x from "@/lib/x";\n\nexport async function generateMetadata() {\n  return { title: "${name}" };\n}\n\nexport default async function Page() {\n  return <main>${name}</main>;\n}\n`;
export const FILES = {
  'package.json': '{}\n',
  'tsconfig.json': '{}\n',
  'lib/x.ts': 'export default 1;\n',
  'app/layout.tsx': 'export const metadata = { title: { template: "%s | Acme", default: "Acme" } };\nexport default function L({ children }) { return children; }\n',
  'app/page.tsx': ROUTE('Home'),
  'app/homes/[slug]/page.tsx': ROUTE('Homes'),
  'app/rates/[slug]/page.tsx': ROUTE('Rates'),
  'app/shops/[slug]/page.tsx': ROUTE('Shops'),
};
export const PAGES = 'lib/rankpilot/pages/';

let packs = 0;
export type Change = { type?: string; before?: string | null; after: string };
/** A hand-off pack with these pages and changes, as the re-audit step makes one. */
export async function pack(pages: Record<string, Change[]>): Promise<string> {
  let n = 0;
  const report = {
    pages: Object.entries(pages).map(([path, changes]) => ({
      pageUrl: `${SITE}${path}`,
      recommendations: [],
      needsAPerson: [],
      changes: changes.map((c) => ({ changeId: `CHG-${String(++n).padStart(3, '0')}`, recommendationId: 'REC-001', type: c.type ?? 'replace_title', before: c.before ?? null, after: c.after, target: null, placement: null, verdict: { status: 'verified', doNotPublish: false, explanation: '', outcome: 'improved' }, instructions: '', html: null, decision: 'pending', note: null, decidedAt: null })),
    })),
  };
  const id = String(++packs).padStart(24, 'a');
  await HandoffDoc.create({ _id: new mongoose.Types.ObjectId(crypto.createHash('md5').update(id).digest('hex').slice(0, 24)), reauditId: 'r', draftId: 'd', planId: 'p', url: SITE, onlyVerified: false, engineVersion: '1', counts: {}, report, actor: 'test' });
  return crypto.createHash('md5').update(id).digest('hex').slice(0, 24);
}

/** The GitHub app as the fake expects it. */
export function connectFakeGitHub(): void {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  Object.assign(config.github, { appId: '1', slug: 'rankpilot', clientId: 'c', clientSecret: 's', privateKey, sessionSecret: 'x', apiBaseUrl: API });
}
