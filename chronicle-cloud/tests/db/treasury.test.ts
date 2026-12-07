// The Treasury: inventories, the party stash, coins, offers, loot bundles, identification and history.
// Synthetic characters and players only. Every write runs through the same functions the website
// calls, as the role and claims PostgREST would use.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, as, ids, pool, resetFixtures } from './helpers.ts';

const P2 = '00000000-0000-4000-8000-0000000000a2';
const CH1 = 'c0000000-0000-4000-8000-000000000001'; // controlled by ids.player
const CH2 = 'c0000000-0000-4000-8000-000000000002'; // controlled by P2
const CH_HIDDEN = 'c0000000-0000-4000-8000-000000000003'; // DM-only character
const SECRET = 'SECRETWORD';

type Sub = string;

/** Runs one statement as a user and commits (the `as` helper rolls back). Errors are returned. */
async function run<T = Record<string, unknown>>(sub: Sub, sql: string, params: unknown[] = [], extra: Record<string, unknown> = {}) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, role: 'authenticated', aal: 'aal1', ...extra })]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return { rows: r.rows as T[], error: undefined as undefined | { message: string; detail?: string } };
  } catch (e) {
    await c.query('rollback');
    const err = e as { message: string; detail?: string };
    return { rows: [] as T[], error: { message: err.message, detail: err.detail } };
  } finally {
    c.release();
  }
}
const ok = async <T = Record<string, unknown>>(sub: Sub, sql: string, params: unknown[] = []) => {
  const r = await run<T>(sub, sql, params);
  if (r.error) throw new Error(`${r.error.message} ${r.error.detail ?? ''}`);
  return r.rows;
};
const one = async (sub: Sub, sql: string, params: unknown[] = []) => (await ok<{ r: Record<string, unknown> }>(sub, sql, params))[0]!.r;
const holder = async (sub: Sub, character: string | null) => (await ok<{ h: string }>(sub, 'select public.inv_holder($1) as h', [character]))[0]!.h;
const addItem = (sub: Sub, h: string, item: Record<string, unknown>, secret: Record<string, unknown> | null = null, req = randomUUID()) =>
  run<{ r: { item_id: string } }>(sub, 'select public.inv_item_add($1, $2::jsonb, $3::jsonb, $4) as r', [h, JSON.stringify(item), secret ? JSON.stringify(secret) : null, req]);
const move = (sub: Sub, item: string, from: string, to: string, qty: number, req = randomUUID()) =>
  run<{ r: Record<string, unknown> }>(sub, 'select public.inv_item_move($1, $2, $3, $4, $5) as r', [item, from, to, qty, req]);
const coins = (sub: Sub, from: string | null, to: string | null, c: Record<string, number>, req = randomUUID()) =>
  run(sub, 'select public.inv_coins_move($1, $2, $3::jsonb, $4) as r', [from, to, JSON.stringify(c), req]);
const purse = async (h: string) => (await admin<{ cp: string; sp: string; ep: string; gp: string; pp: string }>('select cp, sp, ep, gp, pp from public.inv_holders where id = $1', [h])).rows[0]!;
const items = async (h: string) => (await admin<{ id: string; name: string; quantity: number }>('select id, name, quantity from public.inv_items where holder_id = $1 order by name', [h])).rows;

/** Test-only reset. History refuses TRUNCATE, so the local superuser bypasses its triggers here. */
async function wipeTreasury() {
  const c = await pool.connect();
  try {
    await c.query(`begin; set local session_replication_role = replica;
      truncate public.inv_ledger, public.inv_offers, public.inv_items, public.inv_holders, public.inv_bundles, public.character_controllers cascade;
      commit`);
  } finally {
    c.release();
  }
}

beforeEach(async () => {
  await resetFixtures();
  await wipeTreasury();
  await admin(`insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
               values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', 'p2@test.chronicle.invalid', now(), now())
               on conflict (id) do nothing`, [P2]);
  await admin(`insert into public.campaign_members (user_id, role, display_name) values ($1, 'player', 'Second Player') on conflict (user_id) do nothing`, [P2]);
  await admin(`insert into public.articles (id, slug, type, title, visibility, status, is_party_member) values
    ($1, 'hero-one', 'character', 'Hero One', 'players', 'published', true),
    ($2, 'hero-two', 'character', 'Hero Two', 'players', 'published', true),
    ($3, 'hidden-hero', 'character', 'Hidden Hero ${SECRET}', 'dm', 'published', true)`, [CH1, CH2, CH_HIDDEN]);
  await ok(ids.dm, 'select public.inv_set_controller($1, $2, true)', [CH1, ids.player]);
  await ok(ids.dm, 'select public.inv_set_controller($1, $2, true)', [CH2, P2]);
});
afterAll(async () => {
  await wipeTreasury();
  await pool.end();
});

describe('Personal inventories', () => {
  it('a player adds, stacks and edits items for their own character only', async () => {
    const h1 = await holder(ids.player, CH1);
    const h2 = await holder(ids.player, CH2);
    expect((await addItem(ids.player, h1, { name: 'Arrows', category: 'gear', quantity: 20 })).error).toBeUndefined();
    expect((await addItem(ids.player, h1, { name: 'Arrows', category: 'gear', quantity: 5 })).error).toBeUndefined();
    expect(await items(h1)).toEqual([expect.objectContaining({ name: 'Arrows', quantity: 25 })]);
    expect((await addItem(ids.player, h2, { name: 'Stolen goods' })).error?.message).toBe('FORBIDDEN');
    const [it1] = await items(h1);
    expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, null)', [it1!.id, '{"equipped": true}'])).error).toBeUndefined();
    expect((await run(P2, 'select public.inv_item_edit($1, $2::jsonb, null, null)', [it1!.id, '{"equipped": false}'])).error?.message).toBe('FORBIDDEN');
    expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, null)', [it1!.id, '{"quantity": 999}'])).error?.message).toBe('FORBIDDEN');
  });

  it('a stale edit from another device is refused instead of overwriting', async () => {
    const h1 = await holder(ids.player, CH1);
    const id = (await addItem(ids.player, h1, { name: 'Rope' })).rows[0]!.r.item_id;
    expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, 1)', [id, '{"description": "first"}'])).error).toBeUndefined();
    expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, 1)', [id, '{"description": "second"}'])).error?.message).toBe('CONFLICT');
  });

  it('a character can be attuned to at most three items', async () => {
    const h1 = await holder(ids.player, CH1);
    const made: string[] = [];
    for (const n of ['Ring', 'Cloak', 'Amulet', 'Wand']) {
      made.push((await addItem(ids.player, h1, { name: n, category: 'magic', attunement: 'required' })).rows[0]!.r.item_id);
    }
    for (const id of made.slice(0, 3)) {
      expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, null)', [id, '{"attuned": true}'])).error).toBeUndefined();
    }
    expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, null)', [made[3], '{"attuned": true}'])).error?.message).toBe('CONFLICT');
  });

  it('using a consumable takes it away; using more than there is is refused', async () => {
    const h1 = await holder(ids.player, CH1);
    const id = (await addItem(ids.player, h1, { name: 'Potion of Healing', category: 'consumable', quantity: 2 })).rows[0]!.r.item_id;
    expect((await run(ids.player, "select public.inv_item_remove($1, 3, 'use', $2)", [id, randomUUID()])).error?.message).toBe('CONFLICT');
    await ok(ids.player, "select public.inv_item_remove($1, 1, 'use', $2)", [id, randomUUID()]);
    expect(await items(h1)).toEqual([expect.objectContaining({ quantity: 1 })]);
    await ok(ids.player, "select public.inv_item_remove($1, 1, 'use', $2)", [id, randomUUID()]);
    expect(await items(h1)).toEqual([]);
  });

  it('only a player-visible item page can be linked to an item', async () => {
    await admin(`insert into public.articles (id, slug, type, title, visibility, status) values
      ('c0000000-0000-4000-8000-0000000000f1', 'public-blade', 'item', 'Public Blade', 'players', 'published'),
      ('c0000000-0000-4000-8000-0000000000f2', 'hidden-blade', 'item', 'Hidden Blade', 'dm', 'published')`);
    const h1 = await holder(ids.player, CH1);
    expect((await addItem(ids.player, h1, { name: 'Blade', article_id: 'c0000000-0000-4000-8000-0000000000f1' })).error).toBeUndefined();
    expect((await addItem(ids.dm, h1, { name: 'Blade', article_id: 'c0000000-0000-4000-8000-0000000000f2' })).error?.message).toBe('VALIDATION_FAILED');
  });
});

describe('The party stash', () => {
  it('deposit part of a stack, take it back, and nobody else can take from your character', async () => {
    const h1 = await holder(ids.player, CH1);
    const stash = await holder(ids.player, null);
    const id = (await addItem(ids.player, h1, { name: 'Torch', quantity: 10 })).rows[0]!.r.item_id;
    expect((await move(ids.player, id, h1, stash, 4)).error).toBeUndefined();
    expect(await items(h1)).toEqual([expect.objectContaining({ quantity: 6 })]);
    const [inStash] = await items(stash);
    expect(inStash!.quantity).toBe(4);
    expect((await move(P2, id, h1, stash, 1)).error?.message).toBe('FORBIDDEN');
    expect((await move(ids.player, inStash!.id, stash, h1, 4)).error).toBeUndefined();
    expect(await items(h1)).toEqual([expect.objectContaining({ quantity: 10 })]);
  });

  it('moving straight to another character is refused (offers are used instead)', async () => {
    const h1 = await holder(ids.player, CH1);
    const h2 = await holder(ids.player, CH2);
    const id = (await addItem(ids.player, h1, { name: 'Dagger' })).rows[0]!.r.item_id;
    expect((await move(ids.player, id, h1, h2, 1)).error?.message).toBe('FORBIDDEN');
  });

  it('a member who controls no character, an assistant and a revoked player cannot touch the stash', async () => {
    const stash = await holder(ids.dm, null);
    await admin(`insert into public.campaign_members (user_id, role, display_name) values ($1, 'player', 'Shared device') on conflict (user_id) do nothing`, [ids.outsider]);
    expect((await addItem(ids.outsider, stash, { name: 'Pebble' })).error?.message).toBe('FORBIDDEN');
    const oauth = await run(ids.player, 'select public.inv_item_add($1, $2::jsonb, null, $3)', [stash, '{"name":"Pebble"}', randomUUID()], { client_id: 'synthetic-mcp' });
    expect(oauth.error?.message).toBe('FORBIDDEN');
    expect((await addItem(ids.revoked, stash, { name: 'Pebble' })).error?.message).toBe('FORBIDDEN');
    const read = await as('player', 'select count(*)::int as n from public.inv_holders', [], { extra: { client_id: 'synthetic-mcp' } });
    expect(read.rows[0]).toEqual({ n: 0 });
  });

  it('the same request twice (double click, retry) happens once', async () => {
    const h1 = await holder(ids.player, CH1);
    const stash = await holder(ids.player, null);
    const id = (await addItem(ids.player, h1, { name: 'Gem', category: 'treasure', quantity: 5 })).rows[0]!.r.item_id;
    const req = randomUUID();
    await move(ids.player, id, h1, stash, 2, req);
    const again = await move(ids.player, id, h1, stash, 2, req);
    expect(again.rows[0]?.r).toEqual({ repeated: true });
    expect((await items(stash))[0]!.quantity).toBe(2);
    const add = randomUUID();
    await addItem(ids.player, h1, { name: 'Coin pouch' }, null, add);
    await addItem(ids.player, h1, { name: 'Coin pouch' }, null, add);
    expect((await items(h1)).find((i) => i.name === 'Coin pouch')!.quantity).toBe(1);
  });
});

describe('Loot bundles', () => {
  async function bundle(released: boolean) {
    const b = (await one(ids.dm, `select public.inv_bundle_save('{"title":"Quarry spoils"}'::jsonb) as r`)) as { bundle_id: string; holder_id: string };
    if (released) await ok(ids.dm, "select public.inv_bundle_state($1, 'release')", [b.bundle_id]);
    return b;
  }

  it('an unreleased bundle and its history are invisible to players', async () => {
    const b = await bundle(false);
    await addItem(ids.dm, b.holder_id, { name: `Crown ${SECRET}`, category: 'treasure' });
    await coins(ids.dm, null, b.holder_id, { gp: 100 });
    const seen = await as<{ t: string }>('player', `select coalesce((select json_agg(x)::text from public.inv_bundles x), '')
      || coalesce((select json_agg(x)::text from public.inv_holders x), '') || coalesce((select json_agg(x)::text from public.inv_items x), '')
      || coalesce((select json_agg(x)::text from public.inv_ledger x), '') as t`);
    expect(seen.rows[0]!.t).not.toContain(SECRET);
    expect(seen.rows[0]!.t).not.toContain('Quarry');
    expect((await move(ids.player, (await items(b.holder_id))[0]!.id, b.holder_id, await holder(ids.player, CH1), 1)).error?.message).toBe('FORBIDDEN');
  });

  it('two players claiming the same item at the same moment: exactly one gets it', async () => {
    const b = await bundle(true);
    const id = (await addItem(ids.dm, b.holder_id, { name: 'Dragon scale', category: 'treasure', quantity: 1 })).rows[0]!.r.item_id;
    const [h1, h2] = [await holder(ids.player, CH1), await holder(P2, CH2)];
    const results = await Promise.all([move(ids.player, id, b.holder_id, h1, 1), move(P2, id, b.holder_id, h2, 1)]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(results.filter((r) => r.error?.message === 'CONFLICT')).toHaveLength(1);
    const total = await admin<{ n: number }>("select coalesce(sum(quantity), 0)::int as n from public.inv_items where name = 'Dragon scale'");
    expect(total.rows[0]!.n).toBe(1);
  });

  it('partial claims of a stack never hand out more than there is', async () => {
    const b = await bundle(true);
    const id = (await addItem(ids.dm, b.holder_id, { name: 'Arrow', quantity: 10 })).rows[0]!.r.item_id;
    const [h1, h2] = [await holder(ids.player, CH1), await holder(P2, CH2)];
    const results = await Promise.all([move(ids.player, id, b.holder_id, h1, 7), move(P2, id, b.holder_id, h2, 7)]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    const total = await admin<{ n: number }>("select sum(quantity)::int as n from public.inv_items where name = 'Arrow'");
    expect(total.rows[0]!.n).toBe(10);
  });

  it('closing sends what is left to the stash; a released bundle with loot cannot be deleted', async () => {
    const b = await bundle(true);
    await addItem(ids.dm, b.holder_id, { name: 'Silver cup', category: 'treasure', quantity: 2 });
    await coins(ids.dm, null, b.holder_id, { gp: 7, sp: 3 });
    expect((await run(ids.dm, "select public.inv_bundle_state($1, 'delete')", [b.bundle_id])).error?.message).toBe('CONFLICT');
    await ok(ids.dm, "select public.inv_bundle_state($1, 'close_to_stash')", [b.bundle_id]);
    const stash = await holder(ids.dm, null);
    expect(await items(stash)).toEqual([expect.objectContaining({ name: 'Silver cup', quantity: 2 })]);
    expect(await purse(stash)).toMatchObject({ gp: '7', sp: '3' });
    expect(await purse(b.holder_id)).toMatchObject({ gp: '0', sp: '0' });
  });
});

describe('Coins', () => {
  it('only the DM creates coins; nobody can spend what they do not have', async () => {
    const h1 = await holder(ids.player, CH1);
    expect((await coins(ids.player, null, h1, { gp: 1000 })).error?.message).toBe('FORBIDDEN');
    await coins(ids.dm, null, h1, { gp: 10, sp: 5 });
    expect((await coins(ids.player, h1, null, { gp: 11 })).error?.message).toBe('CONFLICT');
    expect((await coins(ids.player, h1, null, { gp: -5 })).error?.message).toBe('VALIDATION_FAILED');
    expect((await coins(ids.player, h1, null, { gp: 1.5 } as never)).error?.message).toBe('VALIDATION_FAILED');
    await coins(ids.player, h1, null, { gp: 3 });
    expect(await purse(h1)).toMatchObject({ gp: '7', sp: '5' });
  });

  it('a player can give coins to another character but not take them', async () => {
    const [h1, h2] = [await holder(ids.player, CH1), await holder(P2, CH2)];
    await coins(ids.dm, null, h2, { gp: 10 });
    expect((await coins(ids.player, h2, h1, { gp: 5 })).error?.message).toBe('FORBIDDEN');
    expect((await coins(P2, h2, h1, { gp: 5 })).error).toBeUndefined();
    expect(await purse(h1)).toMatchObject({ gp: '5' });
  });

  it('converts exactly and refuses a conversion that would leave a fraction', async () => {
    const h1 = await holder(ids.player, CH1);
    await coins(ids.dm, null, h1, { gp: 3, cp: 150 });
    await ok(ids.player, "select public.inv_coins_convert($1, 'gp', 'sp', 3, $2)", [h1, randomUUID()]);
    expect(await purse(h1)).toMatchObject({ gp: '0', sp: '30' });
    expect((await run(ids.player, "select public.inv_coins_convert($1, 'cp', 'gp', 150, $2)", [h1, randomUUID()])).error?.message).toBe('VALIDATION_FAILED');
    await ok(ids.player, "select public.inv_coins_convert($1, 'cp', 'ep', 100, $2)", [h1, randomUUID()]);
    expect(await purse(h1)).toMatchObject({ cp: '50', ep: '2' });
  });

  it('shares the stash equally; the remainder stays in the stash and no coin is created or lost', async () => {
    const stash = await holder(ids.dm, null);
    await coins(ids.dm, null, stash, { gp: 10, sp: 1, pp: 2 });
    const r = await one(ids.player, 'select public.inv_coins_split($1, $2::uuid[], $3) as r', [stash, [CH1, CH2], randomUUID()]);
    expect(r).toEqual({ each: { gp: 5, pp: 1 }, shares: 2 });
    expect(await purse(stash)).toMatchObject({ gp: '0', sp: '1', pp: '0' });
    expect(await purse(await holder(ids.player, CH1))).toMatchObject({ gp: '5', pp: '1' });
    const hidden = await run(ids.player, 'select public.inv_coins_split($1, $2::uuid[], $3)', [stash, [CH1, CH1], randomUUID()]);
    expect(hidden.error?.message).toBe('VALIDATION_FAILED');
  });

  it('two players emptying the stash at once cannot overdraw it', async () => {
    const stash = await holder(ids.dm, null);
    await coins(ids.dm, null, stash, { gp: 10 });
    const [h1, h2] = [await holder(ids.player, CH1), await holder(P2, CH2)];
    const results = await Promise.all([coins(ids.player, stash, h1, { gp: 8 }), coins(P2, stash, h2, { gp: 8 })]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(await purse(stash)).toMatchObject({ gp: '2' });
  });
});

describe('Offers between characters', () => {
  it('the recipient accepts; only they (or the DM) can; a second answer is refused', async () => {
    const h1 = await holder(ids.player, CH1);
    const id = (await addItem(ids.player, h1, { name: 'Lantern' })).rows[0]!.r.item_id;
    const offer = (await one(ids.player, "select public.inv_offer_create($1, 1, $2, 'for the dark', $3) as r", [id, CH2, randomUUID()])) as { offer_id: string };
    expect((await run(ids.player, "select public.inv_offer_decide($1, 'accept')", [offer.offer_id])).error?.message).toBe('FORBIDDEN');
    await ok(P2, "select public.inv_offer_decide($1, 'accept')", [offer.offer_id]);
    expect(await items(await holder(P2, CH2))).toEqual([expect.objectContaining({ name: 'Lantern' })]);
    expect((await run(P2, "select public.inv_offer_decide($1, 'accept')", [offer.offer_id])).error?.message).toBe('CONFLICT');
  });

  it('an offer of something already deposited elsewhere falls through without duplicating it', async () => {
    const h1 = await holder(ids.player, CH1);
    const stash = await holder(ids.player, null);
    const id = (await addItem(ids.player, h1, { name: 'Map case' })).rows[0]!.r.item_id;
    const offer = (await one(ids.player, 'select public.inv_offer_create($1, 1, $2, null, $3) as r', [id, CH2, randomUUID()])) as { offer_id: string };
    await move(ids.player, id, h1, stash, 1);
    const r = await one(P2, "select public.inv_offer_decide($1, 'accept') as r", [offer.offer_id]);
    expect(r).toMatchObject({ status: 'cancelled' });
    const total = await admin<{ n: number }>("select count(*)::int as n from public.inv_items where name = 'Map case'");
    expect(total.rows[0]!.n).toBe(1);
  });
});

describe('Unidentified magic', () => {
  async function mystery() {
    const h1 = await holder(ids.player, CH1);
    const r = await addItem(ids.dm, h1, { name: 'Tarnished ring', category: 'magic', rarity: 'unknown', attunement: 'unknown' }, {
      true_name: `Ring of ${SECRET}`, dm_description: `DM notes ${SECRET}`, true_attunement: 'required', true_rarity: 'rare',
      properties: [{ text: 'Glows near water' }, { text: `Whispers ${SECRET}`, curse: true }],
    });
    return { h1, id: r.rows[0]!.r.item_id };
  }

  it('players see only the cover name; secrets reach no player through any table', async () => {
    const { id } = await mystery();
    const secrets = await as('player', 'select * from public.inv_item_secrets');
    expect(secrets.rows).toEqual([]);
    const all = await as<{ t: string }>('player', `select coalesce((select json_agg(x)::text from public.inv_items x), '')
      || coalesce((select json_agg(x)::text from public.inv_ledger x), '') || coalesce((select json_agg(x)::text from public.inv_holders x), '') as t`);
    expect(all.rows[0]!.t).toContain('Tarnished ring');
    expect(all.rows[0]!.t).not.toContain(SECRET);
    expect(all.rows[0]!.t).not.toContain('Glows');
    const row = (await as<{ identification: string }>('player', 'select identification from public.inv_items where id = $1', [id])).rows[0];
    expect(row).toEqual({ identification: 'unidentified' });
  });

  it('the DM reveals one property, then the rest; the player cannot rename an unidentified item', async () => {
    const { id } = await mystery();
    expect((await run(ids.player, 'select public.inv_item_edit($1, $2::jsonb, null, null)', [id, '{"name":"My ring"}'])).error?.message).toBe('FORBIDDEN');
    expect((await run(ids.player, "select public.inv_item_reveal($1, 'property', 0)", [id])).error?.message).toBe('FORBIDDEN');
    await ok(ids.dm, "select public.inv_item_reveal($1, 'property', 0)", [id]);
    let seen = (await as<{ name: string; known_properties: string[]; identification: string }>('player', 'select name, known_properties, identification from public.inv_items where id = $1', [id])).rows[0];
    expect(seen).toEqual({ name: 'Tarnished ring', known_properties: ['Glows near water'], identification: 'partial' });
    await ok(ids.dm, "select public.inv_item_reveal($1, 'all')", [id]);
    seen = (await as<{ name: string; known_properties: string[]; identification: string }>('player', 'select name, known_properties, identification from public.inv_items where id = $1', [id])).rows[0];
    expect(seen).toEqual({ name: `Ring of ${SECRET}`, known_properties: ['Glows near water', `Curse: Whispers ${SECRET}`], identification: 'identified' });
    const item = (await as<{ attunement: string; rarity: string }>('player', 'select attunement, rarity from public.inv_items where id = $1', [id])).rows[0];
    expect(item).toEqual({ attunement: 'required', rarity: 'rare' });
  });

  it('a hidden character and its belongings are invisible to players', async () => {
    const h = await holder(ids.dm, CH_HIDDEN);
    await addItem(ids.dm, h, { name: 'Private item' });
    expect((await as('player', 'select * from public.inv_holders where id = $1', [h])).rows).toEqual([]);
    expect((await as('player', 'select * from public.inv_items where holder_id = $1', [h])).rows).toEqual([]);
    expect((await run(ids.player, 'select public.inv_holder($1)', [CH_HIDDEN])).error?.message).toBe('NOT_FOUND');
  });

  it('splitting an unidentified stack keeps the secrets with both parts', async () => {
    const h1 = await holder(ids.player, CH1);
    const id = (await addItem(ids.dm, h1, { name: 'Odd vial', category: 'consumable', quantity: 3, rarity: 'unknown' }, { true_name: 'Potion of Climbing' })).rows[0]!.r.item_id;
    const stash = await holder(ids.player, null);
    await move(ids.player, id, h1, stash, 1);
    const s = await admin<{ n: number }>("select count(*)::int as n from public.inv_item_secrets where true_name = 'Potion of Climbing'");
    expect(s.rows[0]!.n).toBe(2);
  });
});

describe('History', () => {
  it('records every change and cannot be edited or deleted, not even by the database owner', async () => {
    const h1 = await holder(ids.player, CH1);
    await coins(ids.dm, null, h1, { gp: 5 });
    const { rows } = await admin<{ id: string; action: string }>('select id, action from public.inv_ledger');
    expect(rows.map((r) => r.action)).toEqual(['grant']);
    await expect(admin("update public.inv_ledger set note = 'x'")).rejects.toThrow(/append-only/);
    await expect(admin('delete from public.inv_ledger')).rejects.toThrow(/append-only/);
    await expect(admin('truncate public.inv_ledger')).rejects.toThrow(/append-only/);
  });

  it('no website role or the service key can write, rewrite or erase history directly', async () => {
    const h1 = await holder(ids.player, CH1);
    await coins(ids.dm, null, h1, { gp: 5 });
    for (const who of [ids.player, ids.dm]) {
      expect((await run(who, "update public.inv_ledger set note = 'x'")).error?.message).toMatch(/permission denied/);
      expect((await run(who, 'delete from public.inv_ledger')).error?.message).toMatch(/permission denied/);
      expect((await run(who, "insert into public.inv_ledger (action) values ('grant')")).error?.message).toMatch(/permission denied/);
      expect((await run(who, 'truncate public.inv_ledger')).error?.message).toMatch(/permission denied/);
    }
    const asService = async (sql: string) => {
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query('set local role service_role');
        await c.query(sql);
        await c.query('commit');
        return undefined;
      } catch (e) {
        await c.query('rollback');
        return (e as Error).message;
      } finally {
        c.release();
      }
    };
    expect(await asService("update public.inv_ledger set note = 'x'")).toMatch(/permission denied/);
    expect(await asService('delete from public.inv_ledger')).toMatch(/permission denied/);
    expect(await asService('truncate public.inv_ledger')).toMatch(/permission denied/);
    expect((await admin<{ n: number }>('select count(*)::int as n from public.inv_ledger')).rows[0]!.n).toBe(1);
  });

  it('history touching a hidden character is hidden from players, even when written before it was hidden', async () => {
    const h1 = await holder(ids.player, CH1);
    const hidden = await holder(ids.dm, CH_HIDDEN);
    await coins(ids.dm, null, hidden, { gp: 3 });
    await coins(ids.dm, null, h1, { gp: 2 });
    const seen = async () => JSON.stringify((await as('player', 'select * from public.inv_ledger')).rows);
    expect(await seen()).not.toContain(SECRET);
    expect(await seen()).toContain('Hero One');
    // A character the players could see, hidden later: its older history disappears for players too.
    await coins(ids.dm, h1, null, { gp: 1 });
    await admin("update public.articles set visibility = 'dm', title = $2 where id = $1", [CH1, `Hero One ${SECRET}`]);
    expect((await as('player', 'select * from public.inv_ledger where from_holder = $1 or to_holder = $1', [h1])).rows).toEqual([]);
    expect((await as('dm', 'select count(*)::int as n from public.inv_ledger')).rows[0]).toEqual({ n: 3 });
  });

  it('a player cannot send coins to a hidden or non-party character; a missing purse is refused', async () => {
    const h1 = await holder(ids.player, CH1);
    const hidden = await holder(ids.dm, CH_HIDDEN);
    await coins(ids.dm, null, h1, { gp: 5 });
    expect((await coins(ids.player, h1, hidden, { gp: 1 })).error?.message).toBe('FORBIDDEN');
    expect(await purse(h1)).toMatchObject({ gp: '5' });
    expect((await run(ids.dm, "select public.inv_adjust($1, null, null, $2::jsonb, false, 'test', $3)", [randomUUID(), '{"gp":1}', randomUUID()])).error?.message).toBe('NOT_FOUND');
  });

  it('the DM reverses a mistaken grant once, with a reason; players cannot', async () => {
    const h1 = await holder(ids.player, CH1);
    await coins(ids.dm, null, h1, { gp: 50 });
    const entry = (await admin<{ id: string }>("select id from public.inv_ledger where action = 'grant'")).rows[0]!.id;
    expect((await run(ids.player, "select public.inv_correct($1, 'oops', $2)", [entry, randomUUID()])).error?.message).toBe('FORBIDDEN');
    expect((await run(ids.dm, "select public.inv_correct($1, '', $2)", [entry, randomUUID()])).error?.message).toBe('VALIDATION_FAILED');
    await ok(ids.dm, "select public.inv_correct($1, 'Gave 50 instead of 5', $2)", [entry, randomUUID()]);
    expect(await purse(h1)).toMatchObject({ gp: '0' });
    expect((await run(ids.dm, "select public.inv_correct($1, 'again', $2)", [entry, randomUUID()])).error?.message).toBe('CONFLICT');
    const c = await admin<{ corrects: string; note: string }>("select corrects, note from public.inv_ledger where action = 'correct'");
    expect(c.rows).toEqual([{ corrects: entry, note: 'Gave 50 instead of 5' }]);
  });

  it('a correction the balance cannot cover is refused (spent since)', async () => {
    const h1 = await holder(ids.player, CH1);
    await coins(ids.dm, null, h1, { gp: 5 });
    await coins(ids.player, h1, null, { gp: 5 });
    const entry = (await admin<{ id: string }>("select id from public.inv_ledger where action = 'grant'")).rows[0]!.id;
    expect((await run(ids.dm, "select public.inv_correct($1, 'mistake', $2)", [entry, randomUUID()])).error?.message).toBe('CONFLICT');
  });
});
