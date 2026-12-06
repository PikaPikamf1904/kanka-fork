// The daily Gazette queue, as the DM sees it: which mornings are covered, where the gaps are, and
// when the queue runs out. Pure functions over scheduled times; the database does the scheduling.
import { utcToZoned } from './schedule.ts';

/** "YYYY-MM-DD" plus `n` days (calendar arithmetic, no time zone involved). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export interface QueueSummary {
  /** Stories still to print. */
  count: number;
  /** The last morning with a story (campaign zone), or null when nothing is scheduled. */
  through: string | null;
  /** Mornings from tomorrow to `through` with no story. */
  gaps: string[];
  /** The first morning after the queue: where a new daily run naturally starts. */
  nextFree: string;
  /** How many mornings from tomorrow on are covered without a break. */
  runway: number;
}

/** `times`: when each unprinted story is due (ISO). `today`: the campaign's date now. */
export function summarizeQueue(times: string[], zone: string, today: string): QueueSummary {
  const days = new Set(times.map((t) => utcToZoned(t, zone).slice(0, 10)));
  const sorted = [...days].sort();
  const through = sorted.at(-1) ?? null;
  const gaps: string[] = [];
  if (through) {
    for (let d = addDays(today, 1); d <= through; d = addDays(d, 1)) if (!days.has(d)) gaps.push(d);
  }
  let runway = 0;
  for (let d = addDays(today, 1); days.has(d); d = addDays(d, 1)) runway++;
  const tomorrow = addDays(today, 1);
  const nextFree = through && through >= tomorrow ? addDays(through, 1) : tomorrow;
  return { count: times.length, through, gaps, nextFree, runway };
}

/** The list with the item at `from` moved by `by` places (clamped). */
export function move<T>(list: T[], from: number, by: number): T[] {
  const to = Math.max(0, Math.min(list.length - 1, from + by));
  if (to === from) return list;
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x as T);
  return out;
}
