import { describe, expect, it } from 'vitest';
import type { CommitChecks, PrState } from '../../../src/modules/github/services/prService';
import { decideMerge, NO_CHECK_GRACE_MS, nextRunAfter, normalizeChecks, summarizeVerdicts, type MergeInput } from '../../../src/modules/seo-loop/engine/policy';

const DATA = 'src/lib/rankpilot/overrides.json';
const pr = (o: Partial<PrState> = {}): PrState => ({ number: 7, url: 'https://github.com/o/r/pull/7', state: 'open', merged: false, mergedAt: null, mergeCommitSha: null, headSha: 'sha1', headRef: 'rankpilot/seo-loop-x', baseRef: 'main', mergeable: true, mergeableState: 'clean', files: [DATA], ...o });
const checks = (o: Partial<CommitChecks> = {}): CommitChecks => ({ statuses: [{ context: 'Vercel', state: 'success' }], checkRuns: [{ name: 'Vercel Preview Comments', status: 'completed', conclusion: 'success' }], statusesForbidden: false, checksForbidden: false, ...o });
const input = (o: Partial<MergeInput> = {}): MergeInput => ({ pr: pr(), expectedHeadSha: 'sha1', dataPath: DATA, changeTypes: ['replace_title', 'replace_meta_description'], checks: checks(), requiredCheck: 'vercel', openedAt: Date.now() - 60_000, now: Date.now(), ...o });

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
  it('never merges a pull request that changes code (the first one installs the hook)', () => {
    expect(decideMerge(input({ pr: pr({ files: [DATA, 'src/app/[slug]/page.tsx'] }) }))).toMatchObject({ action: 'blocked', reason: expect.stringMatching(/page code/) });
    expect(decideMerge(input({ pr: pr({ files: ['src/lib/rankpilot/overrides.tsx'] }) }))).toMatchObject({ action: 'blocked' });
    expect(decideMerge(input({ dataPath: null }))).toMatchObject({ action: 'blocked' });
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
