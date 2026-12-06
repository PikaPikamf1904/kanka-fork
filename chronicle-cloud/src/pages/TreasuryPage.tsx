import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useIsDm, useSession } from '../lib/session.tsx';
import { SRD_ATTRIBUTION, searchSrd, type SrdItem } from '../lib/srdItems.ts';
import {
  CATEGORIES, CATEGORY_LABEL, COIN_NAME, DENOMS, RARITIES, RARITY_LABEL, cleanCoins, convertExact, describeEntry, formatCoins,
  groupItems, loadControllers, loadHistory, loadTreasury, matchesItem, purseOf, splitCoins, treasury,
  type Bundle, type Category, type Denom, type Holder, type Item, type ItemSecret, type Rarity, type Treasury,
} from '../lib/treasury.ts';
import { useLoad } from '../lib/useLoad.ts';
import '../styles/treasury.css';

type Tab = { key: string; label: string };
type Run = (action: () => Promise<unknown>, said: string) => Promise<boolean>;

/** The Treasury: what each character carries, the party stash, loot waiting to be claimed, and history. */
export function TreasuryPage() {
  const isDm = useIsDm();
  const { state } = useSession();
  const userId = state.kind === 'member' ? state.userId : '';
  const data = useLoad(() => loadTreasury(isDm, userId), [isDm, userId]);
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    document.title = 'The Treasury · Chronicle';
  }, []);
  const reloadRef = useRef(data.reload);
  useEffect(() => { reloadRef.current = data.reload; });
  useEffect(() => {
    const onFocus = () => { if (document.visibilityState === 'visible') reloadRef.current(); };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    return () => { document.removeEventListener('visibilitychange', onFocus); window.removeEventListener('focus', onFocus); };
  }, []);

  const run: Run = async (action, said) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await action();
      setAnnounce(said);
      data.reload();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed; try again.');
      data.reload();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const t = data.data;
  const party = useMemo(() => (t ? t.characters.filter((c) => c.is_party_member) : []), [t]);
  const tabs: Tab[] = useMemo(() => {
    if (!t) return [];
    const mine = party.filter((c) => isDm || t.controlled.has(c.id));
    const others = isDm ? [] : party.filter((c) => !t.controlled.has(c.id));
    return [
      ...mine.map((c) => ({ key: c.id, label: c.title })),
      { key: 'stash', label: 'Party stash' },
      { key: 'loot', label: `Loot${t.bundles.some((b) => b.released_at && !b.closed_at) ? ' ✦' : ''}` },
      ...others.map((c) => ({ key: c.id, label: c.title })),
      { key: 'history', label: 'History' },
    ];
  }, [t, party, isDm]);
  const current = tabs.find((x) => x.key === params.get('c'))?.key ?? tabs[0]?.key ?? 'stash';
  // Another device may have changed things: refresh on every tab change and when the window comes back.
  const choose = (key: string) => { setParams((p) => { p.set('c', key); return p; }, { replace: true }); data.reload(); };

  if (data.error && !t) return <p className="form-error" role="alert">{data.error} <button type="button" className="button small secondary" onClick={data.reload}>Try again</button></p>;
  if (!t) return <p className="muted" role="status">Opening the Treasury…</p>;

  const holderOf = (characterId: string) => t.holders.find((h) => h.character_id === characterId) ?? null;
  const offersToMe = t.offers.filter((o) => {
    const to = t.holders.find((h) => h.id === o.to_holder);
    return to?.character_id && t.controlled.has(to.character_id);
  });
  const offersFromMe = t.offers.filter((o) => {
    const from = t.holders.find((h) => h.id === o.from_holder);
    return from?.character_id && t.controlled.has(from.character_id) && !offersToMe.includes(o);
  });
  const canUseShared = isDm || t.controlled.size > 0;
  const nameOfHolder = (id: string) => {
    const h = t.holders.find((x) => x.id === id);
    if (!h) return 'someone';
    if (h.kind === 'stash') return 'the party stash';
    if (h.kind === 'bundle') return t.bundles.find((b) => b.id === h.bundle_id)?.title ?? 'loot';
    return t.characters.find((c) => c.id === h.character_id)?.title ?? 'someone';
  };

  return (
    <div className="treasury">
      <header className="treasury-head">
        <h1>The Treasury</h1>
        <p className="muted">What the party carries, shares and has yet to claim. {canUseShared ? '' : 'You are reading: ask the DM to link your account to your character to manage it.'}</p>
      </header>
      <p className="visually-hidden" role="status" aria-live="polite">{announce}</p>
      {error && <p className="form-error" role="alert">{error}</p>}

      {offersToMe.length > 0 && (
        <section className="panel treasury-offers" aria-label="Offers waiting for you">
          <h2>Offers waiting for you</h2>
          <ul>
            {offersToMe.map((o) => {
              const item = t.items.find((i) => i.id === o.item_id);
              return (
                <li key={o.id}>
                  <span><strong>{nameOfHolder(o.from_holder)}</strong> offers {o.quantity > 1 ? `${o.quantity} × ` : ''}<strong>{item?.name ?? 'an item'}</strong> to {nameOfHolder(o.to_holder)}{o.note && <> — “{o.note}”</>}</span>
                  <span className="treasury-row-actions">
                    <button type="button" className="button small" disabled={busy} onClick={() => void run(() => treasury.decide(o.id, 'accept'), 'Accepted.')}>Accept</button>
                    <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.decide(o.id, 'decline'), 'Declined.')}>Decline</button>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {offersFromMe.length > 0 && (
        <section className="panel treasury-offers" aria-label="Your offers">
          <h2>Your offers, waiting for an answer</h2>
          <ul>
            {offersFromMe.map((o) => {
              const item = t.items.find((i) => i.id === o.item_id);
              return (
                <li key={o.id}>
                  <span>{o.quantity > 1 ? `${o.quantity} × ` : ''}<strong>{item?.name ?? 'an item'}</strong> from {nameOfHolder(o.from_holder)} to {nameOfHolder(o.to_holder)}</span>
                  <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.decide(o.id, 'cancel'), 'Offer withdrawn.')}>Withdraw</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="treasury-tabs" role="tablist" aria-label="Inventories">
        {tabs.map((x) => (
          <button key={x.key} type="button" role="tab" id={`tab-${x.key}`} aria-selected={current === x.key} aria-controls="treasury-panel"
            className={current === x.key ? 'treasury-tab active' : 'treasury-tab'} onClick={() => choose(x.key)}>
            {x.label}
          </button>
        ))}
      </div>

      <div id="treasury-panel" role="tabpanel" aria-labelledby={`tab-${current}`}>
        {current === 'history' ? <History isDm={isDm} run={run} busy={busy} />
          : current === 'loot' ? <LootTab t={t} isDm={isDm} run={run} busy={busy} canClaim={canUseShared} />
          : current === 'stash' ? (
            <HolderView t={t} holder={t.holders.find((h) => h.kind === 'stash') ?? null} characterId={null} title="Party stash"
              access={isDm ? 'dm' : canUseShared ? 'shared' : 'read'} isDm={isDm} run={run} busy={busy} party={party} />
          ) : (
            <HolderView t={t} holder={holderOf(current)} characterId={current}
              title={t.characters.find((c) => c.id === current)?.title ?? ''}
              access={isDm ? 'dm' : t.controlled.has(current) ? 'own' : 'read'} isDm={isDm} run={run} busy={busy} party={party} />
          )}
      </div>

      {isDm && <PlayerLinks t={t} run={run} busy={busy} />}
    </div>
  );
}

// ---------- one inventory ----------

type Access = 'own' | 'shared' | 'dm' | 'read';

function HolderView({ t, holder, characterId, title, access, isDm, run, busy, party }: {
  t: Treasury; holder: Holder | null; characterId: string | null; title: string; access: Access; isDm: boolean; run: Run; busy: boolean;
  party: Treasury['characters'];
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | ''>('');
  const items = useMemo(() => (holder ? t.items.filter((i) => i.holder_id === holder.id) : []), [t.items, holder]);
  const shown = items.filter((i) => (!category || i.category === category) && matchesItem(i, query));
  const purse = purseOf(holder);
  const stashId = t.stashId;
  const ensure = async () => holder?.id ?? (await treasury.holder(characterId));
  const character = characterId ? t.characters.find((c) => c.id === characterId) : null;
  const canChange = access === 'own' || access === 'dm' || (access === 'shared' && !characterId);

  return (
    <section className="treasury-holder" aria-label={title}>
      <div className="treasury-holder-head">
        <h2>{character ? <Link to={`/wiki/${character.slug}`}>{title}</Link> : title}</h2>
        <Purse purse={purse} />
      </div>

      {canChange && (
        <div className="treasury-tools">
          <CoinTools holder={holder} ensure={ensure} access={access} isStash={!characterId} stashId={stashId} party={party}
            characterId={characterId} run={run} busy={busy} />
          <AddItem ensure={ensure} isDm={isDm} run={run} busy={busy} pages={t.pages} />
        </div>
      )}

      {items.length > 0 && (
        <div className="treasury-filter">
          <label>
            <span className="visually-hidden">Search these items</span>
            <input type="search" placeholder={`Search ${items.length} item${items.length === 1 ? '' : 's'}`} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <label>
            <span className="visually-hidden">Category</span>
            <select value={category} onChange={(e) => setCategory(e.target.value as Category | '')}>
              <option value="">All kinds</option>
              {CATEGORIES.filter((c) => items.some((i) => i.category === c)).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </select>
          </label>
        </div>
      )}

      {items.length === 0 ? (
        <p className="treasury-empty">{characterId ? 'Nothing recorded yet.' : 'The stash is empty.'}{canChange ? ' Add the first item above.' : ''}</p>
      ) : shown.length === 0 ? (
        <p className="muted">Nothing matches.</p>
      ) : (
        groupItems(shown).map((g) => (
          <div key={g.category} className="treasury-group">
            <h3>{CATEGORY_LABEL[g.category]}</h3>
            <ul className="treasury-items">
              {g.items.map((i) => (
                <ItemRow key={i.id} item={i} t={t} access={access} isDm={isDm} run={run} busy={busy} party={party} characterId={characterId} />
              ))}
            </ul>
          </div>
        ))
      )}
      {holder && <History isDm={isDm} run={run} busy={busy} holder={holder.id} compact />}
    </section>
  );
}

function Purse({ purse }: { purse: Record<Denom, number> }) {
  return (
    <p className="treasury-purse" aria-label={`Coins: ${formatCoins(purse)}`}>
      {DENOMS.map((d) => (
        <span key={d} className={`coin coin-${d}${purse[d] ? '' : ' coin-zero'}`} title={COIN_NAME[d]}>
          <b>{purse[d].toLocaleString('en-US')}</b> {d}
        </span>
      ))}
    </p>
  );
}

function CoinInputs({ value, onChange, idPrefix }: { value: Partial<Record<Denom, string>>; onChange(v: Partial<Record<Denom, string>>): void; idPrefix: string }) {
  return (
    <div className="coin-inputs">
      {DENOMS.map((d) => (
        <label key={d} htmlFor={`${idPrefix}-${d}`}>
          <span>{d}</span>
          <input id={`${idPrefix}-${d}`} inputMode="numeric" pattern="[0-9]*" value={value[d] ?? ''} onChange={(e) => onChange({ ...value, [d]: e.target.value.replace(/[^0-9]/g, '') })} />
        </label>
      ))}
    </div>
  );
}

function CoinTools({ holder, ensure, access, isStash, stashId, party, characterId, run, busy }: {
  holder: Holder | null; ensure(): Promise<string>; access: Access; isStash: boolean; stashId: string | null; party: Treasury['characters'];
  characterId: string | null; run: Run; busy: boolean;
}) {
  const [mode, setMode] = useState<'' | 'send' | 'convert' | 'share' | 'grant'>('');
  const [coins, setCoins] = useState<Partial<Record<Denom, string>>>({});
  const [target, setTarget] = useState('');
  const [from, setFrom] = useState<Denom>('cp');
  const [to, setTo] = useState<Denom>('gp');
  const [amount, setAmount] = useState('');
  const [who, setWho] = useState<string[]>(() => party.map((p) => p.id));
  const purse = purseOf(holder);
  const reset = () => { setMode(''); setCoins({}); setAmount(''); };
  const clean = cleanCoins(coins);
  const convertTo = convertExact(Number(amount), from, to);
  const preview = splitCoins(purse, who.length);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'grant' && clean) {
      if (await run(async () => treasury.moveCoins(null, await ensure(), clean), `${formatCoins(clean)} given.`)) reset();
    } else if (mode === 'send' && clean && target) {
      const dest = target === 'spend' ? null : target === 'stash' ? stashId ?? (await treasury.holder(null)) : await treasury.holder(target);
      if (await run(async () => treasury.moveCoins(await ensure(), dest, clean), `${formatCoins(clean)} ${target === 'spend' ? 'spent' : 'sent'}.`)) reset();
    } else if (mode === 'convert' && convertTo) {
      if (await run(async () => treasury.convert(await ensure(), from, to, Number(amount)), `Changed into ${convertTo} ${to}.`)) reset();
    } else if (mode === 'share' && holder) {
      if (await run(() => treasury.split(holder.id, who), 'Coins shared out.')) reset();
    }
  }

  const options = [
    ...(access === 'dm' ? [['grant', 'Give coins (DM)']] : []),
    ...(access !== 'read' ? [['send', isStash ? 'Take coins' : 'Spend or send']] : []),
    ['convert', 'Change coins'],
    ...(isStash ? [['share', 'Share out equally']] : []),
  ] as [typeof mode, string][];

  return (
    <div className="treasury-coin-tools">
      <div className="treasury-row-actions">
        {options.map(([k, label]) => (
          <button key={k} type="button" className={mode === k ? 'button small' : 'button small secondary'} aria-expanded={mode === k} onClick={() => setMode(mode === k ? '' : k)}>{label}</button>
        ))}
      </div>
      {mode && (
        <form className="treasury-form" onSubmit={(e) => void submit(e)}>
          {(mode === 'grant' || mode === 'send') && <CoinInputs value={coins} onChange={setCoins} idPrefix={`coins-${mode}`} />}
          {mode === 'send' && (
            <label>
              {isStash ? 'Take for' : 'Where to'}
              <select value={target} onChange={(e) => setTarget(e.target.value)} required>
                <option value="">Choose…</option>
                {!isStash && <option value="spend">Spent (they leave the party)</option>}
                {!isStash && <option value="stash">The party stash</option>}
                {party.filter((p) => p.id !== characterId).map((p) => <option key={p.id} value={p.id}>{isStash ? p.title : `Give to ${p.title}`}</option>)}
              </select>
            </label>
          )}
          {mode === 'convert' && (
            <div className="treasury-inline">
              <label>Change <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ''))} aria-label="How many coins" /></label>
              <select value={from} onChange={(e) => setFrom(e.target.value as Denom)} aria-label="From">{DENOMS.map((d) => <option key={d} value={d}>{d} (have {purse[d]})</option>)}</select>
              <span>into</span>
              <select value={to} onChange={(e) => setTo(e.target.value as Denom)} aria-label="Into">{DENOMS.map((d) => <option key={d} value={d}>{d}</option>)}</select>
              <span className="muted" aria-live="polite">{amount ? (convertTo ? `= ${convertTo} ${to}` : 'does not change evenly') : ''}</span>
            </div>
          )}
          {mode === 'share' && (
            <fieldset>
              <legend>Share between</legend>
              {party.map((p) => (
                <label key={p.id} className="treasury-check">
                  <input type="checkbox" checked={who.includes(p.id)} onChange={(e) => setWho(e.target.checked ? [...who, p.id] : who.filter((x) => x !== p.id))} /> {p.title}
                </label>
              ))}
              <p className="muted">{who.length ? <>Each gets <strong>{formatCoins(preview.each)}</strong>; {formatCoins(preview.left)} stays in the stash.</> : 'Choose at least one.'}</p>
            </fieldset>
          )}
          <p className="treasury-row-actions">
            <button type="submit" className="button small" disabled={busy || (mode === 'convert' ? !convertTo : mode === 'share' ? !who.length : !clean || (mode === 'send' && !target))}>
              {busy ? 'Working…' : 'Do it'}
            </button>
            <button type="button" className="button small secondary" onClick={reset}>Cancel</button>
          </p>
        </form>
      )}
    </div>
  );
}

// ---------- adding and editing items ----------

const blankItem = { name: '', category: 'gear' as Category, rarity: 'mundane' as Rarity, quantity: '1', description: '', attunement: 'none' as Item['attunement'], srd_key: '', article_id: '' };

function AddItem({ ensure, isDm, run, busy, pages }: { ensure(): Promise<string>; isDm: boolean; run: Run; busy: boolean; pages: Treasury['pages'] }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(blankItem);
  const [secret, setSecret] = useState<SecretDraft | null>(null);
  const suggestions = f.srd_key || f.article_id ? [] : searchSrd(f.name, 8);
  const words = f.name.toLowerCase().split(/\s+/).filter(Boolean);
  const wikiItems = f.srd_key || f.article_id || !words.length ? []
    : [...pages.values()].filter((p) => p.type === 'item' && p.status === 'published' && p.visibility === 'players' && words.every((w) => p.title.toLowerCase().includes(w))).slice(0, 5);

  function pick(s: SrdItem) {
    setF({ ...f, name: s.name, category: s.category, rarity: s.rarity, description: s.facts, attunement: s.attunement ? 'required' : 'none', srd_key: s.key, article_id: '' });
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    const qty = Number(f.quantity);
    if (!f.name.trim() || !Number.isInteger(qty) || qty < 1) return;
    const ok = await run(async () => treasury.addItem(await ensure(), {
      name: f.name.trim(), category: f.category, rarity: f.rarity, quantity: qty, description: f.description,
      attunement: f.attunement, srd_key: f.srd_key || null, article_id: f.article_id || null,
    }, secret ? secretPayload(secret) : null), `${f.name} added.`);
    if (ok) { setF(blankItem); setSecret(null); setOpen(false); }
  }

  return (
    <details className="treasury-add" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="button small">Add an item</summary>
      <form className="treasury-form" onSubmit={(e) => void submit(e)}>
        <div className="form-grid">
          <label>Name
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, srd_key: '', article_id: '' })} required maxLength={120} autoComplete="off"
              aria-describedby="srd-suggestions" />
          </label>
          <label>How many
            <input inputMode="numeric" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value.replace(/[^0-9]/g, '') })} required />
          </label>
          {wikiItems.length > 0 && (
            <div className="treasury-suggest" aria-label="Item pages in the wiki">
              {wikiItems.map((p) => <button key={p.id} type="button" className="chip" onClick={() => setF({ ...f, name: p.title, article_id: p.id, srd_key: '' })}>📜 {p.title}</button>)}
            </div>
          )}
          {f.article_id && <p className="span-2 muted">Linked to the wiki page “{pages.get(f.article_id)?.title}”.</p>}
          {suggestions.length > 0 && (
            <div id="srd-suggestions" className="treasury-suggest" aria-label="From the rules">
              {suggestions.map((s) => <button key={s.key} type="button" className="chip" onClick={() => pick(s)}>{s.name}</button>)}
            </div>
          )}
          <label>Kind
            <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as Category })}>{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select>
          </label>
          <label>Rarity
            <select value={f.rarity} onChange={(e) => setF({ ...f, rarity: e.target.value as Rarity })}>{RARITIES.map((r) => <option key={r} value={r}>{RARITY_LABEL[r]}</option>)}</select>
          </label>
          <label>Attunement
            <select value={f.attunement} onChange={(e) => setF({ ...f, attunement: e.target.value as Item['attunement'] })}>
              <option value="none">Not needed</option><option value="required">Required</option>{isDm && <option value="unknown">Unknown to players</option>}
            </select>
          </label>
          <label className="span-2">Description
            <textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={4000} />
          </label>
        </div>
        {isDm && (
          secret ? <SecretEditor value={secret} onChange={setSecret} onRemove={() => setSecret(null)} />
            : <button type="button" className="button small secondary" onClick={() => setSecret(emptySecret())}>Add secret details (unidentified magic)</button>
        )}
        <p className="treasury-row-actions">
          <button type="submit" className="button small" disabled={busy || !f.name.trim()}>{busy ? 'Adding…' : 'Add'}</button>
        </p>
        {f.srd_key && <p className="treasury-attribution">{SRD_ATTRIBUTION}</p>}
      </form>
    </details>
  );
}

interface SecretDraft { name_revealed: boolean; hidden_article_id: string | null; true_name: string; dm_description: string; properties: { text: string; curse: boolean; revealed: boolean }[]; true_attunement: '' | 'none' | 'required'; true_rarity: '' | Exclude<Rarity, 'unknown'> }
const emptySecret = (): SecretDraft => ({ name_revealed: false, hidden_article_id: null, true_name: '', dm_description: '', properties: [{ text: '', curse: false, revealed: false }], true_attunement: '', true_rarity: '' });
const secretPayload = (s: SecretDraft): Partial<ItemSecret> => ({
  name_revealed: s.name_revealed, hidden_article_id: s.hidden_article_id, true_name: s.true_name, dm_description: s.dm_description, properties: s.properties.filter((p) => p.text.trim()),
  true_attunement: s.true_attunement || null, true_rarity: s.true_rarity || null,
});
const secretDraft = (s: ItemSecret): SecretDraft => ({
  name_revealed: s.name_revealed, hidden_article_id: s.hidden_article_id, true_name: s.true_name, dm_description: s.dm_description, properties: s.properties.length ? s.properties : [{ text: '', curse: false, revealed: false }],
  true_attunement: s.true_attunement ?? '', true_rarity: s.true_rarity ?? '',
});

function SecretEditor({ value, onChange, onRemove }: { value: SecretDraft; onChange(v: SecretDraft): void; onRemove(): void }) {
  const set = (patch: Partial<SecretDraft>) => onChange({ ...value, ...patch });
  return (
    <fieldset className="dm-only treasury-secret">
      <legend>Secret details <span className="badge badge-dm">DM only</span></legend>
      <p className="muted">Players see only the name and description above until you reveal these.</p>
      <div className="form-grid">
        <label>True name<input value={value.true_name} onChange={(e) => set({ true_name: e.target.value })} maxLength={120} /></label>
        <label>True rarity
          <select value={value.true_rarity} onChange={(e) => set({ true_rarity: e.target.value as SecretDraft['true_rarity'] })}>
            <option value="">(as shown)</option>{RARITIES.filter((r) => r !== 'unknown').map((r) => <option key={r} value={r}>{RARITY_LABEL[r]}</option>)}
          </select>
        </label>
        <label>Attunement, in truth
          <select value={value.true_attunement} onChange={(e) => set({ true_attunement: e.target.value as SecretDraft['true_attunement'] })}>
            <option value="">(as shown)</option><option value="required">Required</option><option value="none">Not needed</option>
          </select>
        </label>
        <label className="span-2">DM description<textarea rows={2} value={value.dm_description} onChange={(e) => set({ dm_description: e.target.value })} maxLength={4000} /></label>
      </div>
      <p><strong>Hidden properties</strong> (revealed one by one)</p>
      {value.properties.map((p, k) => (
        <div key={k} className="treasury-inline">
          <input aria-label={`Property ${k + 1}`} value={p.text} disabled={p.revealed} onChange={(e) => set({ properties: value.properties.map((x, j) => (j === k ? { ...x, text: e.target.value } : x)) })} maxLength={1000} />
          <label className="treasury-check"><input type="checkbox" checked={p.curse} disabled={p.revealed} onChange={(e) => set({ properties: value.properties.map((x, j) => (j === k ? { ...x, curse: e.target.checked } : x)) })} /> Curse</label>
          {p.revealed && <span className="badge badge-ok">Revealed</span>}
        </div>
      ))}
      <p className="treasury-row-actions">
        <button type="button" className="button small secondary" onClick={() => set({ properties: [...value.properties, { text: '', curse: false, revealed: false }] })}>Another property</button>
        <button type="button" className="button small secondary" onClick={onRemove}>No secret details</button>
      </p>
    </fieldset>
  );
}

function ItemRow({ item, t, access, isDm, run, busy, party, characterId }: {
  item: Item; t: Treasury; access: Access; isDm: boolean; run: Run; busy: boolean; party: Treasury['characters']; characterId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState('1');
  const [mode, setMode] = useState<'' | 'offer' | 'edit' | 'adjust'>('');
  const [offerTo, setOfferTo] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [fix, setFix] = useState('');
  const [edit, setEdit] = useState({ name: item.name, description: item.description, category: item.category, rarity: item.rarity });
  const secret = t.secrets.get(item.id);
  const [secretEdit, setSecretEdit] = useState<SecretDraft | null>(secret ? secretDraft(secret) : null);
  const n = Math.min(Math.max(1, Number(qty) || 1), item.quantity);
  const own = access === 'own' || access === 'dm';
  const fromStash = !characterId;
  const canTake = fromStash && (access === 'shared' || access === 'dm');
  const myChars = party.filter((p) => isDm || t.controlled.has(p.id));
  const label = `${item.quantity > 1 ? `${item.quantity} × ` : ''}${item.name}`;
  const editable = isDm || (item.identification === 'identified' && !secret);
  const page = item.article_id ? t.pages.get(item.article_id) : undefined;
  // The edit and correction forms start from the item as it is now (a reveal may have changed it).
  function openEdit() {
    if (mode === 'edit') { setMode(''); return; }
    setEdit({ name: item.name, description: item.description, category: item.category, rarity: item.rarity });
    setSecretEdit(secret ? secretDraft(secret) : null);
    setMode('edit');
  }
  function openAdjust() {
    if (mode === 'adjust') { setMode(''); return; }
    setFix(String(item.quantity)); setReason('');
    setMode('adjust');
  }

  const take = async (characterTo: string) =>
    run(async () => treasury.moveItem(item.id, item.holder_id, await treasury.holder(characterTo), n), `${item.name} taken.`);

  return (
    <li className={`treasury-item${item.equipped ? ' is-equipped' : ''}`}>
      <button type="button" className="treasury-item-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="treasury-item-name">{label}</span>
        <span className="treasury-item-badges">
          {item.equipped && <span className="badge badge-ok">Equipped</span>}
          {item.attuned && <span className="badge badge-players">Attuned</span>}
          {item.identification !== 'identified' && <span className="badge badge-draft">{item.identification === 'partial' ? 'Partly identified' : 'Unidentified'}</span>}
          {item.rarity !== 'mundane' && <span className={`rarity rarity-${item.rarity}`}>{RARITY_LABEL[item.rarity]}</span>}
          {isDm && secret && <span className="badge badge-dm">Secrets</span>}
        </span>
      </button>
      {open && (
        <div className="treasury-item-body">
          {item.description && <p>{item.description}</p>}
          {page && <p><Link to={`/wiki/${page.slug}`}>Read about it in the wiki →</Link></p>}
          {item.known_properties.length > 0 && <ul className="treasury-props">{item.known_properties.map((p, k) => <li key={k} className={p.startsWith('Curse: ') ? 'is-curse' : ''}>{p}</li>)}</ul>}
          {item.attunement === 'required' && <p className="muted">Requires attunement.</p>}
          {item.attunement === 'unknown' && <p className="muted">Whether it needs attunement is not yet known.</p>}
          {isDm && secret && <RevealPanel item={item} secret={secret} run={run} busy={busy} />}

          {access !== 'read' && (
            <div className="treasury-row-actions" role="group" aria-label={`Actions for ${item.name}`}>
              {item.quantity > 1 && (
                <label className="treasury-qty">How many <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ''))} aria-label={`How many of ${item.name}`} /> <span className="muted">of {item.quantity}</span></label>
              )}
              {own && characterId && (
                <>
                  <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.editItem(item.id, { equipped: !item.equipped }, null, item.version), item.equipped ? 'Unequipped.' : 'Equipped.')}>{item.equipped ? 'Unequip' : 'Equip'}</button>
                  {item.attunement === 'required' && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.editItem(item.id, { attuned: !item.attuned }, null, item.version), item.attuned ? 'Attunement ended.' : 'Attuned.')}>{item.attuned ? 'End attunement' : 'Attune'}</button>}
                  {item.category === 'consumable' && <button type="button" className="button small" disabled={busy} onClick={() => void run(() => treasury.removeItem(item.id, n, 'use'), `Used ${n}.`)}>Use {n > 1 ? n : 'one'}</button>}
                  <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(async () => treasury.moveItem(item.id, item.holder_id, t.stashId ?? (await treasury.holder(null)), n), 'Put in the party stash.')}>To the stash</button>
                  <button type="button" className={mode === 'offer' ? 'button small' : 'button small secondary'} onClick={() => setMode(mode === 'offer' ? '' : 'offer')}>Offer to…</button>
                </>
              )}
              {canTake && myChars.map((c) => (
                <button key={c.id} type="button" className="button small" disabled={busy} onClick={() => void take(c.id)}>Take for {c.title}</button>
              ))}
              {(own || canTake) && <button type="button" className="button small secondary" disabled={busy} onClick={() => { if (window.confirm(`Throw away ${n} × ${item.name}? This is recorded in the history.`)) void run(() => treasury.removeItem(item.id, n, 'discard'), 'Discarded.'); }}>Discard</button>}
              {(own && editable) && <button type="button" className={mode === 'edit' ? 'button small' : 'button small secondary'} onClick={openEdit}>Edit</button>}
              {isDm && <button type="button" className={mode === 'adjust' ? 'button small' : 'button small secondary'} onClick={openAdjust}>Correct</button>}
            </div>
          )}

          {mode === 'offer' && (
            <form className="treasury-form" onSubmit={(e) => { e.preventDefault(); void run(() => treasury.offer(item.id, n, offerTo, note), 'Offer sent.').then((ok) => ok && setMode('')); }}>
              <div className="treasury-inline">
                <select value={offerTo} onChange={(e) => setOfferTo(e.target.value)} required aria-label="Offer to">
                  <option value="">Offer {n > 1 ? `${n} ` : ''}to…</option>
                  {party.filter((p) => p.id !== characterId).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
                <input placeholder="A note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} aria-label="Note" />
                <button type="submit" className="button small" disabled={busy || !offerTo}>Offer</button>
              </div>
              <p className="muted">Their player accepts or declines it. It stays with you until then.</p>
            </form>
          )}
          {mode === 'edit' && (
            <form className="treasury-form" onSubmit={(e) => {
              e.preventDefault();
              void run(() => treasury.editItem(item.id, edit, isDm && secretEdit ? secretPayload(secretEdit) : isDm && secret && !secretEdit ? {} : null, item.version), 'Saved.').then((ok) => ok && setMode(''));
            }}>
              <div className="form-grid">
                <label>Name<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required maxLength={120} /></label>
                <label>Kind<select value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value as Category })}>{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select></label>
                <label>Rarity<select value={edit.rarity} onChange={(e) => setEdit({ ...edit, rarity: e.target.value as Rarity })}>{RARITIES.map((r) => <option key={r} value={r}>{RARITY_LABEL[r]}</option>)}</select></label>
                <label className="span-2">Description<textarea rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={4000} /></label>
              </div>
              {isDm && (secretEdit ? <SecretEditor value={secretEdit} onChange={setSecretEdit} onRemove={() => setSecretEdit(null)} />
                : <button type="button" className="button small secondary" onClick={() => setSecretEdit(emptySecret())}>Add secret details</button>)}
              <p className="treasury-row-actions"><button type="submit" className="button small" disabled={busy}>Save</button></p>
            </form>
          )}
          {mode === 'adjust' && (
            <form className="treasury-form dm-only" onSubmit={(e) => { e.preventDefault(); void run(() => treasury.adjustItem(item.id, Number(fix), reason), 'Corrected.').then((ok) => ok && setMode('')); }}>
              <div className="treasury-inline">
                <label>Set the quantity to <input inputMode="numeric" value={fix} onChange={(e) => setFix(e.target.value.replace(/[^0-9]/g, ''))} aria-label="New quantity" required /></label>
                <input placeholder="Reason (recorded)" value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} aria-label="Reason" />
                <button type="submit" className="button small danger" disabled={busy || !reason.trim() || fix === '' || Number(fix) === item.quantity}>Correct</button>
              </div>
              <p className="muted">0 removes the item. The change and the reason are kept in the history.</p>
            </form>
          )}
        </div>
      )}
    </li>
  );
}

function RevealPanel({ item, secret, run, busy }: { item: Item; secret: ItemSecret; run: Run; busy: boolean }) {
  const hidden = secret.properties.map((p, k) => ({ ...p, k })).filter((p) => !p.revealed);
  const nameHidden = secret.true_name && !secret.name_revealed;
  if (!nameHidden && !hidden.length && !secret.true_attunement && !secret.true_rarity && !secret.dm_description) return null;
  return (
    <div className="dm-only treasury-reveal">
      <p><span className="badge badge-dm">DM only</span> {nameHidden && <>Truly: <strong>{secret.true_name}</strong>. </>}{secret.dm_description}</p>
      {hidden.length > 0 && <ul className="treasury-props">{hidden.map((p) => <li key={p.k} className={p.curse ? 'is-curse' : ''}>{p.curse ? 'Curse: ' : ''}{p.text} <button type="button" className="button small secondary" aria-label={`Reveal: ${p.text.slice(0, 60)}`} disabled={busy} onClick={() => void run(() => treasury.reveal(item.id, 'property', p.k), 'Revealed.')}>Reveal</button></li>)}</ul>}
      <p className="treasury-row-actions">
        {nameHidden && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.reveal(item.id, 'name'), 'Name revealed.')}>Reveal the name</button>}
        {secret.true_attunement && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.reveal(item.id, 'attunement'), 'Attunement revealed.')}>Reveal attunement</button>}
        {secret.true_rarity && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.reveal(item.id, 'rarity'), 'Rarity revealed.')}>Reveal rarity</button>}
        {(nameHidden || hidden.length > 0) && <button type="button" className="button small" disabled={busy} onClick={() => { if (window.confirm('Reveal everything about this item to the players?')) void run(() => treasury.reveal(item.id, 'all'), 'Fully identified.'); }}>Identify fully</button>}
      </p>
    </div>
  );
}

// ---------- loot ----------

function LootTab({ t, isDm, run, busy, canClaim }: { t: Treasury; isDm: boolean; run: Run; busy: boolean; canClaim: boolean }) {
  const [title, setTitle] = useState('');
  const sessions = useLoad(async () => {
    if (!isDm) return [];
    const { listSessions } = await import('../lib/api.ts');
    return listSessions();
  }, [isDm]);
  const [session, setSession] = useState('');
  const [note, setNote] = useState('');
  const open = t.bundles.filter((b) => !b.closed_at && (isDm || b.released_at));
  const closed = t.bundles.filter((b) => b.closed_at);
  const party = t.characters.filter((c) => c.is_party_member);
  return (
    <section aria-label="Loot">
      {isDm && (
        <form className="panel treasury-form" onSubmit={(e) => {
          e.preventDefault();
          void run(() => treasury.saveBundle({ title, note, session_article_id: session || null }), 'Loot bundle created.').then((ok) => { if (ok) { setTitle(''); setNote(''); setSession(''); } });
        }}>
          <h2>New loot bundle <span className="badge badge-dm">DM</span></h2>
          <p className="muted">Fill it, then release it: players see it only after that. Nothing is handed out until they claim it or you assign it.</p>
          <div className="treasury-inline">
            <input placeholder="For example: The quarry storeroom" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} aria-label="Bundle title" />
            <select value={session} onChange={(e) => setSession(e.target.value)} aria-label="Session journal">
              <option value="">No session</option>
              {(sessions.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select>
            <button type="submit" className="button small" disabled={busy || !title.trim()}>Create</button>
          </div>
          <label>Note for the players (optional)
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
          </label>
        </form>
      )}
      {open.length === 0 && <p className="treasury-empty">No loot is waiting to be claimed.</p>}
      {open.map((b) => <BundleView key={b.id} b={b} t={t} isDm={isDm} run={run} busy={busy} canClaim={canClaim} party={party} />)}
      {closed.length > 0 && (
        <details className="treasury-closed">
          <summary>Earlier loot ({closed.length})</summary>
          <ul>{closed.map((b) => <li key={b.id}>{b.title} <span className="muted">· closed {new Date(b.closed_at!).toLocaleDateString()}</span></li>)}</ul>
        </details>
      )}
    </section>
  );
}

function BundleView({ b, t, isDm, run, busy, canClaim, party }: { b: Bundle; t: Treasury; isDm: boolean; run: Run; busy: boolean; canClaim: boolean; party: Treasury['characters'] }) {
  const holder = t.holders.find((h) => h.bundle_id === b.id) ?? null;
  const items = holder ? t.items.filter((i) => i.holder_id === holder.id) : [];
  const purse = purseOf(holder);
  const mine = party.filter((p) => isDm || t.controlled.has(p.id));
  const [claimFor, setClaimFor] = useState(mine[0]?.id ?? '');
  const [coins, setCoins] = useState<Partial<Record<Denom, string>>>({});
  const clean = cleanCoins(coins);
  const hasCoins = DENOMS.some((d) => purse[d] > 0);
  const live = !!b.released_at;
  return (
    <section className={`panel treasury-bundle${live ? '' : ' dm-only'}`} aria-label={b.title}>
      <div className="treasury-holder-head">
        <h2>{b.title} {!live && <span className="badge badge-dm">Not released</span>}</h2>
        <Purse purse={purse} />
      </div>
      {b.note && <p>{b.note}</p>}
      {b.session_article_id && t.pages.get(b.session_article_id) && (
        <p className="muted">From <Link to={`/wiki/${t.pages.get(b.session_article_id)!.slug}`}>{t.pages.get(b.session_article_id)!.title}</Link></p>
      )}
      {isDm && holder && (
        <div className="treasury-tools">
          <CoinTools holder={holder} ensure={async () => holder.id} access="dm" isStash={false} stashId={t.stashId} party={party} characterId={null} run={run} busy={busy} />
          <AddItem ensure={async () => holder.id} isDm run={run} busy={busy} pages={t.pages} />
        </div>
      )}
      {items.length === 0 && !hasCoins && <p className="muted">Empty.</p>}
      {(canClaim && live) && mine.length > 1 && (
        <label className="treasury-inline">Claim for
          <select value={claimFor} onChange={(e) => setClaimFor(e.target.value)}>{mine.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
        </label>
      )}
      <ul className="treasury-items">
        {items.map((i) => (
          <li key={i.id} className="treasury-item">
            <div className="treasury-item-head static">
              <span className="treasury-item-name">{i.quantity > 1 ? `${i.quantity} × ` : ''}{i.name}</span>
              <span className="treasury-item-badges">
                {i.identification !== 'identified' && <span className="badge badge-draft">Unidentified</span>}
                {i.rarity !== 'mundane' && <span className={`rarity rarity-${i.rarity}`}>{RARITY_LABEL[i.rarity]}</span>}
              </span>
            </div>
            {i.description && <p className="treasury-item-body">{i.description}</p>}
            <p className="treasury-row-actions">
              {canClaim && live && claimFor && (
                <button type="button" className="button small" disabled={busy} onClick={() => void run(async () => treasury.moveItem(i.id, i.holder_id, await treasury.holder(claimFor), 1), `${i.name} claimed.`)}>
                  Claim {i.quantity > 1 ? 'one ' : ''}for {party.find((p) => p.id === claimFor)?.title}
                </button>
              )}
              {canClaim && live && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(async () => treasury.moveItem(i.id, i.holder_id, t.stashId ?? (await treasury.holder(null)), i.quantity), 'Moved to the party stash.')}>To the party stash</button>}
            </p>
          </li>
        ))}
      </ul>
      {canClaim && live && hasCoins && claimFor && (
        <form className="treasury-form" onSubmit={(e) => { e.preventDefault(); if (clean) void run(async () => treasury.moveCoins(holder!.id, await treasury.holder(claimFor), clean), 'Coins claimed.').then((ok) => ok && setCoins({})); }}>
          <p><strong>Take coins</strong> for {party.find((p) => p.id === claimFor)?.title}</p>
          <CoinInputs value={coins} onChange={setCoins} idPrefix={`loot-${b.id}`} />
          <p className="treasury-row-actions">
            <button type="submit" className="button small" disabled={busy || !clean}>Take</button>
            <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(async () => treasury.moveCoins(holder!.id, t.stashId ?? (await treasury.holder(null)), { pp: purse.pp, gp: purse.gp, ep: purse.ep, sp: purse.sp, cp: purse.cp }), 'All coins moved to the stash.')}>All to the party stash</button>
          </p>
        </form>
      )}
      {isDm && (
        <p className="treasury-row-actions">
          {!live && <button type="button" className="button small" disabled={busy} onClick={() => void run(() => treasury.bundleState(b.id, 'release'), 'Released to the players.')}>Release to the players</button>}
          {live && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.bundleState(b.id, 'close_to_stash'), 'Closed; leftovers moved to the stash.')}>Close, leftovers to the stash</button>}
          {live && <button type="button" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.bundleState(b.id, 'close'), 'Closed.')}>Close</button>}
          {!live && <button type="button" className="button small danger" disabled={busy} onClick={() => { if (window.confirm(`Delete "${b.title}" and everything in it?`)) void run(() => treasury.bundleState(b.id, 'delete'), 'Deleted.'); }}>Delete</button>}
        </p>
      )}
    </section>
  );
}

// ---------- history ----------

function History({ isDm, run, busy, holder, compact = false }: { isDm: boolean; run: Run; busy: boolean; holder?: string; compact?: boolean }) {
  const [limit, setLimit] = useState(compact ? 8 : 60);
  const history = useLoad(() => loadHistory(limit, holder), [limit, holder, busy]);
  const [fixing, setFixing] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const rows = history.data ?? [];
  const corrected = new Set(rows.map((r) => r.corrects).filter((x): x is number => x !== null));
  const body = (
    <>
      {history.error && <p className="form-error">{history.error}</p>}
      {!history.data && !history.error && <p className="muted" role="status">Loading the history…</p>}
      {history.data && rows.length === 0 && <p className="muted">Nothing has happened here yet.</p>}
      <ol className="treasury-history">
        {rows.map((e) => (
          <li key={e.id} className={e.dm_only ? 'dm-only' : ''}>
            <time dateTime={e.at}>{new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            <span>{describeEntry(e)}{e.note && e.action !== 'reveal' && e.action !== 'edit' ? <span className="muted"> — {e.note}</span> : null}</span>
            <span className="muted">{e.actor_name}</span>
            {corrected.has(e.id) && <span className="badge badge-draft">Corrected</span>}
            {isDm && !corrected.has(e.id) && e.action !== 'correct' && ['grant', 'deposit', 'take', 'claim', 'assign', 'give', 'transfer', 'return', 'split', 'spend', 'add'].includes(e.action) && (
              fixing === e.id ? (
                <form className="treasury-inline" onSubmit={(ev) => { ev.preventDefault(); void run(() => treasury.correct(e.id, reason), 'Reversed.').then((ok) => { if (ok) { setFixing(null); setReason(''); history.reload(); } }); }}>
                  <input placeholder="Why (recorded)" value={reason} onChange={(ev) => setReason(ev.target.value)} required maxLength={500} aria-label="Reason for the correction" />
                  <button type="submit" className="button small danger" disabled={busy || !reason.trim()}>Reverse</button>
                  <button type="button" className="button small secondary" onClick={() => setFixing(null)}>Cancel</button>
                </form>
              ) : <button type="button" className="button small secondary" onClick={() => setFixing(e.id)}>Reverse…</button>
            )}
          </li>
        ))}
      </ol>
      {rows.length === limit && <button type="button" className="button small secondary" onClick={() => setLimit(limit + 60)}>Show older</button>}
    </>
  );
  return compact ? (
    <details className="treasury-recent">
      <summary>Recent changes</summary>
      {body}
    </details>
  ) : <section className="panel" aria-label="History"><h2>History</h2><p className="muted">Every change is kept. Mistakes are fixed by a correction, never by rewriting.</p>{body}</section>;
}

// ---------- DM: who plays whom ----------

function PlayerLinks({ t, run, busy }: { t: Treasury; run: Run; busy: boolean }) {
  const players = useLoad(() => treasury.players(), []);
  const links = useLoad(() => loadControllers(), [busy]);
  const party = t.characters.filter((c) => c.is_party_member);
  return (
    <details className="panel dm-only treasury-links">
      <summary><strong>Who manages which character</strong> <span className="badge badge-dm">DM</span></summary>
      <p className="muted">A player changes only the inventories of the characters linked to their account; everything else they can only read.</p>
      {players.error && <p className="form-error">{players.error}</p>}
      <table className="treasury-table">
        <thead><tr><th scope="col">Character</th>{(players.data ?? []).map((p) => <th key={p.user_id} scope="col">{p.display_name}</th>)}</tr></thead>
        <tbody>
          {party.map((c) => (
            <tr key={c.id}>
              <th scope="row">{c.title}</th>
              {(players.data ?? []).map((p) => {
                const on = (links.data ?? []).some((l) => l.character_id === c.id && l.user_id === p.user_id);
                return (
                  <td key={p.user_id}>
                    <input type="checkbox" checked={on} disabled={busy || !links.data} aria-label={`${p.display_name} manages ${c.title}`}
                      onChange={() => void run(() => treasury.setController(c.id, p.user_id, !on), on ? 'Unlinked.' : 'Linked.')} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
