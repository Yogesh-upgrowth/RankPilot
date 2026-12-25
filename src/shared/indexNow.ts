import crypto from 'node:crypto';

/**
 * IndexNow tells Bing (and the assistants that search with it), Yandex, Naver and others about a changed page at once. They
 * check that the sender owns the website by reading a small file on it. RankPilot adds that file itself, with its first
 * pull request, so nobody has to set anything up. The code in it is public by design: it only proves the file is there.
 */
export const INDEXNOW_FILE = 'rankpilot-indexnow.txt';
export const INDEXNOW_KEY = /^[A-Za-z0-9-]{8,128}$/;
/** The same for every pull request of a site, so two open ones never differ in this file. */
export const indexNowKey = (host: string): string => crypto.createHash('sha256').update(`rankpilot indexnow ${host.replace(/^www\./, '').toLowerCase()}`).digest('hex').slice(0, 32);
