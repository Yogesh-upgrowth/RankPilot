import { describe, expect, it } from 'vitest';
import type { CommitChecks, PrState } from '../../../src/modules/github/services/prService';
import { decideMerge, NO_CHECK_GRACE_MS, nextRunAfter, normalizeChecks, summarizeVerdicts, type MergeInput } from '../../../src/modules/seo-loop/engine/policy';

const DATA = 'src/lib/rankpilot/pages/';
const FILE = `${DATA}homes.sector-57.json`;
const pr = (o: Partial<PrState> = {}): PrState => ({ number: 7, url: 'https://github.com/o/r/pull/7', state: 'open', merged: false, mergedAt: null, mergeCommitSha: null, headSha: 'sha1', headRef: 'rankpilot/seo-loop-x', baseRef: 'main', mergeable: true, mergeableState: 'clean', files: [FILE], ...o });
const checks = (o: Partial<CommitChecks> = {}): CommitChecks => ({ statuses: [{ context: 'Vercel', state: 'success' }], checkRuns: [{ name: 'Vercel Preview Comments', status: 'completed', conclusion: 'success' }], statusesForbidden: false, checksForbidden: false, ...o });
const passed = { status: 'passed' as const, url: 'https://site-git-x.vercel.app', pages: [], note: 'All 2 changed pages show the new title and description on the preview.' };
const input = (o: Partial<MergeInput> = {}): MergeInput => ({ pr: pr(), expectedHeadSha: 'sha1', dataPath: DATA, changeTypes: ['replace_title', 'replace_meta_description'], checks: checks(), requiredCheck: 'vercel', openedAt: Date.now() - 60_000, now: Date.now(), preview: passed, ...o });

describe('auto-merge policy', () => {
  it('merges a data-only title/description pull request whose Vercel build passed', () => {
    expect(decideMerge(input())).toEqual({ action: 'merge' });
  });
  it('reports a pull request merged or closed by a person', () => {
    expect(decideMerge(input({ pr: pr({ merged: true, state: 'closed' }) }))).toEqual({ action: 'merged' });
    expect(decideMerge(input({ pr: pr({ state: 'closed' }) }))).toEqual({ action: 'closed' });
  });
  it('never merges commits someone added after RankPilot', () => {
    expect(decideMerge(input({ pr: pr({ headSha: 'sha2' }) }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/added commits/) });
  });
  it('never merges a pull request that changes code (the first one for a kind of page connects its route)', () => {
    expect(decideMerge(input({ pr: pr({ files: [FILE, 'src/app/[slug]/page.tsx'] }) }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/page code/) });
    expect(decideMerge(input({ pr: pr({ files: [FILE, 'src/lib/rankpilot/apply.tsx'] }) }))).toMatchObject({ action: 'blocked' });
    expect(decideMerge(input({ pr: pr({ files: [`${DATA}route.ts`] }) }))).toMatchObject({ action: 'blocked' });
    expect(decideMerge(input({ pr: pr({ files: [] }) }))).toMatchObject({ action: 'blocked' });
    expect(decideMerge(input({ dataPath: null }))).toMatchObject({ action: 'blocked' });
  });
  it('merges several page files at once, and still knows the single data file of an older cycle', () => {
    expect(decideMerge(input({ pr: pr({ files: [FILE, `${DATA}homes.sector-58.json`] }) }))).toEqual({ action: 'merge' });
    const old = 'src/lib/rankpilot/overrides.json';
    expect(decideMerge(input({ dataPath: old, pr: pr({ files: [old] }) }))).toEqual({ action: 'merge' });
    expect(decideMerge(input({ dataPath: old, pr: pr({ files: [old, FILE] }) }))).toMatchObject({ action: 'blocked' });
  });
  it('never merges changes other than titles and descriptions', () => {
    expect(decideMerge(input({ changeTypes: ['replace_title', 'insert_section'] }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/insert section/) });
  });
  it('refuses when a check failed, waits while one runs, and needs the required check to exist', () => {
    expect(decideMerge(input({ checks: checks({ statuses: [{ context: 'Vercel', state: 'failure' }] }) }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/check failed \(Vercel\)/) });
    expect(decideMerge(input({ checks: checks({ checkRuns: [{ name: 'lint', status: 'completed', conclusion: 'timed_out' }] }) }))).toMatchObject({ action: 'blocked' });
    expect(decideMerge(input({ checks: checks({ statuses: [{ context: 'Vercel', state: 'pending' }] }) }))).toMatchObject({ action: 'wait' });
    expect(decideMerge(input({ checks: checks({ checkRuns: [{ name: 'tests', status: 'in_progress', conclusion: null }] }) }))).toMatchObject({ action: 'wait' });
    const none = checks({ statuses: [], checkRuns: [] });
    expect(decideMerge(input({ checks: none }))).toMatchObject({ action: 'wait' });
    expect(decideMerge(input({ checks: none, openedAt: Date.now() - NO_CHECK_GRACE_MS - 1 }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/No "vercel" check/) });
  });
  it('counts neutral and skipped checks as passing', () => {
    expect(decideMerge(input({ checks: checks({ checkRuns: [{ name: 'optional', status: 'completed', conclusion: 'skipped' }, { name: 'info', status: 'completed', conclusion: 'neutral' }] }) }))).toEqual({ action: 'merge' });
  });
  it('says how to fix missing permissions, and waits for GitHub to compute mergeability', () => {
    expect(decideMerge(input({ checks: checks({ statuses: [], checkRuns: [], statusesForbidden: true, checksForbidden: true }) }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/Commit statuses/) });
    expect(decideMerge(input({ pr: pr({ mergeable: null }) }))).toMatchObject({ action: 'wait' });
    expect(decideMerge(input({ pr: pr({ mergeable: false }) }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/cannot be merged/) });
  });
  it('merges with only one of the two check sources readable', () => {
    expect(decideMerge(input({ checks: checks({ checkRuns: [], checksForbidden: true }) }))).toEqual({ action: 'merge' });
  });
  it('never merges text with a price, RERA number or distance that a person has not approved', () => {
    expect(decideMerge(input({ unapproved: ['CHG-002'] }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/price, a listing count, a RERA number, a distance.*CHG-002/) });
    expect(decideMerge(input({ unapproved: [] }))).toEqual({ action: 'merge' });
  });
  it('checks the preview last: asks for it once everything else passed, and merges only when it passed', () => {
    expect(decideMerge(input({ preview: undefined }))).toEqual({ action: 'verify_preview' });
    // not asked for while something else is still wrong
    expect(decideMerge(input({ preview: undefined, checks: checks({ statuses: [{ context: 'Vercel', state: 'pending' }] }) }))).toMatchObject({ action: 'wait' });
    expect(decideMerge(input({ preview: { ...passed, status: 'failed', note: '1 of 2 pages did not show the change.' } }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/preview does not show/) });
    expect(decideMerge(input({ preview: { ...passed, status: 'unavailable', note: 'The preview refused access (401).' } }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/could not be checked.*401/) });
    expect(decideMerge(input({ preview: undefined, requirePreview: false }))).toEqual({ action: 'merge' });
  });
});

describe('helpers', () => {
  it('normalizes statuses and check runs into one list', () => {
    expect(normalizeChecks(checks({ statuses: [{ context: 'a', state: 'error' }], checkRuns: [{ name: 'b', status: 'queued', conclusion: null }] }))).toEqual([{ name: 'a', state: 'failure' }, { name: 'b', state: 'pending' }]);
  });
  it('schedules the next cycle after the cadence, and summarizes verdicts', () => {
    expect(nextRunAfter(new Date('2026-01-01T00:00:00Z'), 7).toISOString()).toBe('2026-01-08T00:00:00.000Z');
    expect(summarizeVerdicts([{ pageUrl: 'a', verdict: 'improved', explanation: null }, { pageUrl: 'b', verdict: 'worse', explanation: null }, { pageUrl: 'c', verdict: 'improved', explanation: null }])).toBe('Measured 3 pages: 2 improved, 1 worse.');
    expect(summarizeVerdicts([])).toBe('No page could be measured.');
  });
});
