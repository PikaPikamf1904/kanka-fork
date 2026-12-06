import { describe, expect, it } from 'vitest';
import { addDays, move, summarizeQueue } from './gazetteQueue.ts';

const at = (day: string) => `${day}T12:45:00.000Z`; // 5:45 in Arizona
const AZ = 'America/Phoenix';

describe('addDays', () => {
  it('crosses months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
});

describe('summarizeQueue', () => {
  it('counts, finds the last morning and the runway from tomorrow', () => {
    const s = summarizeQueue([at('2026-12-07'), at('2026-12-08'), at('2026-12-09')], AZ, '2026-12-06');
    expect(s).toEqual({ count: 3, through: '2026-12-09', gaps: [], nextFree: '2026-12-10', runway: 3 });
  });
  it('reports the mornings with no story, and stops the runway at the first gap', () => {
    const s = summarizeQueue([at('2026-12-07'), at('2026-12-09')], AZ, '2026-12-06');
    expect(s.gaps).toEqual(['2026-12-08']);
    expect(s.runway).toBe(1);
  });
  it('never counts today as a gap (daily scheduling starts tomorrow)', () => {
    expect(summarizeQueue([at('2026-12-07')], AZ, '2026-12-06').gaps).toEqual([]);
  });
  it('an empty queue starts tomorrow', () => {
    expect(summarizeQueue([], AZ, '2026-12-06')).toEqual({ count: 0, through: null, gaps: [], nextFree: '2026-12-07', runway: 0 });
  });
  it('reads the morning in the campaign zone, not UTC', () => {
    // 02:00 UTC on the 8th is still the 7th in Arizona.
    expect(summarizeQueue(['2026-12-08T02:00:00Z'], AZ, '2026-12-06').through).toBe('2026-12-07');
  });
});

describe('move', () => {
  it('moves within bounds and leaves the list alone at the edges', () => {
    expect(move(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(move(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    const l = ['a', 'b'];
    expect(move(l, 0, -1)).toBe(l);
  });
});
