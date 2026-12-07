// The Treasury: inventories, the party stash, coins, offers, loot bundles and their history.
// Every change goes through a database function (supabase/migrations/20261206000100_treasury.sql)
// that checks who may do it, locks what it changes and records it. The website never writes a
// Treasury table directly.
import { supabase } from './supabase.ts';

export const DENOMS = ['pp', 'gp', 'ep', 'sp', 'cp'] as const;
export type Denom = (typeof DENOMS)[number];
export type Coins = Partial<Record<Denom, number>>;
/** Value of one coin in copper pieces (1 pp = 10 gp = 20 ep = 100 sp = 1000 cp). */
export const COIN_VALUE: Record<Denom, number> = { cp: 1, sp: 10, ep: 50, gp: 100, pp: 1000 };
export const COIN_NAME: Record<Denom, string> = { cp: 'copper', sp: 'silver', ep: 'electrum', gp: 'gold', pp: 'platinum' };

export const CATEGORIES = ['weapon', 'armor', 'gear', 'magic', 'consumable', 'quest', 'treasure', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  weapon: 'Weapons', armor: 'Armor', gear: 'Adventuring gear', magic: 'Magic items', consumable: 'Consumables',
  quest: 'Quest items', treasure: 'Treasure', other: 'Other',
};
export const RARITIES = ['mundane', 'common', 'uncommon', 'rare', 'very_rare', 'legendary', 'artifact', 'unknown'] as const;
export type Rarity = (typeof RARITIES)[number];
export const RARITY_LABEL: Record<Rarity, string> = {
  mundane: 'Mundane', common: 'Common', uncommon: 'Uncommon', rare: 'Rare', very_rare: 'Very rare', legendary: 'Legendary',
  artifact: 'Artifact', unknown: 'Rarity unknown',
};

export interface Holder { id: string; kind: 'character' | 'stash' | 'bundle'; character_id: string | null; bundle_id: string | null; cp: number; sp: number; ep: number; gp: number; pp: number }
export interface Item {
  id: string; holder_id: string; name: string; category: Category; rarity: Rarity; quantity: number; description: string;
  known_properties: string[]; article_id: string | null; srd_key: string | null; identification: 'identified' | 'partial' | 'unidentified';
  attunement: 'none' | 'required' | 'unknown'; attuned: boolean; equipped: boolean; version: number; created_at: string;
}
export interface SecretProperty { text: string; curse: boolean; revealed: boolean }
export interface ItemSecret {
  item_id: string; true_name: string; name_revealed: boolean; dm_description: string; properties: SecretProperty[];
  true_attunement: 'none' | 'required' | null; true_rarity: Exclude<Rarity, 'unknown'> | null; hidden_article_id: string | null;
}
export interface Bundle { id: string; title: string; note: string; session_article_id: string | null; released_at: string | null; closed_at: string | null; created_at: string }
export interface LedgerEntry {
  id: number; at: string; actor_name: string; action: string; item_id: string | null; item_name: string; quantity: number | null;
  from_holder: string | null; from_label: string; to_holder: string | null; to_label: string; coins: Record<string, unknown> | null;
  note: string; corrects: number | null; dm_only: boolean;
}
export interface Offer { id: string; item_id: string; quantity: number; from_holder: string; to_holder: string; note: string; status: string; created_at: string }
export interface CharacterRef { id: string; slug: string; title: string; is_party_member: boolean }

export interface Treasury {
  characters: CharacterRef[];
  controlled: Set<string>;
  holders: Holder[];
  items: Item[];
  secrets: Map<string, ItemSecret>;
  bundles: Bundle[];
  offers: Offer[];
  stashId: string | null;
  /** Item and session pages this reader can open (row-level security decides), by id. */
  pages: Map<string, PageRef>;
}
export interface PageRef { id: string; slug: string; title: string; type: string; visibility: string; status: string }

// ---------- coins ----------

export function purseOf(h: Pick<Holder, Denom> | null | undefined): Record<Denom, number> {
  return { pp: Number(h?.pp ?? 0), gp: Number(h?.gp ?? 0), ep: Number(h?.ep ?? 0), sp: Number(h?.sp ?? 0), cp: Number(h?.cp ?? 0) };
}

/** "12 gp, 5 sp" (largest first); "no coins" when empty. */
export function formatCoins(c: Coins | Record<string, unknown> | null | undefined): string {
  const parts = DENOMS.flatMap((d) => {
    const n = Number((c as Record<string, unknown> | null | undefined)?.[d] ?? 0);
    return n ? [`${n.toLocaleString('en-US')} ${d}`] : [];
  });
  return parts.length ? parts.join(', ') : 'no coins';
}

/** Total worth in gold pieces, for a summary line ("worth 12.5 gp"). */
export function worthInGp(c: Coins): number {
  return DENOMS.reduce((sum, d) => sum + (c[d] ?? 0) * COIN_VALUE[d], 0) / 100;
}

/** What an exact conversion gives, or null when it would leave a fraction (the database refuses those too). */
export function convertExact(amount: number, from: Denom, to: Denom): number | null {
  if (!Number.isInteger(amount) || amount < 1 || from === to) return null;
  const value = amount * COIN_VALUE[from];
  return value % COIN_VALUE[to] === 0 ? value / COIN_VALUE[to] : null;
}

/** An equal share for each of `n` people, per denomination, and what stays behind. */
export function splitCoins(c: Coins, n: number): { each: Record<Denom, number>; left: Record<Denom, number> } {
  const each = { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 };
  const left = { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 };
  for (const d of DENOMS) {
    const have = c[d] ?? 0;
    each[d] = n > 0 ? Math.floor(have / n) : 0;
    left[d] = have - each[d] * n;
  }
  return { each, left };
}

/** Cleans a coin form: whole, non-negative numbers only; empty when nothing was entered. */
export function cleanCoins(raw: Partial<Record<Denom, string | number>>): Coins | null {
  const out: Coins = {};
  for (const d of DENOMS) {
    const v = raw[d];
    if (v === undefined || v === '') continue;
    const n = typeof v === 'number' ? v : Number(String(v).trim());
    if (!Number.isInteger(n) || n < 0) return null;
    if (n > 0) out[d] = n;
  }
  return Object.keys(out).length ? out : null;
}

// ---------- items ----------

export function matchesItem(i: Pick<Item, 'name' | 'description' | 'known_properties'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [i.name, i.description, ...i.known_properties].some((s) => s.toLowerCase().includes(q));
}

/** Items grouped by category, in the category order; equipped first, then by name. */
export function groupItems(items: Item[]): { category: Category; items: Item[] }[] {
  return CATEGORIES.flatMap((category) => {
    const list = items.filter((i) => i.category === category)
      .sort((a, b) => Number(b.equipped) - Number(a.equipped) || a.name.localeCompare(b.name));
    return list.length ? [{ category, items: list }] : [];
  });
}

/** A short line about an entry in the history, in plain words. */
export function describeEntry(e: Pick<LedgerEntry, 'action' | 'item_name' | 'quantity' | 'from_label' | 'to_label' | 'coins' | 'note'>): string {
  const what = e.item_name ? `${e.quantity && e.quantity !== 1 ? `${e.quantity} × ` : ''}${e.item_name}` : formatCoins(e.coins);
  const from = e.from_label || 'nowhere';
  const to = e.to_label || 'nowhere';
  switch (e.action) {
    case 'grant': return `${what} given to ${to} by the DM`;
    case 'add': return `${what} added to ${to}`;
    case 'deposit': return `${what} put in the party stash by ${from}`;
    case 'take': return `${what} taken from the party stash by ${to}`;
    case 'claim': return `${what} claimed from ${from.replace(/^Loot: /, '')} by ${to}`;
    case 'assign': return `${what} assigned to ${to} by the DM`;
    case 'give': return `${what} given by ${from} to ${to}`;
    case 'transfer': return `${what} passed from ${from} to ${to}`;
    case 'offer': return `${what} offered by ${from} to ${to}`;
    case 'use': return `${what} used by ${from}`;
    case 'discard': return `${what} discarded by ${from}`;
    case 'spend': return `${what} spent by ${from}`;
    case 'split': return `${what} shared out to ${to}`;
    case 'convert': {
      const c = (e.coins ?? {}) as { out?: Coins; in?: Coins };
      return `${formatCoins(c.out)} changed into ${formatCoins(c.in)} (${from})`;
    }
    case 'return': return `${what} moved from ${from} to ${to}`;
    case 'reveal': return `${e.item_name}: ${e.note}`;
    case 'edit': return `${e.item_name}: ${e.note || 'details edited'}`;
    case 'adjust': return e.item_name ? `${e.item_name} corrected by the DM (${e.quantity && e.quantity > 0 ? '+' : ''}${e.quantity})` : `${formatCoins(e.coins)} corrected by the DM`;
    case 'correct': return `Correction: ${what} moved back from ${from} to ${to}`;
    default: return what;
  }
}

// ---------- reading ----------

/** Everything the reader may see, in one go (row-level security decides what that is). */
export async function loadTreasury(isDm: boolean, userId: string): Promise<Treasury> {
  const [chars, ctrl, holders, items, bundles, offers, secrets, pages] = await Promise.all([
    supabase.from('articles').select('id, slug, title, is_party_member').eq('type', 'character').order('title'),
    supabase.from('character_controllers').select('character_id, user_id'),
    supabase.from('inv_holders').select('id, kind, character_id, bundle_id, cp, sp, ep, gp, pp'),
    supabase.from('inv_items').select('*').order('name').limit(5000),
    supabase.from('inv_bundles').select('*').order('created_at', { ascending: false }),
    supabase.from('inv_offers').select('id, item_id, quantity, from_holder, to_holder, note, status, created_at').eq('status', 'pending'),
    isDm ? supabase.from('inv_item_secrets').select('*') : Promise.resolve({ data: [], error: null }),
    supabase.from('articles').select('id, slug, title, type, visibility, status').in('type', ['item', 'session']).order('title').limit(2000),
  ]);
  for (const r of [chars, ctrl, holders, items, bundles, offers, secrets, pages]) if (r.error) throw new Error(r.error.message);
  const allHolders = (holders.data ?? []) as Holder[];
  return {
    characters: (chars.data ?? []) as CharacterRef[],
    controlled: new Set(((ctrl.data ?? []) as { character_id: string; user_id: string }[]).filter((c) => c.user_id === userId).map((c) => c.character_id)),
    holders: allHolders,
    items: (items.data ?? []) as Item[],
    secrets: new Map(((secrets.data ?? []) as ItemSecret[]).map((s) => [s.item_id, s])),
    bundles: (bundles.data ?? []) as Bundle[],
    offers: (offers.data ?? []) as Offer[],
    stashId: allHolders.find((h) => h.kind === 'stash')?.id ?? null,
    pages: new Map(((pages.data ?? []) as PageRef[]).map((a) => [a.id, a])),
  };
}

/** Who controls which character (the DM sees every link). */
export async function loadControllers(): Promise<{ character_id: string; user_id: string }[]> {
  const { data, error } = await supabase.from('character_controllers').select('character_id, user_id');
  if (error) throw new Error(error.message);
  return data as { character_id: string; user_id: string }[];
}

export async function loadHistory(limit = 60, holder?: string): Promise<LedgerEntry[]> {
  let q = supabase.from('inv_ledger').select('id, at, actor_name, action, item_id, item_name, quantity, from_holder, from_label, to_holder, to_label, coins, note, corrects, dm_only')
    .order('id', { ascending: false }).limit(limit);
  if (holder) q = q.or(`from_holder.eq.${holder},to_holder.eq.${holder}`);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as LedgerEntry[];
}

/** A character's purse and items, for the character page (empty when nothing is recorded yet). */
export async function loadCharacterInventory(characterId: string): Promise<{ holder: Holder | null; items: Item[] }> {
  const { data: h, error } = await supabase.from('inv_holders').select('id, kind, character_id, bundle_id, cp, sp, ep, gp, pp').eq('character_id', characterId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!h) return { holder: null, items: [] };
  const { data: items, error: e2 } = await supabase.from('inv_items').select('*').eq('holder_id', (h as Holder).id).order('name');
  if (e2) throw new Error(e2.message);
  return { holder: h as Holder, items: items as Item[] };
}

// ---------- changing ----------

/** A readable message from a database refusal (the functions put it in the error detail). */
export function treasuryMessage(error: unknown): string {
  const e = error as { message?: string; details?: string; detail?: string } | null;
  const raw = e?.details ?? e?.detail;
  if (raw) {
    try {
      const m = (JSON.parse(raw) as { message?: string }).message;
      if (m) return m;
    } catch { /* not JSON */ }
  }
  if (e?.message === 'FORBIDDEN') return 'You are not allowed to do that.';
  if (e?.message && /fetch|network/i.test(e.message)) return 'Chronicle could not be reached. Nothing was changed; try again.';
  return e?.message && !/^[A-Z_]+$/.test(e.message) ? e.message : 'That did not work. Nothing was changed; try again.';
}

class TreasuryError extends Error {}

/**
 * Calls a Treasury function. Functions that change things take a request id: if the connection
 * drops after the database acted, the retry with the same id does nothing a second time.
 */
async function call<T>(fn: string, args: Record<string, unknown>, retries = 1): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const { data, error } = await supabase.rpc(fn, args);
    if (!error) return data as T;
    const network = !('code' in error) || !error.code || /fetch|network/i.test(error.message);
    if (network && attempt < retries) continue;
    throw new TreasuryError(treasuryMessage(error));
  }
}
const rid = () => crypto.randomUUID();

export const treasury = {
  holder: (characterId: string | null) => call<string>('inv_holder', { p_character: characterId }),
  addItem: (holder: string, item: Partial<Item> & { name: string; note?: string }, secret: Partial<ItemSecret> | null = null) =>
    call<{ item_id: string }>('inv_item_add', { p_holder: holder, p_item: item, p_secret: secret, p_request: rid() }),
  editItem: (item: string, patch: Partial<Item>, secret: Partial<ItemSecret> | Record<string, never> | null, version: number | null) =>
    call<{ version: number }>('inv_item_edit', { p_item: item, p_patch: patch, p_secret: secret, p_version: version }),
  moveItem: (item: string, from: string, to: string, quantity: number, note = '') =>
    call<{ action: string }>('inv_item_move', { p_item: item, p_from: from, p_to: to, p_quantity: quantity, p_request: rid(), p_note: note }),
  removeItem: (item: string, quantity: number, kind: 'use' | 'discard', note = '') =>
    call('inv_item_remove', { p_item: item, p_quantity: quantity, p_kind: kind, p_request: rid(), p_note: note }),
  moveCoins: (from: string | null, to: string | null, coins: Coins, note = '') =>
    call<{ action: string }>('inv_coins_move', { p_from: from, p_to: to, p_coins: coins, p_request: rid(), p_note: note }),
  convert: (holder: string, from: Denom, to: Denom, amount: number) =>
    call<{ received: Coins }>('inv_coins_convert', { p_holder: holder, p_from: from, p_to: to, p_amount: amount, p_request: rid() }),
  split: (from: string, characters: string[]) =>
    call<{ each: Coins; shares: number }>('inv_coins_split', { p_from: from, p_characters: characters, p_request: rid() }),
  offer: (item: string, quantity: number, toCharacter: string, note = '') =>
    call<{ offer_id: string }>('inv_offer_create', { p_item: item, p_quantity: quantity, p_to_character: toCharacter, p_note: note, p_request: rid() }),
  decide: (offer: string, action: 'accept' | 'decline' | 'cancel') => call<{ status: string; reason?: string }>('inv_offer_decide', { p_offer: offer, p_action: action }),
  saveBundle: (b: Partial<Bundle>) => call<{ bundle_id: string; holder_id: string }>('inv_bundle_save', { p_bundle: b }),
  bundleState: (bundle: string, action: 'release' | 'close' | 'close_to_stash' | 'reopen' | 'delete') => call('inv_bundle_state', { p_bundle: bundle, p_action: action }),
  reveal: (item: string, what: 'name' | 'property' | 'attunement' | 'rarity' | 'all', index: number | null = null) =>
    call<{ note: string }>('inv_item_reveal', { p_item: item, p_what: what, p_index: index }),
  adjustItem: (item: string, quantity: number, reason: string) =>
    call('inv_adjust', { p_holder: null, p_item: item, p_quantity: quantity, p_coins: null, p_remove: false, p_reason: reason, p_request: rid() }),
  adjustCoins: (holder: string, coins: Coins, remove: boolean, reason: string) =>
    call('inv_adjust', { p_holder: holder, p_item: null, p_quantity: null, p_coins: coins, p_remove: remove, p_reason: reason, p_request: rid() }),
  correct: (entry: number, reason: string) => call('inv_correct', { p_entry: entry, p_reason: reason, p_request: rid() }),
  setController: (character: string, user: string, on: boolean) => call('inv_set_controller', { p_character: character, p_user: user, p_on: on }),
  players: () => call<{ user_id: string; display_name: string }[]>('inv_players', {}),
};
