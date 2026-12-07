import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { getSettings } from '../lib/api.ts';
import { useIsDm, useSession } from '../lib/session.tsx';
import { SRD_ATTRIBUTION, SRD_ITEMS, searchSrd, type SrdItem } from '../lib/srdItems.ts';
import {
  CATEGORIES, CATEGORY_LABEL, COIN_NAME, DENOMS, RARITIES, RARITY_LABEL, cleanCoins, convertExact, describeEntry, formatCoins,
  loadControllers, loadHistory, loadTreasury, matchesItem, purseOf, splitCoins, treasury, worthInGp,
  type Bundle, type Category, type Denom, type Holder, type Item, type ItemSecret, type Rarity, type Treasury,
} from '../lib/treasury.ts';
import { useLoad } from '../lib/useLoad.ts';
import '../styles/treasury.css';

type Run = (action: () => Promise<unknown>, said: string) => Promise<boolean>;
type Access = 'own' | 'shared' | 'dm' | 'read';
type PvTab = 'mine' | 'party' | 'ground';
type Sheet =
  | { kind: 'item'; id: string }
  | { kind: 'coins'; holder: string | null; characterId: string | null }
  | { kind: 'add'; holder: string | null; characterId: string | null }
  | { kind: 'links' }
  | null;

/** The layout switches to one column at a time below this width (the reference does the same). */
const NARROW = '(max-width: 1199px)';
function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(NARROW).matches);
  useEffect(() => {
    const m = window.matchMedia?.(NARROW);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

const initials = (s: string) => s.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
const CATEGORY_GLYPH: Record<Category, string> = { weapon: '⚔', armor: '⛨', gear: '⚒', magic: '✦', consumable: '⚱', quest: '⚑', treasure: '◆', other: '•' };
/** A label that lists everything the tile shows, so a screen reader hears the same as a sighted reader. */
function tileLabel(i: Item, hasSecret: boolean) {
  return [
    `${i.quantity > 1 ? `${i.quantity} × ` : ''}${i.name}`,
    i.equipped ? 'Equipped' : '',
    i.attuned ? 'Attuned' : '',
    i.identification === 'partial' ? 'Partly identified' : i.identification === 'unidentified' ? 'Unidentified' : '',
    i.rarity !== 'mundane' ? RARITY_LABEL[i.rarity] : '',
    hasSecret ? 'Secrets' : '',
  ].filter(Boolean).join(', ');
}

/** The Treasury: what each character carries, the party stash, loot waiting to be claimed, and history. */
export function TreasuryPage() {
  const isDm = useIsDm();
  const { state } = useSession();
  const userId = state.kind === 'member' ? state.userId : '';
  const data = useLoad(() => loadTreasury(isDm, userId), [isDm, userId]);
  const settings = useLoad(getSettings, []);
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [sheet, setSheet] = useState<Sheet>(null);
  const [activity, setActivity] = useState(params.get('c') === 'history');
  const [mobileTab, setMobileTab] = useState<'dm' | 'player'>('dm');
  const [showPlayerView, setShowPlayerView] = useState(true);
  const narrow = useNarrow();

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
  // Which character the player view shows, and which of its tabs (?c= keeps the old deep links working).
  const c = params.get('c');
  const mine = t ? party.filter((p) => isDm || t.controlled.has(p.id)) : [];
  const ordered = t ? [...mine, ...party.filter((p) => !mine.includes(p))] : [];
  const viewing = ordered.find((p) => p.id === c)?.id ?? ordered.find((p) => p.id === params.get('v'))?.id ?? ordered[0]?.id ?? null;
  const pvTab: PvTab = c === 'stash' ? 'party' : c === 'loot' ? 'ground' : 'mine';
  // Another device may have changed things: refresh on every tab change and when the window comes back.
  const choose = (key: string, keepViewing = true) => {
    setParams((p) => {
      if (keepViewing && viewing && (key === 'stash' || key === 'loot')) p.set('v', viewing);
      p.set('c', key);
      return p;
    }, { replace: true });
    data.reload();
  };

  if (data.error && !t) return <div className="treasury ls"><p className="form-error ls-boot" role="alert">{data.error} <button type="button" className="ls-btn" onClick={data.reload}>Try again</button></p></div>;
  if (!t) return <div className="treasury ls"><p className="ls-boot" role="status">Opening the Treasury…</p></div>;

  const canUseShared = isDm || t.controlled.size > 0;
  const accessOf = (h: Holder | null, characterId: string | null): Access =>
    isDm ? 'dm' : characterId ? (t.controlled.has(characterId) ? 'own' : 'read') : h?.kind === 'bundle' ? 'read' : canUseShared ? 'shared' : 'read';
  const holderOfChar = (id: string) => t.holders.find((h) => h.character_id === id) ?? null;
  const stash = t.holders.find((h) => h.kind === 'stash') ?? null;
  const openBundles = t.bundles.filter((b) => b.released_at && !b.closed_at);
  const sheetItem = sheet?.kind === 'item' ? t.items.find((i) => i.id === sheet.id) ?? null : null;
  const sheetHolder = sheetItem ? t.holders.find((h) => h.id === sheetItem.holder_id) ?? null : null;
  const campaign = settings.data?.title || 'Chronicle';
  const dmWide = isDm && !narrow;
  const showDm = isDm && (!narrow || mobileTab === 'dm');
  const showPv = !isDm || (narrow ? mobileTab === 'player' : showPlayerView);
  const openItem = (id: string) => setSheet({ kind: 'item', id });
  const ensureFor = (characterId: string | null) => async () =>
    (characterId ? holderOfChar(characterId)?.id : stash?.id) ?? (await treasury.holder(characterId));

  const activityLog = (
    <section className={`ls-activity${activity ? ' open' : ''}`} aria-label="Activity log">
          <button type="button" className="ls-activity-bar" aria-expanded={activity} onClick={() => { setActivity(!activity); data.reload(); }}>
            <span aria-hidden="true">⟲</span> <strong>Activity Log</strong>
            <span className="ls-top-spacer" />
            <span aria-hidden="true" className="ls-chev">{activity ? '⌄' : '›'}</span>
          </button>
          {activity && <div className="ls-activity-body"><History isDm={isDm} run={run} busy={busy} /></div>}
        </section>
  );

  return (
    <div className={`treasury ls${isDm ? ' ls-is-dm' : ' ls-is-player'}${dmWide && !showPlayerView ? ' ls-no-pv' : ''}`}>
      <header className="ls-top">
        <span className="ls-badge">Treasury</span>
        <h1 className="ls-top-title">The Treasury</h1>
        <span className="ls-top-spacer" />
        <Link className="ls-btn ls-btn-outline" to="/"><span aria-hidden="true">↩</span> <span className="ls-long">Back to the wiki</span><span className="ls-short">Wiki</span></Link>
        <button type="button" className="ls-btn ls-btn-primary" aria-expanded={activity} onClick={() => { setActivity(!activity); data.reload(); }}>
          <span className="ls-long">{activity ? 'Close the history' : 'Open the history'}</span><span className="ls-short">History</span>
        </button>
      </header>
      <p className="visually-hidden" role="status" aria-live="polite">{announce}</p>
      {error && <p className="ls-error" role="alert">{error} <button type="button" className="ls-link" onClick={() => setError(null)}>Dismiss</button></p>}

      {isDm && narrow && (
        <div className="ls-switch" role="tablist" aria-label="View">
          <button type="button" role="tab" aria-selected={mobileTab === 'dm'} className={mobileTab === 'dm' ? 'active' : ''} onClick={() => setMobileTab('dm')}>DM Dashboard</button>
          <button type="button" role="tab" aria-selected={mobileTab === 'player'} className={mobileTab === 'player' ? 'active' : ''} onClick={() => setMobileTab('player')}>Player View</button>
        </div>
      )}

      <div className="ls-body">
        {showDm && (
          <div className="ls-dm">
            <div className="ls-campaign">
              <h2 className="ls-campaign-title">{campaign}</h2>
              <span className="ls-chip ls-chip-count" title="Party members">
                <span aria-hidden="true">⚇</span> {party.length}<span className="visually-hidden"> party members</span>
              </span>
              <span className="ls-chip ls-chip-wide">
                <span aria-hidden="true">{openBundles.length ? '◉' : '○'}</span> {openBundles.length ? `${openBundles.length} loot drop${openBundles.length === 1 ? '' : 's'} open` : 'No loot released'}
              </span>
              <button type="button" className="ls-chip ls-chip-button" onClick={() => setSheet({ kind: 'add', holder: viewing ? holderOfChar(viewing)?.id ?? null : null, characterId: viewing })} disabled={!viewing}>
                + Quick custom item
              </button>
              <span className="ls-top-spacer" />
              {!narrow && (
                <button type="button" className="ls-icon" aria-pressed={showPlayerView} aria-label={showPlayerView ? 'Hide the player view' : 'Show the player view'} title="Player view" onClick={() => setShowPlayerView(!showPlayerView)}>
                  <EyeIcon />
                </button>
              )}
              <button type="button" className="ls-icon" aria-label="Who manages which character" title="Who manages which character" onClick={() => setSheet({ kind: 'links' })}>
                <GearIcon />
              </button>
            </div>
            <div className="ls-dm-main">
              <div className="ls-columns" aria-label="Party inventories">
                {party.map((p) => (
                  <PartyColumn key={p.id} t={t} title={p.title} slug={p.slug} characterId={p.id} holder={holderOfChar(p.id)} selected={viewing === p.id && pvTab === 'mine'}
                    onSelect={() => { choose(p.id); if (narrow) setMobileTab('player'); }} onOpen={openItem}
                    onCoins={() => setSheet({ kind: 'coins', holder: holderOfChar(p.id)?.id ?? null, characterId: p.id })}
                    onAdd={() => setSheet({ kind: 'add', holder: holderOfChar(p.id)?.id ?? null, characterId: p.id })} />
                ))}
                <PartyColumn t={t} title="Party stash" slug={null} characterId={null} holder={stash} selected={pvTab === 'party'}
                  onSelect={() => { choose('stash'); if (narrow) setMobileTab('player'); }} onOpen={openItem}
                  onCoins={() => setSheet({ kind: 'coins', holder: stash?.id ?? null, characterId: null })}
                  onAdd={() => setSheet({ kind: 'add', holder: stash?.id ?? null, characterId: null })} />
              </div>
              <Catalog t={t} run={run} busy={busy} viewing={viewing} pvTab={pvTab} stash={stash} party={party}
                holderOfChar={holderOfChar} onAddCustom={() => setSheet({ kind: 'add', holder: viewing ? holderOfChar(viewing)?.id ?? null : null, characterId: viewing })}
                onLinks={() => setSheet({ kind: 'links' })} onHistory={() => { setActivity(true); data.reload(); }} />
            </div>
            {activityLog}
          </div>
        )}

        {showPv && (
          <PlayerView t={t} isDm={isDm} party={party} ordered={ordered} viewing={viewing} pvTab={pvTab} choose={choose} run={run} busy={busy}
            accessOf={accessOf} holderOfChar={holderOfChar} stash={stash} canUseShared={canUseShared} onOpen={openItem}
            onCoins={(holder, characterId) => setSheet({ kind: 'coins', holder, characterId })}
            onAdd={(holder, characterId) => setSheet({ kind: 'add', holder, characterId })} />
        )}
      </div>

      {!showDm && activityLog}

      {sheet?.kind === 'item' && sheetItem && (
        <SheetFrame title={sheetItem.name} onClose={() => setSheet(null)} variant="bar">
          <ItemDetail item={sheetItem} t={t} access={accessOf(sheetHolder, sheetHolder?.character_id ?? null)} isDm={isDm} run={run} busy={busy} party={party}
            characterId={sheetHolder?.kind === 'character' ? sheetHolder.character_id : null} />
        </SheetFrame>
      )}
      {sheet?.kind === 'coins' && (
        <SheetFrame title={sheet.characterId ? `Coins: ${t.characters.find((x) => x.id === sheet.characterId)?.title ?? ''}` : 'Coins: party stash'} onClose={() => setSheet(null)}>
          <Purse purse={purseOf(t.holders.find((h) => h.id === sheet.holder) ?? null)} />
          <CoinTools holder={t.holders.find((h) => h.id === sheet.holder) ?? null} ensure={ensureFor(sheet.characterId)}
            access={accessOf(t.holders.find((h) => h.id === sheet.holder) ?? null, sheet.characterId)} isStash={!sheet.characterId} stashId={t.stashId}
            party={party} characterId={sheet.characterId} run={run} busy={busy} />
        </SheetFrame>
      )}
      {sheet?.kind === 'add' && (
        <SheetFrame title={`Add an item to ${sheet.characterId ? t.characters.find((x) => x.id === sheet.characterId)?.title ?? '' : 'the party stash'}`} onClose={() => setSheet(null)}>
          <AddItem inline ensure={ensureFor(sheet.characterId)} isDm={isDm} run={async (a, s) => { const ok = await run(a, s); if (ok) setSheet(null); return ok; }} busy={busy} pages={t.pages} />
        </SheetFrame>
      )}
      {sheet?.kind === 'links' && isDm && (
        <SheetFrame title="Who manages which character" onClose={() => setSheet(null)}>
          <PlayerLinks t={t} run={run} busy={busy} />
        </SheetFrame>
      )}
    </div>
  );
}

// ---------- frames ----------

function SheetFrame({ title, onClose, children, variant = 'panel' }: { title: string; onClose(): void; children: ReactNode; variant?: 'panel' | 'bar' }) {
  const ref = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (back.current instanceof HTMLElement && back.current.isConnected) back.current.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      {variant === 'panel' && <button type="button" className="ls-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />}
      <div ref={ref} className={`ls-sheet ls-sheet-${variant}`} role="dialog" aria-label={title} tabIndex={-1}>
        <div className="ls-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="ls-icon" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="ls-sheet-body">{children}</div>
      </div>
    </>
  );
}

function EyeIcon() {
  return <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M12 5C6.5 5 2.7 9.1 1.5 12c1.2 2.9 5 7 10.5 7s9.3-4.1 10.5-7C21.3 9.1 17.5 5 12 5Zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm0-2.2a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z" /></svg>;
}
function GearIcon() {
  return <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1c.5.4 1.1.8 1.7 1l.4 2.6h4l.4-2.6c.6-.2 1.2-.6 1.7-1l2.5 1 2-3.5L19.4 13ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z" transform="translate(-1 0)" /></svg>;
}
function SearchIcon() {
  return <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M10 3a7 7 0 0 1 5.6 11.2l5 5-1.4 1.4-5-5A7 7 0 1 1 10 3Zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z" /></svg>;
}
function ListIcon() {
  return <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M3 6h18v2H3V6Zm3 5h12v2H6v-2Zm3 5h6v2H9v-2Z" /></svg>;
}

// ---------- tiles ----------

function Tiles({ items, t, onOpen, onAdd, minSlots = 8 }: { items: Item[]; t: Treasury; onOpen(id: string): void; onAdd?: () => void; minSlots?: number }) {
  // Empty slots fill the row and one more, like the reference; the first one adds an item where that is allowed.
  const filled = items.length;
  const slots = Math.max(minSlots, Math.ceil((filled + 1) / 4) * 4 + 4) - filled;
  return (
    <div className="ls-tiles">
      {items.map((i) => (
        <button key={i.id} type="button" className={`ls-tile rarity-${i.rarity}${i.equipped ? ' is-equipped' : ''}`} aria-label={tileLabel(i, t.secrets.has(i.id))} title={i.name} onClick={() => onOpen(i.id)}>
          <span className="ls-tile-glyph" aria-hidden="true">{CATEGORY_GLYPH[i.category]}</span>
          {i.identification !== 'identified' && <span className="ls-tile-flag" aria-hidden="true">?</span>}
          <span className="ls-tile-name" aria-hidden="true">{i.name}</span>
          {i.quantity > 1 && <span className="ls-tile-qty" aria-hidden="true">x{i.quantity}</span>}
        </button>
      ))}
      {Array.from({ length: slots }, (_, k) => (
        k === 0 && onAdd
          ? <button key={`e${k}`} type="button" className="ls-tile ls-tile-empty ls-tile-add" aria-label="Add an item" title="Add an item" onClick={onAdd}><span aria-hidden="true">+</span></button>
          : <span key={`e${k}`} className="ls-tile ls-tile-empty" aria-hidden="true" />
      ))}
    </div>
  );
}

function Sections({ items, t, onOpen, onAdd, minSlots }: { items: Item[]; t: Treasury; onOpen(id: string): void; onAdd?: () => void; minSlots?: number }) {
  const [closed, setClosed] = useState<Set<Category>>(new Set());
  const groups = CATEGORIES.flatMap((category) => {
    const list = items.filter((i) => i.category === category).sort((a, b) => a.name.localeCompare(b.name));
    return list.length ? [{ category, items: list }] : [];
  });
  if (!groups.length) {
    return (
      <div className="ls-section">
        <div className="ls-section-head static"><span>Nothing here yet</span></div>
        <Tiles items={[]} t={t} onOpen={onOpen} onAdd={onAdd} minSlots={minSlots} />
      </div>
    );
  }
  return (
    <>
      {groups.map((g, k) => {
        const open = !closed.has(g.category);
        const count = g.items.reduce((n, i) => n + i.quantity, 0);
        return (
          <div key={g.category} className="ls-section">
            <button type="button" className="ls-section-head" aria-expanded={open}
              onClick={() => setClosed((s) => { const n = new Set(s); if (open) n.add(g.category); else n.delete(g.category); return n; })}>
              <span className="ls-chev" aria-hidden="true">{open ? '⌄' : '›'}</span>
              <span className="ls-section-name">{CATEGORY_LABEL[g.category]}</span>
              <span className="ls-section-count">{count} {count === 1 ? 'item' : 'items'}</span>
            </button>
            {open && <Tiles items={g.items} t={t} onOpen={onOpen} onAdd={k === groups.length - 1 ? onAdd : undefined} minSlots={0} />}
          </div>
        );
      })}
    </>
  );
}

function CoinDots({ purse, label }: { purse: Record<Denom, number>; label?: string }) {
  return (
    <span className="ls-coin-dots" {...(label === '' ? { 'aria-hidden': true } : { 'aria-label': label ?? `Coins: ${formatCoins(purse)}`, role: 'img' })}>
      {DENOMS.map((d) => (
        <span key={d} className={`ls-coin ls-coin-${d}${purse[d] ? '' : ' zero'}`} title={COIN_NAME[d]}>
          <i aria-hidden="true" />{purse[d].toLocaleString('en-US')}
        </span>
      ))}
    </span>
  );
}

// ---------- DM: one column per party member ----------

function PartyColumn({ t, title, slug, characterId, holder, selected, onSelect, onOpen, onCoins, onAdd }: {
  t: Treasury; title: string; slug: string | null; characterId: string | null; holder: Holder | null; selected: boolean;
  onSelect(): void; onOpen(id: string): void; onCoins(): void; onAdd(): void;
}) {
  const [tab, setTab] = useState<'equipped' | 'inventory'>('inventory');
  const items = holder ? t.items.filter((i) => i.holder_id === holder.id) : [];
  const equipped = items.filter((i) => i.equipped);
  const carried = items.filter((i) => !i.equipped);
  const purse = purseOf(holder);
  const shown = characterId ? (tab === 'equipped' ? equipped : carried) : items;
  return (
    <section className={`ls-col${selected ? ' selected' : ''}`} aria-label={`${title}: inventory`}>
      <div className="ls-col-head">
        <button type="button" className="ls-col-name" onClick={onSelect} aria-label={`Show ${title} in the player view`}>{title}</button>
        <span className={`ls-avatar ls-avatar-sm${characterId ? '' : ' ls-avatar-shared'}`} aria-hidden="true">{characterId ? initials(title) : 'S'}</span>
        <span className="ls-col-meta">
          <span className="ls-col-kind">{characterId ? 'Party member' : 'Shared'}</span>
          <span className="ls-col-sub">{items.length} {items.length === 1 ? 'entry' : 'entries'}</span>
        </span>
        <span className="ls-col-tools">
          {slug && <Link className="ls-round" to={`/wiki/${slug}`} aria-label={`${title}: wiki page`} title="Wiki page">↗</Link>}
          <button type="button" className="ls-round" onClick={onCoins} aria-label={`${title}: coins`} title="Coins">◎</button>
          <button type="button" className="ls-round" onClick={onAdd} aria-label={`${title}: add an item`} title="Add an item">＋</button>
        </span>
      </div>
      <div className="ls-col-coins">
        {DENOMS.map((d) => (
          <span key={d} className={`ls-coin-chip ls-coin-${d}${purse[d] ? ' has' : ''}`}><i aria-hidden="true" />{purse[d].toLocaleString('en-US')} {d.toUpperCase()}</span>
        ))}
      </div>
      {characterId ? (
        <div className="ls-col-tabs" role="tablist" aria-label={`${title}: what to show`}>
          <button type="button" role="tab" aria-selected={tab === 'equipped'} className={tab === 'equipped' ? 'active' : ''} onClick={() => setTab('equipped')}>Equipped <small>{equipped.length}</small></button>
          <button type="button" role="tab" aria-selected={tab === 'inventory'} className={tab === 'inventory' ? 'active' : ''} onClick={() => setTab('inventory')}>Inventory <small>{carried.length}</small></button>
        </div>
      ) : (
        <div className="ls-col-tabs"><span className="active">Stash <small>{items.length}</small></span></div>
      )}
      <div className="ls-col-scroll">
        <Sections items={shown} t={t} onOpen={onOpen} onAdd={onAdd} />
      </div>
      <div className="ls-col-foot">
        <span>Purse worth</span>
        <strong>{worthInGp(purse).toLocaleString('en-US', { maximumFractionDigits: 2 })} gp</strong>
      </div>
    </section>
  );
}

// ---------- DM: tools rail and catalogue ----------

const CATALOG_TYPES = CATEGORIES.filter((c) => SRD_ITEMS.some((i) => i.category === c));
const CATALOG_RARITIES = RARITIES.filter((r) => SRD_ITEMS.some((i) => i.rarity === r));

function Catalog({ t, run, busy, viewing, pvTab, stash, party, holderOfChar, onAddCustom, onLinks, onHistory }: {
  t: Treasury; run: Run; busy: boolean; viewing: string | null; pvTab: PvTab; stash: Holder | null; party: Treasury['characters'];
  holderOfChar(id: string): Holder | null; onAddCustom(): void; onLinks(): void; onHistory(): void;
}) {
  const [tab, setTab] = useState<'items' | 'coins' | 'loot'>('items');
  const [hidden, setHidden] = useState(false);
  const [q, setQ] = useState('');
  const [type, setType] = useState<Category | ''>('');
  const [rarity, setRarity] = useState<Rarity | ''>('');
  const [sort, setSort] = useState<'az' | 'za' | 'rarity'>('az');
  const [coins, setCoins] = useState<Record<Denom, number>>({ pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 });
  // Whoever the player view shows receives what is given here.
  const toStash = pvTab === 'party' || !viewing;
  const target = toStash ? 'the party stash' : party.find((p) => p.id === viewing)?.title ?? '';
  const ensure = async () => (toStash ? stash?.id : holderOfChar(viewing!)?.id) ?? (await treasury.holder(toStash ? null : viewing));
  const list = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out = SRD_ITEMS.filter((i) => (!type || i.category === type) && (!rarity || i.rarity === rarity) && words.every((w) => i.name.toLowerCase().includes(w)));
    const rank = (r: Rarity) => RARITIES.indexOf(r);
    return out.sort((a, b) => (sort === 'rarity' ? rank(a.rarity) - rank(b.rarity) : 0) || (sort === 'za' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name))).slice(0, 200);
  }, [q, type, rarity, sort]);
  const give = (s: SrdItem) => run(async () => treasury.addItem(await ensure(), {
    name: s.name, category: s.category, rarity: s.rarity, quantity: 1, description: s.facts, attunement: s.attunement ? 'required' : 'none', srd_key: s.key, article_id: null,
  }), `${s.name} given to ${target}.`);
  const clean = cleanCoins(coins);
  const bump = (d: Denom, n: number) => setCoins((c) => ({ ...c, [d]: Math.min(1_000_000, c[d] + n) }));

  const rail = (
    <nav className="ls-rail" aria-label="Tools">
      <span className="ls-rail-label">Tools</span>
      <button type="button" onClick={onAddCustom} disabled={!viewing && !stash}>Custom<br />item</button>
      <button type="button" aria-pressed={tab === 'loot' && !hidden} onClick={() => { setTab('loot'); setHidden(false); }}>Loot<br />drop</button>
      <button type="button" aria-pressed={tab === 'coins' && !hidden} onClick={() => { setTab('coins'); setHidden(false); }}>Coins</button>
      <button type="button" onClick={onLinks}>Players</button>
      <button type="button" onClick={onHistory}>History</button>
      <span className="ls-top-spacer" />
      <button type="button" className="ls-rail-hide" aria-expanded={!hidden} onClick={() => setHidden(!hidden)}><span aria-hidden="true">{hidden ? '‹' : '›'}</span><br />{hidden ? 'Show' : 'Hide'}</button>
    </nav>
  );
  if (hidden) return rail;
  return (
    <>
      {rail}
      <section className="ls-catalog" aria-label="Catalogue">
        <div className="ls-cat-tabs" role="tablist" aria-label="Catalogue">
          {([['items', 'Items'], ['coins', 'Coins'], ['loot', 'Loot drops']] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        {tab === 'items' && (
          <div className="ls-cat-scroll">
            <label className="ls-search">
              <SearchIcon />
              <span className="visually-hidden">Search the rules items</span>
              <input type="search" placeholder="Search items..." value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <div className="ls-filters">
              <div className="ls-filter-row" role="group" aria-label="Type">
                <span className="ls-filter-label">Type</span>
                <button type="button" className="ls-fchip" aria-pressed={!type} onClick={() => setType('')}>All</button>
                {CATALOG_TYPES.map((c) => <button key={c} type="button" className="ls-fchip" aria-pressed={type === c} onClick={() => setType(type === c ? '' : c)}>{CATEGORY_LABEL[c]}</button>)}
              </div>
              <div className="ls-filter-row" role="group" aria-label="Rarity">
                <span className="ls-filter-label">Rarity</span>
                <button type="button" className="ls-fchip" aria-pressed={!rarity} onClick={() => setRarity('')}>All</button>
                {CATALOG_RARITIES.map((r) => <button key={r} type="button" className="ls-fchip" aria-pressed={rarity === r} onClick={() => setRarity(rarity === r ? '' : r)}>{RARITY_LABEL[r]}</button>)}
              </div>
              <div className="ls-filter-row" role="group" aria-label="Sort">
                <span className="ls-filter-label">Sort</span>
                {([['az', 'A–Z'], ['za', 'Z–A'], ['rarity', 'Rarity']] as const).map(([k, label]) => <button key={k} type="button" className="ls-fchip" aria-pressed={sort === k} onClick={() => setSort(k)}>{label}</button>)}
              </div>
            </div>
            <p className="ls-cat-target">Giving to <strong>{target || 'nobody yet'}</strong> · {list.length} rules item{list.length === 1 ? '' : 's'}</p>
            <ul className="ls-cards">
              {list.map((s) => (
                <li key={s.key} className={`ls-card rarity-${s.rarity}`}>
                  <span className="ls-card-bar" aria-hidden="true" />
                  <span className="ls-card-main">
                    <span className="ls-card-name">{s.name}</span>
                    <span className="ls-card-meta">
                      <span className="ls-rarity-badge">{RARITY_LABEL[s.rarity]}</span>
                      <span className="ls-card-type">· {CATEGORY_LABEL[s.category]}</span>
                    </span>
                  </span>
                  <button type="button" className="ls-card-action" disabled={busy || !target} onClick={() => void give(s)} aria-label={`Give ${s.name} to ${target}`}>Give</button>
                </li>
              ))}
            </ul>
            <p className="ls-attribution">{SRD_ATTRIBUTION}</p>
          </div>
        )}
        {tab === 'coins' && (
          <form className="ls-cat-scroll ls-award" onSubmit={(e) => { e.preventDefault(); if (clean && target) void run(async () => treasury.moveCoins(null, await ensure(), clean), `${formatCoins(clean)} given to ${target}.`).then((ok) => ok && setCoins({ pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 })); }}>
            <h3>Award coins</h3>
            <p className="ls-muted">The DM gives coins from outside the party (treasure, pay, rewards). Recorded in the history.</p>
            <div className="ls-award-coins" aria-hidden="true">{DENOMS.map((d) => <span key={d} className={`ls-big-coin ls-coin-${d}`}>{d.toUpperCase()}</span>)}</div>
            {DENOMS.map((d) => (
              <div key={d} className="ls-award-row">
                <span className={`ls-coin ls-coin-${d}`}><i aria-hidden="true" /></span>
                <label htmlFor={`award-${d}`} className="ls-award-name">{COIN_NAME[d][0]!.toUpperCase() + COIN_NAME[d].slice(1)}</label>
                {[1, 5, 10, 100].map((n) => <button key={n} type="button" className="ls-step" onClick={() => bump(d, n)} aria-label={`Add ${n} ${d}`}>+{n}</button>)}
                <input id={`award-${d}`} inputMode="numeric" value={coins[d] || ''} placeholder="0" onChange={(e) => setCoins({ ...coins, [d]: Math.min(1_000_000, Number(e.target.value.replace(/[^0-9]/g, '')) || 0) })} />
              </div>
            ))}
            <button type="submit" className="ls-wide-btn" disabled={busy || !clean || !target}>{clean ? `Give ${formatCoins(clean)} to ${target}` : `Give to ${target}`}</button>
          </form>
        )}
        {tab === 'loot' && <div className="ls-cat-scroll"><LootTab t={t} isDm run={run} busy={busy} canClaim /></div>}
      </section>
    </>
  );
}

// ---------- the player view ----------

function PlayerView({ t, isDm, party, ordered, viewing, pvTab, choose, run, busy, accessOf, holderOfChar, stash, canUseShared, onOpen, onCoins, onAdd }: {
  t: Treasury; isDm: boolean; party: Treasury['characters']; ordered: Treasury['characters']; viewing: string | null; pvTab: PvTab;
  choose(key: string, keepViewing?: boolean): void; run: Run; busy: boolean; accessOf(h: Holder | null, c: string | null): Access;
  holderOfChar(id: string): Holder | null; stash: Holder | null; canUseShared: boolean; onOpen(id: string): void;
  onCoins(holder: string | null, characterId: string | null): void; onAdd(holder: string | null, characterId: string | null): void;
}) {
  const [seg, setSeg] = useState<'equipped' | 'inventory'>('inventory');
  const [picker, setPicker] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const character = viewing ? t.characters.find((x) => x.id === viewing) ?? null : null;
  const holder = character ? holderOfChar(character.id) : null;
  const access = accessOf(holder, character?.id ?? null);
  const stashAccess = accessOf(stash, null);
  const items = (pvTab === 'party' ? (stash ? t.items.filter((i) => i.holder_id === stash.id) : []) : holder ? t.items.filter((i) => i.holder_id === holder.id) : [])
    .filter((i) => matchesItem(i, query));
  const equipped = items.filter((i) => i.equipped);
  const carried = items.filter((i) => !i.equipped);
  const purse = purseOf(pvTab === 'party' ? stash : holder);
  const nameOfHolder = (id: string) => {
    const h = t.holders.find((x) => x.id === id);
    if (!h) return 'someone';
    if (h.kind === 'stash') return 'the party stash';
    if (h.kind === 'bundle') return t.bundles.find((b) => b.id === h.bundle_id)?.title ?? 'loot';
    return t.characters.find((x) => x.id === h.character_id)?.title ?? 'someone';
  };
  const offersToMe = t.offers.filter((o) => {
    const to = t.holders.find((h) => h.id === o.to_holder);
    return to?.character_id && t.controlled.has(to.character_id);
  });
  const offersFromMe = t.offers.filter((o) => {
    const from = t.holders.find((h) => h.id === o.from_holder);
    return from?.character_id && t.controlled.has(from.character_id) && !offersToMe.includes(o);
  });
  const canChange = pvTab === 'party' ? stashAccess !== 'read' : access === 'own' || access === 'dm';
  const addHere = canChange ? () => (pvTab === 'party' ? onAdd(stash?.id ?? null, null) : onAdd(holder?.id ?? null, character?.id ?? null)) : undefined;
  const openBundles = t.bundles.filter((b) => b.released_at && !b.closed_at).length;

  return (
    <aside className="ls-pv" aria-label="Player view">
      {isDm && (
        <div className="ls-pv-note">
          <strong>As the players see it</strong>
          <p>Players get only this panel, on their own phones and computers. Each changes only the characters linked to their account and reads the rest.</p>
        </div>
      )}
      {!isDm && !canUseShared && <p className="ls-pv-note"><span>You are reading: ask the DM to link your account to your character to manage it.</span></p>}
      <div className="ls-pv-head">
        <span className="ls-avatar" aria-hidden="true">{pvTab === 'party' ? 'S' : initials(character?.title ?? '?')}</span>
        <div className="ls-pv-id">
          <h2 className={`ls-pv-name${(pvTab === 'party' ? 'Party stash' : character?.title ?? '').length > 14 ? ' long' : ''}`}>{pvTab === 'party' ? 'Party stash' : character ? <Link to={`/wiki/${character.slug}`}>{character.title}</Link> : 'No party members yet'}</h2>
          <p className="ls-pv-sub">{pvTab === 'party' ? 'Shared by the party' : access === 'own' ? 'Your character' : access === 'dm' ? 'Party member' : 'Read only'}</p>
        </div>
        <span className="ls-pv-tools">
          <button type="button" className="ls-round" aria-pressed={searching} aria-label="Search these items" onClick={() => { setSearching(!searching); if (searching) setQuery(''); }}><SearchIcon /></button>
          <button type="button" className="ls-round" aria-expanded={picker} aria-label="Choose a character" onClick={() => setPicker(!picker)}><ListIcon /></button>
        </span>
        {picker && (
          <div className="ls-picker" role="tablist" aria-label="Characters">
            {ordered.map((p) => (
              <button key={p.id} type="button" role="tab" aria-selected={viewing === p.id && pvTab === 'mine'} onClick={() => { choose(p.id); setPicker(false); }}>
                <span className="ls-avatar ls-avatar-xs" aria-hidden="true">{initials(p.title)}</span>{p.title}
                {!isDm && !t.controlled.has(p.id) && <small>read only</small>}
              </button>
            ))}
          </div>
        )}
      </div>
      {searching && (
        <label className="ls-search ls-pv-search">
          <SearchIcon /><span className="visually-hidden">Search these items</span>
          <input type="search" autoFocus placeholder={`Search ${items.length} item${items.length === 1 ? '' : 's'}`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      )}
      {pvTab !== 'ground' && (
        <div className="ls-pv-coins">
          <button type="button" className="ls-coin-pill" onClick={() => (pvTab === 'party' ? onCoins(stash?.id ?? null, null) : onCoins(holder?.id ?? null, character?.id ?? null))}
            aria-label={`Coins: ${formatCoins(purse)}`} disabled={pvTab === 'mine' && !character}>
            <CoinDots purse={purse} label="" />
          </button>
        </div>
      )}

      {offersToMe.length > 0 && (
        <section className="ls-offers" aria-label="Offers waiting for you">
          <h3>Offers waiting for you</h3>
          <ul>
            {offersToMe.map((o) => {
              const item = t.items.find((i) => i.id === o.item_id);
              return (
                <li key={o.id}>
                  <span><strong>{nameOfHolder(o.from_holder)}</strong> offers {o.quantity > 1 ? `${o.quantity} × ` : ''}<strong>{item?.name ?? 'an item'}</strong> to {nameOfHolder(o.to_holder)}{o.note && <> — “{o.note}”</>}</span>
                  <span className="ls-actions-inline">
                    <button type="button" className="ls-btn ls-btn-primary" disabled={busy} onClick={() => void run(() => treasury.decide(o.id, 'accept'), 'Accepted.')}>Accept</button>
                    <button type="button" className="ls-btn ls-btn-outline" disabled={busy} onClick={() => void run(() => treasury.decide(o.id, 'decline'), 'Declined.')}>Decline</button>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {offersFromMe.length > 0 && (
        <section className="ls-offers" aria-label="Your offers">
          <h3>Your offers, waiting for an answer</h3>
          <ul>
            {offersFromMe.map((o) => {
              const item = t.items.find((i) => i.id === o.item_id);
              return (
                <li key={o.id}>
                  <span>{o.quantity > 1 ? `${o.quantity} × ` : ''}<strong>{item?.name ?? 'an item'}</strong> from {nameOfHolder(o.from_holder)} to {nameOfHolder(o.to_holder)}</span>
                  <button type="button" className="ls-btn ls-btn-outline" disabled={busy} onClick={() => void run(() => treasury.decide(o.id, 'cancel'), 'Offer withdrawn.')}>Withdraw</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="ls-pv-tabs" role="tablist" aria-label="Inventories">
        <button type="button" role="tab" aria-selected={pvTab === 'mine'} className={pvTab === 'mine' ? 'active' : ''} onClick={() => choose(viewing ?? party[0]?.id ?? 'stash', false)}>
          {access === 'read' && !isDm ? 'Their Loot' : 'Your Loot'}
        </button>
        <button type="button" role="tab" aria-selected={pvTab === 'party'} className={pvTab === 'party' ? 'active' : ''} onClick={() => choose('stash')}>Party Loot</button>
        <button type="button" role="tab" aria-selected={pvTab === 'ground'} className={pvTab === 'ground' ? 'active' : ''} onClick={() => choose('loot')}>
          Ground{openBundles ? <span className="ls-dot" aria-label={`${openBundles} open`} /> : null}
        </button>
      </div>

      <div className="ls-pv-scroll" role="tabpanel" aria-label={pvTab === 'mine' ? character?.title ?? 'Character' : pvTab === 'party' ? 'Party stash' : 'Loot'}>
        {pvTab === 'ground' ? (
          <LootTab t={t} isDm={isDm} run={run} busy={busy} canClaim={canUseShared} />
        ) : (
          <>
            {pvTab === 'mine' && (
              <div className="ls-seg" role="group" aria-label="Show">
                <button type="button" aria-pressed={seg === 'equipped'} className={seg === 'equipped' ? 'active' : ''} onClick={() => setSeg('equipped')}>Equipped <small>{equipped.length}</small></button>
                <button type="button" aria-pressed={seg === 'inventory'} className={seg === 'inventory' ? 'active' : ''} onClick={() => setSeg('inventory')}>Inventory <small>{carried.length}</small></button>
              </div>
            )}
            {pvTab === 'mine' && !character ? <p className="ls-muted ls-pad">There are no party members yet.</p> : (
              <Sections items={pvTab === 'party' ? items : seg === 'equipped' ? equipped : carried} t={t} onOpen={onOpen} onAdd={addHere} minSlots={16} />
            )}
            {query && items.length === 0 && <p className="ls-muted ls-pad">Nothing matches.</p>}
            {(pvTab === 'party' ? stash : holder) && <div className="ls-pad"><History isDm={isDm} run={run} busy={busy} holder={(pvTab === 'party' ? stash : holder)!.id} compact /></div>}
          </>
        )}
      </div>
      {pvTab !== 'ground' && (
        <div className="ls-pv-foot">
          <span>Purse worth</span>
          <strong>{worthInGp(purse).toLocaleString('en-US', { maximumFractionDigits: 2 })} gp</strong>
        </div>
      )}
    </aside>
  );
}

// ---------- coins ----------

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

function AddItem({ ensure, isDm, run, busy, pages, inline = false }: { ensure(): Promise<string>; isDm: boolean; run: Run; busy: boolean; pages: Treasury['pages']; inline?: boolean }) {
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

  const form = (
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
  );
  if (inline) return form;
  return (
    <details className="treasury-add" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="button small">Add an item</summary>
      {form}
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

/** Everything about one item, and what this reader may do with it (opened from its tile). */
function ItemDetail({ item, t, access, isDm, run, busy, party, characterId }: {
  item: Item; t: Treasury; access: Access; isDm: boolean; run: Run; busy: boolean; party: Treasury['characters']; characterId: string | null;
}) {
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
    <div className={`ls-detail rarity-${item.rarity}`}>
      <p className="ls-detail-badges">
        <span className="ls-detail-label">{label}</span>
        {item.equipped && <span className="ls-tag ls-tag-ok">Equipped</span>}
        {item.attuned && <span className="ls-tag ls-tag-blue">Attuned</span>}
        {item.identification !== 'identified' && <span className="ls-tag ls-tag-warn">{item.identification === 'partial' ? 'Partly identified' : 'Unidentified'}</span>}
        {item.rarity !== 'mundane' && <span className="ls-rarity-badge">{RARITY_LABEL[item.rarity]}</span>}
        <span className="ls-muted">{CATEGORY_LABEL[item.category]}</span>
        {isDm && secret && <span className="ls-tag ls-tag-dm">Secrets</span>}
      </p>
      {(
        <div className="treasury-item-body">
          {item.description && <p>{item.description}</p>}
          {page && <p><Link to={`/wiki/${page.slug}`}>Read about it in the wiki →</Link></p>}
          {item.known_properties.length > 0 && <ul className="treasury-props">{item.known_properties.map((p, k) => <li key={k} className={p.startsWith('Curse: ') ? 'is-curse' : ''}>{p}</li>)}</ul>}
          {item.attunement === 'required' && <p className="muted">Requires attunement.</p>}
          {item.attunement === 'unknown' && <p className="muted">Whether it needs attunement is not yet known.</p>}
          {isDm && secret && <RevealPanel item={item} secret={secret} run={run} busy={busy} />}

          {access !== 'read' && (
            <div className="treasury-row-actions ls-actions" role="group" aria-label={`Actions for ${item.name}`}>
              {item.quantity > 1 && (
                <label className="treasury-qty">How many <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, ''))} aria-label={`How many of ${item.name}`} /> <span className="muted">of {item.quantity}</span></label>
              )}
              {own && characterId && (
                <>
                  <button type="button" data-icon="⛨" className="button small secondary ls-act-green" disabled={busy} onClick={() => void run(() => treasury.editItem(item.id, { equipped: !item.equipped }, null, item.version), item.equipped ? 'Unequipped.' : 'Equipped.')}>{item.equipped ? 'Unequip' : 'Equip'}</button>
                  {item.attunement === 'required' && <button type="button" data-icon="✧" className="button small secondary" disabled={busy} onClick={() => void run(() => treasury.editItem(item.id, { attuned: !item.attuned }, null, item.version), item.attuned ? 'Attunement ended.' : 'Attuned.')}>{item.attuned ? 'End attunement' : 'Attune'}</button>}
                  {item.category === 'consumable' && <button type="button" data-icon="⚱" className="button small" disabled={busy} onClick={() => void run(() => treasury.removeItem(item.id, n, 'use'), `Used ${n}.`)}>Use {n > 1 ? n : 'one'}</button>}
                  <button type="button" data-icon="▤" className="button small secondary" disabled={busy} onClick={() => void run(async () => treasury.moveItem(item.id, item.holder_id, t.stashId ?? (await treasury.holder(null)), n), 'Put in the party stash.')}>To the stash</button>
                  <button type="button" data-icon="⚇" className={mode === 'offer' ? 'button small' : 'button small secondary'} onClick={() => setMode(mode === 'offer' ? '' : 'offer')}>Offer to…</button>
                </>
              )}
              {canTake && myChars.map((c) => (
                <button key={c.id} type="button" data-icon="⇩" className="button small" disabled={busy} onClick={() => void take(c.id)}>Take for {c.title}</button>
              ))}
              {(own || canTake) && <button type="button" data-icon="🗑" className="button small secondary ls-act-red" disabled={busy} onClick={() => { if (window.confirm(`Throw away ${n} × ${item.name}? This is recorded in the history.`)) void run(() => treasury.removeItem(item.id, n, 'discard'), 'Discarded.'); }}>Discard</button>}
              {(own && editable) && <button type="button" data-icon="✎" className={mode === 'edit' ? 'button small' : 'button small secondary'} onClick={openEdit}>Edit</button>}
              {isDm && <button type="button" data-icon="⚖" className={mode === 'adjust' ? 'button small' : 'button small secondary'} onClick={openAdjust}>Correct</button>}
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
    </div>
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
          <li key={i.id} className={`treasury-item rarity-${i.rarity}`}>
            <div className="treasury-item-head static">
              <span className="treasury-item-name">{i.quantity > 1 ? `${i.quantity} × ` : ''}{i.name}</span>
              <span className="treasury-item-badges">
                {i.identification !== 'identified' && <span className="badge badge-draft">Unidentified</span>}
                {i.rarity !== 'mundane' && <span className="ls-rarity-badge">{RARITY_LABEL[i.rarity]}</span>}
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
    <div className="dm-only treasury-links">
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
    </div>
  );
}
