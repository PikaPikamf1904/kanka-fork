import { describe, expect, it, vi } from 'vitest';

// Only the pure helpers are tested here; the database calls are covered by tests/db/treasury.test.ts.
vi.mock('./supabase.ts', () => ({ supabase: {} }));
import { SRD_ATTRIBUTION, SRD_ITEMS, searchSrd } from './srdItems.ts';
import { cleanCoins, convertExact, describeEntry, formatCoins, groupItems, matchesItem, purseOf, splitCoins, worthInGp, type Item } from './treasury.ts';

const item = (over: Partial<Item>): Item => ({
  id: 'i', holder_id: 'h', name: 'Rope', category: 'gear', rarity: 'mundane', quantity: 1, description: '', known_properties: [],
  article_id: null, srd_key: null, identification: 'identified', attunement: 'none', attuned: false, equipped: false, version: 1, created_at: '', ...over,
});

describe('coins', () => {
  it('reads a purse, treating missing values as zero', () => {
    expect(purseOf(null)).toEqual({ pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 });
    expect(purseOf({ pp: 1, gp: 2, ep: 0, sp: 3, cp: 4 }).sp).toBe(3);
  });
  it('formats largest first and says when there are none', () => {
    expect(formatCoins({ cp: 5, gp: 1200 })).toBe('1,200 gp, 5 cp');
    expect(formatCoins({})).toBe('no coins');
    expect(formatCoins(null)).toBe('no coins');
  });
  it('totals worth in gold with integer arithmetic underneath', () => {
    expect(worthInGp({ pp: 1, gp: 2, ep: 1, sp: 3, cp: 7 })).toBe(12.87);
  });
  it('converts only when nothing is left over', () => {
    expect(convertExact(250, 'cp', 'gp')).toBeNull();
    expect(convertExact(300, 'cp', 'gp')).toBe(3);
    expect(convertExact(2, 'pp', 'gp')).toBe(20);
    expect(convertExact(1, 'ep', 'sp')).toBe(5);
    expect(convertExact(0, 'gp', 'sp')).toBeNull();
    expect(convertExact(1.5, 'gp', 'sp')).toBeNull();
    expect(convertExact(5, 'gp', 'gp')).toBeNull();
  });
  it('splits each denomination evenly and keeps the remainder', () => {
    const r = splitCoins({ gp: 10, sp: 2, cp: 1 }, 3);
    expect(r.each).toEqual({ pp: 0, gp: 3, ep: 0, sp: 0, cp: 0 });
    expect(r.left).toEqual({ pp: 0, gp: 1, ep: 0, sp: 2, cp: 1 });
    expect(splitCoins({ gp: 5 }, 0).left.gp).toBe(5);
  });
  it('cleans form input: whole non-negative numbers only', () => {
    expect(cleanCoins({ gp: '12', sp: '', cp: '0' })).toEqual({ gp: 12 });
    expect(cleanCoins({ gp: '-1' })).toBeNull();
    expect(cleanCoins({ gp: '1.5' })).toBeNull();
    expect(cleanCoins({ gp: 'abc' })).toBeNull();
    expect(cleanCoins({})).toBeNull();
  });
});

describe('items', () => {
  it('searches name, description and known properties', () => {
    const i = item({ name: 'Old Ring', description: 'Tarnished', known_properties: ['Glows near water'] });
    expect(matchesItem(i, 'ring')).toBe(true);
    expect(matchesItem(i, 'TARNISHED')).toBe(true);
    expect(matchesItem(i, 'water')).toBe(true);
    expect(matchesItem(i, 'sword')).toBe(false);
    expect(matchesItem(i, '  ')).toBe(true);
  });
  it('groups by category in a fixed order, equipped first', () => {
    const g = groupItems([item({ name: 'Torch' }), item({ name: 'Longsword', category: 'weapon' }), item({ name: 'Bedroll', category: 'gear' }), item({ name: 'Axe', category: 'weapon', equipped: true }), item({ name: 'Zweihander', category: 'weapon', equipped: true })]);
    expect(g.map((x) => x.category)).toEqual(['weapon', 'gear']);
    expect(g[0]!.items.map((i) => i.name)).toEqual(['Axe', 'Zweihander', 'Longsword']);
    expect(g[1]!.items.map((i) => i.name)).toEqual(['Bedroll', 'Torch']);
  });
});

describe('history lines', () => {
  const base = { item_name: '', quantity: null, from_label: '', to_label: '', coins: null, note: '' };
  it('describes items and coins in plain words', () => {
    expect(describeEntry({ ...base, action: 'claim', item_name: 'Potion of Healing', quantity: 2, from_label: 'Loot: Quarry', to_label: 'Ash' })).toBe('2 × Potion of Healing claimed from Quarry by Ash');
    expect(describeEntry({ ...base, action: 'spend', coins: { gp: 3 }, from_label: 'Ash' })).toBe('3 gp spent by Ash');
    expect(describeEntry({ ...base, action: 'convert', coins: { out: { cp: 300 }, in: { gp: 3 } }, from_label: 'Ash' })).toBe('300 cp changed into 3 gp (Ash)');
  });
});

describe('the SRD catalog', () => {
  it('finds items by every word, case-insensitively, within the limit', () => {
    expect(searchSrd('')).toEqual([]);
    expect(searchSrd('potion heal').every((i) => /potion/i.test(i.name) && /heal/i.test(i.name))).toBe(true);
    expect(searchSrd('a', 3).length).toBeLessThanOrEqual(3);
  });
  it('has unique keys, no prices, and carries the CC-BY attribution', () => {
    const keys = SRD_ITEMS.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(SRD_ITEMS.some((i) => /\b\d+\s?(gp|sp|cp)\b/.test(i.facts))).toBe(false);
    expect(SRD_ATTRIBUTION).toMatch(/Creative Commons Attribution 4\.0/);
  });
});
