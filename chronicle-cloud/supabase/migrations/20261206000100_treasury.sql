-- Chronicle cloud: the Treasury — character inventories, the party stash, coin purses, offers between
-- characters, the DM's loot bundles, identification of magic items, and a history of every change.
--
-- Design
-- * A "holder" owns items and coins: a character, the party stash (exactly one), or a loot bundle.
--   Coins are five integer columns (cp, sp, ep, gp, pp) with CHECK >= 0: no fractions, no negatives.
-- * Who controls a character is explicit: the DM links a player's account to a character
--   (character_controllers). A player changes only the inventories of characters they control. The
--   party stash and released loot can be used by any member who controls at least one character.
--   Shared access-code devices control nothing and can only read.
-- * Players read inventories of characters they can read (the articles policy decides), the stash,
--   and released loot bundles. Assistants (OAuth / MCP) get nothing.
-- * Every write is a SECURITY DEFINER function, website only, that locks the rows it changes, checks
--   the caller, and appends to inv_ledger in the same transaction. Each call carries a request id: a
--   repeated request (double click, retry after a dropped connection) does nothing the second time.
-- * Secrets: an item's true name, DM description, unrevealed properties, hidden curse, hidden
--   attunement and hidden library link live in inv_item_secrets, which only the DM can read. The
--   player-visible row holds only what has been revealed. Revealing copies the chosen text into the
--   player-visible row; nothing about unrevealed properties (not even how many) is visible.
-- * History is append-only: triggers refuse UPDATE, DELETE and TRUNCATE for every role, and no
--   website role may write to it except through these functions. A mistake is fixed by a new
--   "correct" entry that reverses it, or a DM adjustment with a reason. Limit: the database owner
--   (the Supabase dashboard's SQL editor, or a superuser) can still disable or drop the triggers or
--   the table; that is not preventable inside the database and is recorded in Postgres's own logs.
-- * Nothing here feeds search, the graph, mentions or the export.
--
-- Rollback (local only):
--   drop table if exists public.inv_offers, public.inv_ledger, public.inv_item_secrets, public.inv_items,
--     public.inv_holders, public.inv_bundles, public.character_controllers cascade;
--   drop function if exists ... (every function created below; they are all named inv_* or private.inv_*).

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------
create table if not exists public.character_controllers (
  character_id uuid not null references public.articles (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (character_id, user_id)
);
create index if not exists character_controllers_user on public.character_controllers (user_id);

create table if not exists public.inv_bundles (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  note text not null default '' check (char_length(note) <= 2000),
  session_article_id uuid references public.articles (id) on delete set null,
  released_at timestamptz,
  closed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists inv_bundles_session on public.inv_bundles (session_article_id);

create table if not exists public.inv_holders (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('character', 'stash', 'bundle')),
  character_id uuid unique references public.articles (id) on delete cascade,
  bundle_id uuid unique references public.inv_bundles (id) on delete cascade,
  cp bigint not null default 0 check (cp between 0 and 1000000000000),
  sp bigint not null default 0 check (sp between 0 and 1000000000000),
  ep bigint not null default 0 check (ep between 0 and 1000000000000),
  gp bigint not null default 0 check (gp between 0 and 1000000000000),
  pp bigint not null default 0 check (pp between 0 and 1000000000000),
  updated_at timestamptz not null default now(),
  check ((kind = 'character') = (character_id is not null)),
  check ((kind = 'bundle') = (bundle_id is not null))
);
create unique index if not exists inv_holders_one_stash on public.inv_holders (kind) where kind = 'stash';

create table if not exists public.inv_items (
  id uuid primary key default gen_random_uuid(),
  holder_id uuid not null references public.inv_holders (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  category text not null default 'gear'
    check (category in ('weapon', 'armor', 'gear', 'magic', 'consumable', 'quest', 'treasure', 'other')),
  rarity text not null default 'mundane'
    check (rarity in ('mundane', 'common', 'uncommon', 'rare', 'very_rare', 'legendary', 'artifact', 'unknown')),
  quantity integer not null default 1 check (quantity between 1 and 1000000),
  description text not null default '' check (char_length(description) <= 4000),
  known_properties text[] not null default '{}' check (cardinality(known_properties) <= 30),
  -- A player-visible encyclopedia page for this item (never a hidden one: see inv_item_secrets).
  article_id uuid references public.articles (id) on delete set null,
  srd_key text check (srd_key ~ '^[a-z0-9-]{1,60}$'),
  identification text not null default 'identified' check (identification in ('identified', 'partial', 'unidentified')),
  attunement text not null default 'none' check (attunement in ('none', 'required', 'unknown')),
  attuned boolean not null default false,
  equipped boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not attuned or attunement = 'required')
);
create index if not exists inv_items_holder on public.inv_items (holder_id);
create index if not exists inv_items_article on public.inv_items (article_id);

create table if not exists public.inv_item_secrets (
  item_id uuid primary key references public.inv_items (id) on delete cascade,
  true_name text not null default '' check (char_length(true_name) <= 120),
  name_revealed boolean not null default false,
  dm_description text not null default '' check (char_length(dm_description) <= 4000),
  -- [{ "text": "...", "curse": false, "revealed": false }]
  properties jsonb not null default '[]' check (jsonb_typeof(properties) = 'array' and jsonb_array_length(properties) <= 30),
  true_attunement text check (true_attunement in ('none', 'required')),
  true_rarity text check (true_rarity in ('mundane', 'common', 'uncommon', 'rare', 'very_rare', 'legendary', 'artifact')),
  hidden_article_id uuid references public.articles (id) on delete set null
);
create index if not exists inv_item_secrets_article on public.inv_item_secrets (hidden_article_id);

create table if not exists public.inv_ledger (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- No foreign key: deleting an account must not rewrite history (an ON DELETE action would update it).
  actor uuid,
  actor_name text not null default '',
  action text not null check (action in ('add', 'grant', 'deposit', 'take', 'claim', 'assign', 'give', 'transfer', 'use',
    'discard', 'spend', 'convert', 'split', 'reveal', 'edit', 'adjust', 'correct', 'return', 'offer')),
  item_id uuid,
  item_name text not null default '',
  quantity integer,
  from_holder uuid,
  from_label text not null default '',
  to_holder uuid,
  to_label text not null default '',
  coins jsonb check (coins is null or jsonb_typeof(coins) = 'object'),
  note text not null default '' check (char_length(note) <= 500),
  corrects bigint references public.inv_ledger (id),
  dm_only boolean not null default false,
  request_id uuid unique
);
create index if not exists inv_ledger_at on public.inv_ledger (at desc);
create index if not exists inv_ledger_from on public.inv_ledger (from_holder);
create index if not exists inv_ledger_to on public.inv_ledger (to_holder);
create index if not exists inv_ledger_item on public.inv_ledger (item_id);
create index if not exists inv_ledger_corrects on public.inv_ledger (corrects);
create index if not exists inv_ledger_actor on public.inv_ledger (actor);

create table if not exists public.inv_offers (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inv_items (id) on delete cascade,
  quantity integer not null check (quantity between 1 and 1000000),
  from_holder uuid not null references public.inv_holders (id) on delete cascade,
  to_holder uuid not null references public.inv_holders (id) on delete cascade,
  note text not null default '' check (char_length(note) <= 300),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  check (from_holder <> to_holder)
);
create unique index if not exists inv_offers_one_pending on public.inv_offers (item_id, to_holder) where status = 'pending';
create index if not exists inv_offers_from on public.inv_offers (from_holder);
create index if not exists inv_offers_to on public.inv_offers (to_holder);
create index if not exists inv_offers_created_by on public.inv_offers (created_by);
create index if not exists inv_offers_decided_by on public.inv_offers (decided_by);
create index if not exists inv_bundles_created_by on public.inv_bundles (created_by);

-- History cannot be rewritten, not even by the DM.
create or replace function private.inv_ledger_append_only()
returns trigger language plpgsql set search_path = ''
as $$
begin
  raise exception 'Treasury history is append-only; add a correction instead' using errcode = '42501';
end;
$$;
drop trigger if exists inv_ledger_append_only on public.inv_ledger;
create trigger inv_ledger_append_only before update or delete on public.inv_ledger
  for each row execute function private.inv_ledger_append_only();
-- TRUNCATE skips row triggers, so it gets its own.
drop trigger if exists inv_ledger_no_truncate on public.inv_ledger;
create trigger inv_ledger_no_truncate before truncate on public.inv_ledger
  for each statement execute function private.inv_ledger_append_only();

-------------------------------------------------------------------------------
-- Privileges and row-level security (reads only; every write is a function below)
-------------------------------------------------------------------------------
alter table public.character_controllers enable row level security;
alter table public.inv_bundles enable row level security;
alter table public.inv_holders enable row level security;
alter table public.inv_items enable row level security;
alter table public.inv_item_secrets enable row level security;
alter table public.inv_ledger enable row level security;
alter table public.inv_offers enable row level security;

revoke all on public.character_controllers, public.inv_bundles, public.inv_holders, public.inv_items,
  public.inv_item_secrets, public.inv_ledger, public.inv_offers from anon, authenticated;
grant select on public.character_controllers, public.inv_bundles, public.inv_holders, public.inv_items,
  public.inv_item_secrets, public.inv_ledger, public.inv_offers to authenticated;
grant all on public.character_controllers, public.inv_bundles, public.inv_holders, public.inv_items,
  public.inv_item_secrets, public.inv_ledger, public.inv_offers to service_role;
revoke update, delete, truncate on public.inv_ledger from service_role;

-- A website reader who is a member (assistants never read the Treasury).
create or replace function private.inv_reader()
returns boolean language sql stable security definer set search_path = ''
as $$ select private.is_member() and not private.is_oauth_request(); $$;

-- Is this holder secret from players right now: a character whose page players cannot read, or a
-- loot bundle not yet released? History rows that touch one are hidden from players, even rows
-- written while it was visible (a character hidden later).
create or replace function private.inv_holder_hidden(p_holder uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce((select case h.kind
      when 'character' then not exists (select 1 from public.articles a where a.id = h.character_id
                                        and private.player_visible(a.visibility, a.status))
      when 'bundle' then coalesce((select b.released_at is null from public.inv_bundles b where b.id = h.bundle_id), true)
      else false end
    from public.inv_holders h where h.id = p_holder), false);
$$;
revoke all on function private.inv_holder_hidden(uuid) from public, anon;
grant execute on function private.inv_holder_hidden(uuid) to authenticated;

drop policy if exists controllers_read on public.character_controllers;
create policy controllers_read on public.character_controllers for select to authenticated
  using ((select private.inv_reader()) and ((select private.is_dm()) or user_id = (select auth.uid())));

drop policy if exists bundles_read on public.inv_bundles;
create policy bundles_read on public.inv_bundles for select to authenticated
  using ((select private.inv_reader()) and ((select private.is_dm()) or released_at is not null));

-- A character's purse is readable exactly when the character's page is (articles policy inside).
drop policy if exists holders_read on public.inv_holders;
create policy holders_read on public.inv_holders for select to authenticated
  using ((select private.inv_reader()) and (
    (select private.is_dm())
    or kind = 'stash'
    or (kind = 'character' and exists (select 1 from public.articles a where a.id = inv_holders.character_id))
    or (kind = 'bundle' and exists (select 1 from public.inv_bundles b where b.id = inv_holders.bundle_id))));

drop policy if exists items_read on public.inv_items;
create policy items_read on public.inv_items for select to authenticated
  using ((select private.inv_reader()) and exists (select 1 from public.inv_holders h where h.id = inv_items.holder_id));

drop policy if exists item_secrets_dm on public.inv_item_secrets;
create policy item_secrets_dm on public.inv_item_secrets for select to authenticated
  using ((select private.inv_reader()) and (select private.is_dm()));

drop policy if exists ledger_read on public.inv_ledger;
create policy ledger_read on public.inv_ledger for select to authenticated
  using ((select private.inv_reader()) and ((select private.is_dm())
         or (not dm_only and not private.inv_holder_hidden(from_holder) and not private.inv_holder_hidden(to_holder))));

drop policy if exists offers_read on public.inv_offers;
create policy offers_read on public.inv_offers for select to authenticated
  using ((select private.inv_reader()) and exists (select 1 from public.inv_holders h where h.id = inv_offers.from_holder)
         and exists (select 1 from public.inv_holders h where h.id = inv_offers.to_holder));

-------------------------------------------------------------------------------
-- Helpers
-------------------------------------------------------------------------------
-- Every Treasury write: an active member, on the website.
create or replace function private.inv_require_writer()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_member() then
    perform private.fail('FORBIDDEN', 'Sign in to Chronicle to manage the Treasury.');
  end if;
  if private.is_oauth_request() then
    perform private.fail('FORBIDDEN', 'The Treasury can only be changed on the Chronicle website.');
  end if;
end;
$$;

-- Does the caller control this character?
create or replace function private.inv_controls_character(p_character uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.character_controllers c where c.character_id = p_character and c.user_id = (select auth.uid()));
$$;

-- A party member: controls at least one character (so may use the stash and released loot).
create or replace function private.inv_party_member()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.character_controllers c where c.user_id = (select auth.uid()));
$$;

-- Serialises a request id and says whether it was already done (then the caller returns early).
create or replace function private.inv_seen(p_request uuid)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  if p_request is null then
    perform private.fail('VALIDATION_FAILED', 'Missing request id.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inv:' || p_request::text, 0));
  return exists (select 1 from public.inv_ledger l where l.request_id = p_request);
end;
$$;

create or replace function private.inv_label(p_holder uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select case h.kind
    when 'stash' then 'Party stash'
    when 'character' then (select a.title from public.articles a where a.id = h.character_id)
    else (select 'Loot: ' || b.title from public.inv_bundles b where b.id = h.bundle_id) end
  from public.inv_holders h where h.id = p_holder;
$$;

-- An unreleased loot bundle or a hidden character is the DM's secret: history touching it is DM-only.
create or replace function private.inv_secret_holder(p_holder uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select private.inv_holder_hidden(p_holder); $$;

create or replace function private.inv_actor_name()
returns text language sql stable security definer set search_path = ''
as $$ select coalesce((select m.display_name from public.campaign_members m where m.user_id = (select auth.uid())), ''); $$;

create or replace function private.inv_log(p_action text, p_item uuid, p_item_name text, p_qty integer, p_from uuid, p_to uuid,
                                           p_coins jsonb, p_note text, p_request uuid, p_corrects bigint default null)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.inv_ledger (actor, actor_name, action, item_id, item_name, quantity, from_holder, from_label, to_holder, to_label,
                                 coins, note, corrects, dm_only, request_id)
  values ((select auth.uid()), private.inv_actor_name(), p_action, p_item, coalesce(p_item_name, ''), p_qty,
          p_from, coalesce(private.inv_label(p_from), ''), p_to, coalesce(private.inv_label(p_to), ''),
          p_coins, left(coalesce(p_note, ''), 500), p_corrects,
          private.inv_secret_holder(p_from) or private.inv_secret_holder(p_to), p_request)
  returning id into v_id;
  return v_id;
end;
$$;

-- The holder for a character (created on first use), or the party stash when p_character is null.
create or replace function private.inv_holder_of(p_character uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_character is null then
    select id into v_id from public.inv_holders where kind = 'stash';
    if v_id is null then
      insert into public.inv_holders (kind) values ('stash') on conflict do nothing;
      select id into v_id from public.inv_holders where kind = 'stash';
    end if;
    return v_id;
  end if;
  if not exists (select 1 from public.articles a where a.id = p_character and a.type = 'character') then
    perform private.fail('NOT_FOUND', 'No such character.');
  end if;
  select id into v_id from public.inv_holders where character_id = p_character;
  if v_id is null then
    insert into public.inv_holders (kind, character_id) values ('character', p_character) on conflict (character_id) do nothing;
    select id into v_id from public.inv_holders where character_id = p_character;
  end if;
  return v_id;
end;
$$;

-- What the caller may do with a holder: 'own' (change freely), 'shared' (stash or released, open
-- loot: may take from it), or 'none'. Never null, so `not in (...)` tests are safe. The DM may do everything.
create or replace function private.inv_access(p_holder uuid)
returns text language plpgsql stable security definer set search_path = ''
as $$
declare
  v public.inv_holders;
  v_b public.inv_bundles;
begin
  if private.is_dm() then return 'dm'; end if;
  select * into v from public.inv_holders where id = p_holder;
  if not found then return 'none'; end if;
  if v.kind = 'character' then
    return case when private.inv_controls_character(v.character_id) then 'own' else 'none' end;
  end if;
  if not private.inv_party_member() then return 'none'; end if;
  if v.kind = 'stash' then return 'shared'; end if;
  select * into v_b from public.inv_bundles where id = v.bundle_id;
  return case when v_b.released_at is not null and v_b.closed_at is null then 'shared' else 'none' end;
end;
$$;

-- A coin amount as {cp, sp, ep, gp, pp}: whole, non-negative, at least one coin.
create or replace function private.inv_coins(p jsonb)
returns bigint[] language plpgsql stable set search_path = ''
as $$
declare
  k text;
  v bigint[] := array[0, 0, 0, 0, 0];
  i integer;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    perform private.fail('VALIDATION_FAILED', 'Give an amount of coins.');
  end if;
  for k in select jsonb_object_keys(p) loop
    i := array_position(array['cp', 'sp', 'ep', 'gp', 'pp'], k);
    if i is null or jsonb_typeof(p -> k) <> 'number' or (p ->> k) !~ '^[0-9]{1,12}$' then
      perform private.fail('VALIDATION_FAILED', 'Coins must be whole numbers of cp, sp, ep, gp or pp.');
    end if;
    v[i] := (p ->> k)::bigint;
  end loop;
  if v[1] + v[2] + v[3] + v[4] + v[5] = 0 then
    perform private.fail('VALIDATION_FAILED', 'Give an amount of coins.');
  end if;
  return v;
end;
$$;

create or replace function private.inv_coins_json(v bigint[])
returns jsonb language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_object_agg(k, n), '{}'::jsonb)
  from unnest(array['cp', 'sp', 'ep', 'gp', 'pp'], v) as t(k, n) where n <> 0;
$$;

-- Adds (or with p_sign -1 removes) coins; refuses to go below zero.
create or replace function private.inv_purse_change(p_holder uuid, v bigint[], p_sign integer)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  h public.inv_holders;
begin
  select * into h from public.inv_holders where id = p_holder for update;
  if not found then perform private.fail('NOT_FOUND', 'No such purse.'); end if;
  if p_sign < 0 and (h.cp < v[1] or h.sp < v[2] or h.ep < v[3] or h.gp < v[4] or h.pp < v[5]) then
    perform private.fail('CONFLICT', 'Not enough coins in ' || coalesce(private.inv_label(p_holder), 'that purse') || '.');
  end if;
  update public.inv_holders set cp = cp + p_sign * v[1], sp = sp + p_sign * v[2], ep = ep + p_sign * v[3],
    gp = gp + p_sign * v[4], pp = pp + p_sign * v[5], updated_at = now()
  where id = p_holder;
end;
$$;

-- An item can join an existing stack only when nothing about it is secret or personal.
create or replace function private.inv_stackable(i public.inv_items)
returns boolean language sql stable security definer set search_path = ''
as $$
  select not exists (select 1 from public.inv_item_secrets s where s.item_id = i.id)
     and i.identification = 'identified' and not i.equipped and not i.attuned;
$$;

-- Puts p_qty of item p_item (locked by the caller) into p_to: the whole row moves, or a part splits
-- off; it joins an identical stack there when it can. Returns the id of the item at the destination.
create or replace function private.inv_place(p_item public.inv_items, p_qty integer, p_to uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_stack uuid;
  v_new uuid;
begin
  if private.inv_stackable(p_item) then
    select x.id into v_stack from public.inv_items x
    where x.holder_id = p_to and x.id <> p_item.id and x.name = p_item.name and x.category = p_item.category
      and x.rarity = p_item.rarity and x.description = p_item.description
      and x.article_id is not distinct from p_item.article_id and x.srd_key is not distinct from p_item.srd_key
      and private.inv_stackable(x)
    order by x.created_at limit 1 for update;
  end if;
  if v_stack is not null then
    update public.inv_items set quantity = quantity + p_qty, version = version + 1, updated_at = now() where id = v_stack;
    if p_qty = p_item.quantity then
      delete from public.inv_items where id = p_item.id;
    else
      update public.inv_items set quantity = quantity - p_qty, version = version + 1, updated_at = now() where id = p_item.id;
    end if;
    return v_stack;
  end if;
  if p_qty = p_item.quantity then
    update public.inv_items set holder_id = p_to, equipped = false, attuned = false, version = version + 1, updated_at = now()
    where id = p_item.id;
    return p_item.id;
  end if;
  update public.inv_items set quantity = quantity - p_qty, version = version + 1, updated_at = now() where id = p_item.id;
  insert into public.inv_items (holder_id, name, category, rarity, quantity, description, known_properties, article_id, srd_key,
                                identification, attunement)
  values (p_to, p_item.name, p_item.category, p_item.rarity, p_qty, p_item.description, p_item.known_properties, p_item.article_id,
          p_item.srd_key, p_item.identification, p_item.attunement)
  returning id into v_new;
  insert into public.inv_item_secrets (item_id, true_name, name_revealed, dm_description, properties, true_attunement, true_rarity, hidden_article_id)
  select v_new, s.true_name, s.name_revealed, s.dm_description, s.properties, s.true_attunement, s.true_rarity, s.hidden_article_id
  from public.inv_item_secrets s where s.item_id = p_item.id;
  return v_new;
end;
$$;

-- An item's player-visible library link: only to a published, player-visible item page.
create or replace function private.inv_public_article(p_article uuid)
returns uuid language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_article is null then return null; end if;
  if not exists (select 1 from public.articles a where a.id = p_article and a.type = 'item'
                 and private.player_visible(a.visibility, a.status)) then
    perform private.fail('VALIDATION_FAILED', 'Link only to an item page players can read. Put a hidden page in the secret details instead.');
  end if;
  return p_article;
end;
$$;

-- Recomputes how much of an item is known, from its secrets.
create or replace function private.inv_refresh_identification(p_item uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  s public.inv_item_secrets;
  v_total integer;
  v_shown integer;
  v_state text;
begin
  select * into s from public.inv_item_secrets where item_id = p_item;
  if not found then
    update public.inv_items set identification = 'identified' where id = p_item and identification <> 'identified';
    return;
  end if;
  select count(*), count(*) filter (where coalesce((e ->> 'revealed')::boolean, false))
    into v_total, v_shown from jsonb_array_elements(s.properties) e;
  v_state := case
    when (s.name_revealed or s.true_name = '') and v_shown = v_total and s.true_attunement is null and s.true_rarity is null then 'identified'
    when s.name_revealed or v_shown > 0 then 'partial'
    else 'unidentified' end;
  update public.inv_items set identification = v_state where id = p_item;
end;
$$;

-------------------------------------------------------------------------------
-- Public functions
-------------------------------------------------------------------------------
-- The holder id of a character (null: the party stash), created on first use. Any member who can
-- read the character may ask; it reveals nothing they cannot read.
create or replace function public.inv_holder(p_character uuid default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
begin
  perform private.inv_require_writer();
  if p_character is not null and not private.is_dm() and not exists (
    select 1 from public.articles a where a.id = p_character and private.player_visible(a.visibility, a.status)) then
    perform private.fail('NOT_FOUND', 'No such character.');
  end if;
  return private.inv_holder_of(p_character);
end;
$$;

-- DM: link or unlink a player's account and a character.
create or replace function public.inv_set_controller(p_character uuid, p_user uuid, p_on boolean)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  if not exists (select 1 from public.articles a where a.id = p_character and a.type = 'character') then
    perform private.fail('NOT_FOUND', 'No such character.');
  end if;
  if p_on then
    if not exists (select 1 from public.campaign_members m where m.user_id = p_user and m.revoked_at is null and m.role = 'player') then
      perform private.fail('VALIDATION_FAILED', 'Choose an active player.');
    end if;
    insert into public.character_controllers (character_id, user_id) values (p_character, p_user) on conflict do nothing;
  else
    delete from public.character_controllers where character_id = p_character and user_id = p_user;
  end if;
end;
$$;

-- DM: the players who can be linked to characters (name and id only).
create or replace function public.inv_players()
returns table (user_id uuid, display_name text) language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  return query select m.user_id, m.display_name from public.campaign_members m
    where m.role = 'player' and m.revoked_at is null order by m.display_name;
end;
$$;

-- Adds a new item. Players: to a character they control or the stash, no secrets. The DM: anywhere,
-- optionally with secret details (unidentified or partly identified magic).
create or replace function public.inv_item_add(p_holder uuid, p_item jsonb, p_secret jsonb, p_request uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_access text;
  v_id uuid;
  v_qty integer;
  v_row public.inv_items;
  v_stack uuid;
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  v_access := private.inv_access(p_holder);
  if v_access = 'none' or (v_access = 'shared' and not exists (select 1 from public.inv_holders h where h.id = p_holder and h.kind = 'stash')) then
    perform private.fail('FORBIDDEN', 'You cannot add items there.');
  end if;
  if p_secret is not null and v_access <> 'dm' then
    perform private.fail('FORBIDDEN', 'Only the DM can add secret details.');
  end if;
  if btrim(coalesce(p_item ->> 'name', '')) = '' then perform private.fail('VALIDATION_FAILED', 'Give the item a name.'); end if;
  v_qty := coalesce(nullif(p_item ->> 'quantity', '')::integer, 1);
  if v_qty < 1 or v_qty > 1000000 then perform private.fail('VALIDATION_FAILED', 'Quantity must be between 1 and 1,000,000.'); end if;
  insert into public.inv_items (holder_id, name, category, rarity, quantity, description, known_properties, article_id, srd_key, attunement)
  values (p_holder, btrim(coalesce(p_item ->> 'name', '')),
          coalesce(nullif(p_item ->> 'category', ''), 'gear'), coalesce(nullif(p_item ->> 'rarity', ''), 'mundane'), v_qty,
          coalesce(p_item ->> 'description', ''),
          coalesce(array(select jsonb_array_elements_text(coalesce(p_item -> 'known_properties', '[]'))), '{}'),
          private.inv_public_article(nullif(p_item ->> 'article_id', '')::uuid),
          nullif(p_item ->> 'srd_key', ''), coalesce(nullif(p_item ->> 'attunement', ''), 'none'))
  returning * into v_row;
  v_id := v_row.id;
  if p_secret is not null then
    insert into public.inv_item_secrets (item_id, true_name, dm_description, properties, true_attunement, true_rarity, hidden_article_id)
    values (v_id, btrim(coalesce(p_secret ->> 'true_name', '')), coalesce(p_secret ->> 'dm_description', ''),
            coalesce((select jsonb_agg(jsonb_build_object('text', left(coalesce(e ->> 'text', ''), 1000),
                                                          'curse', coalesce((e ->> 'curse')::boolean, false), 'revealed', false))
                      from jsonb_array_elements(coalesce(p_secret -> 'properties', '[]')) e
                      where btrim(coalesce(e ->> 'text', '')) <> ''), '[]'::jsonb),
            nullif(p_secret ->> 'true_attunement', ''), nullif(p_secret ->> 'true_rarity', ''),
            nullif(p_secret ->> 'hidden_article_id', '')::uuid);
    perform private.inv_refresh_identification(v_id);
  else
    -- Adding more of something already in this inventory joins its stack.
    select x.id into v_stack from public.inv_items x
    where x.holder_id = p_holder and x.id <> v_id and x.name = v_row.name and x.category = v_row.category and x.rarity = v_row.rarity
      and x.description = v_row.description and x.article_id is not distinct from v_row.article_id
      and x.srd_key is not distinct from v_row.srd_key and private.inv_stackable(x)
    order by x.created_at limit 1 for update;
    if v_stack is not null then
      delete from public.inv_items where id = v_id;
      update public.inv_items set quantity = quantity + v_qty, version = version + 1, updated_at = now() where id = v_stack;
      v_id := v_stack;
    end if;
  end if;
  perform private.inv_log(case when v_access = 'dm' then 'grant' else 'add' end, v_id, v_row.name, v_qty, null, p_holder, null,
                          p_item ->> 'note', p_request);
  return jsonb_build_object('item_id', v_id);
end;
$$;

-- Edits an item. Players (own characters): equipped and attuned on any item; name, category,
-- description and rarity only on items with nothing secret. The DM: everything, including secrets.
create or replace function public.inv_item_edit(p_item uuid, p_patch jsonb, p_secret jsonb, p_version integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v public.inv_items;
  v_access text;
  v_has_secret boolean;
  v_char uuid;
  v_n integer;
begin
  perform private.inv_require_writer();
  p_patch := coalesce(p_patch, '{}'::jsonb);
  if p_patch ? 'name' and btrim(coalesce(p_patch ->> 'name', '')) = '' then perform private.fail('VALIDATION_FAILED', 'Give the item a name.'); end if;
  select * into v from public.inv_items where id = p_item for update;
  if not found then perform private.fail('NOT_FOUND', 'That item is no longer there.'); end if;
  if p_version is not null and p_version <> v.version then
    perform private.fail('CONFLICT', 'This item changed on another device. Reload and try again.');
  end if;
  v_access := private.inv_access(v.holder_id);
  if v_access not in ('own', 'dm') then perform private.fail('FORBIDDEN', 'You cannot change this item.'); end if;
  v_has_secret := exists (select 1 from public.inv_item_secrets s where s.item_id = p_item);
  if v_access = 'own' and (p_secret is not null
      or ((p_patch ?| array['name', 'category', 'rarity', 'description', 'article_id', 'attunement', 'known_properties']) and (v_has_secret or v.identification <> 'identified'))
      or (p_patch ?| array['quantity', 'known_properties'])) then
    perform private.fail('FORBIDDEN', 'Only the DM can change what is known about this item.');
  end if;
  if coalesce((p_patch ->> 'attuned')::boolean, v.attuned) and not v.attuned then
    if v.attunement <> 'required' then perform private.fail('VALIDATION_FAILED', 'This item does not require attunement.'); end if;
    select h.character_id into v_char from public.inv_holders h where h.id = v.holder_id;
    if v_char is null then perform private.fail('VALIDATION_FAILED', 'Only a character can attune to an item.'); end if;
    select count(*) into v_n from public.inv_items x where x.holder_id = v.holder_id and x.attuned;
    if v_n >= 3 then perform private.fail('CONFLICT', 'A character can be attuned to at most three magic items.'); end if;
  end if;
  update public.inv_items set
    name = coalesce(btrim(p_patch ->> 'name'), name),
    category = coalesce(nullif(p_patch ->> 'category', ''), category),
    rarity = coalesce(nullif(p_patch ->> 'rarity', ''), rarity),
    description = coalesce(p_patch ->> 'description', description),
    known_properties = case when p_patch ? 'known_properties'
      then coalesce(array(select jsonb_array_elements_text(p_patch -> 'known_properties')), '{}') else known_properties end,
    article_id = case when p_patch ? 'article_id' then private.inv_public_article(nullif(p_patch ->> 'article_id', '')::uuid) else article_id end,
    attunement = coalesce(nullif(p_patch ->> 'attunement', ''), attunement),
    attuned = coalesce((p_patch ->> 'attuned')::boolean, attuned)
              and coalesce(nullif(p_patch ->> 'attunement', ''), attunement) = 'required',
    equipped = coalesce((p_patch ->> 'equipped')::boolean, equipped),
    version = version + 1, updated_at = now()
  where id = p_item;
  if p_secret is not null then
    if jsonb_typeof(p_secret) = 'null' or p_secret = '{}'::jsonb then
      delete from public.inv_item_secrets where item_id = p_item;
    else
      insert into public.inv_item_secrets (item_id, true_name, name_revealed, dm_description, properties, true_attunement, true_rarity, hidden_article_id)
      values (p_item, btrim(coalesce(p_secret ->> 'true_name', '')), coalesce((p_secret ->> 'name_revealed')::boolean, false),
              coalesce(p_secret ->> 'dm_description', ''),
              coalesce((select jsonb_agg(jsonb_build_object('text', left(coalesce(e ->> 'text', ''), 1000),
                                                            'curse', coalesce((e ->> 'curse')::boolean, false),
                                                            'revealed', coalesce((e ->> 'revealed')::boolean, false)))
                        from jsonb_array_elements(coalesce(p_secret -> 'properties', '[]')) e
                        where btrim(coalesce(e ->> 'text', '')) <> ''), '[]'::jsonb),
              nullif(p_secret ->> 'true_attunement', ''), nullif(p_secret ->> 'true_rarity', ''),
              nullif(p_secret ->> 'hidden_article_id', '')::uuid)
      on conflict (item_id) do update set true_name = excluded.true_name, name_revealed = excluded.name_revealed,
        dm_description = excluded.dm_description, properties = excluded.properties, true_attunement = excluded.true_attunement,
        true_rarity = excluded.true_rarity, hidden_article_id = excluded.hidden_article_id;
    end if;
    perform private.inv_refresh_identification(p_item);
  end if;
  if v_access = 'dm' and (p_secret is not null or p_patch ?| array['name', 'category', 'rarity', 'description', 'article_id', 'attunement', 'known_properties']) then
    perform private.inv_log('edit', p_item, v.name, null, v.holder_id, null, null, 'Details edited by the DM', gen_random_uuid());
  end if;
  return jsonb_build_object('version', v.version + 1);
end;
$$;

-- Moves (part of) an item. Allowed: own character -> stash (deposit); stash or released loot ->
-- own character or stash (take / claim); the DM anything (assign, return). Character to character
-- goes through an offer. p_from is where the caller saw the item: if it has moved meanwhile (someone
-- else claimed it first), nothing happens.
create or replace function public.inv_item_move(p_item uuid, p_from uuid, p_to uuid, p_quantity integer, p_request uuid, p_note text default '')
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v public.inv_items;
  v_from text;
  v_to text;
  v_to_kind text;
  v_from_kind text;
  v_action text;
  v_dest uuid;
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  select * into v from public.inv_items where id = p_item for update;
  if not found or v.holder_id is distinct from p_from then
    perform private.fail('CONFLICT', 'Someone else has already taken or moved this item.');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > v.quantity then
    perform private.fail('CONFLICT', 'Only ' || v.quantity || ' left.');
  end if;
  if p_to = p_from then perform private.fail('VALIDATION_FAILED', 'Choose another place.'); end if;
  select kind into v_to_kind from public.inv_holders where id = p_to;
  select kind into v_from_kind from public.inv_holders where id = p_from;
  if v_to_kind is null then perform private.fail('NOT_FOUND', 'No such inventory.'); end if;
  v_from := private.inv_access(p_from);
  v_to := private.inv_access(p_to);
  if v_from = 'dm' then
    v_action := case when v_to_kind = 'character' then 'assign' else 'return' end;
  elsif v_from = 'own' and v_to_kind = 'stash' and v_to = 'shared' then
    v_action := 'deposit';
  elsif v_from = 'shared' and v_from_kind = 'stash' and v_to = 'own' then
    v_action := 'take';
  elsif v_from = 'shared' and v_from_kind = 'bundle' and (v_to = 'own' or (v_to_kind = 'stash' and v_to = 'shared')) then
    v_action := 'claim';
  elsif v_from = 'own' and v_to_kind = 'character' then
    perform private.fail('FORBIDDEN', 'Offer it instead: the other character''s player accepts or declines.');
  else
    perform private.fail('FORBIDDEN', 'You cannot move this item there.');
  end if;
  v_dest := private.inv_place(v, p_quantity, p_to);
  perform private.inv_log(v_action, v_dest, v.name, p_quantity, p_from, p_to, null, p_note, p_request);
  return jsonb_build_object('item_id', v_dest, 'action', v_action);
end;
$$;

-- Uses up or throws away some of an item (own character, the stash for party members, or the DM).
create or replace function public.inv_item_remove(p_item uuid, p_quantity integer, p_kind text, p_request uuid, p_note text default '')
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v public.inv_items;
  v_access text;
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  if p_kind not in ('use', 'discard') then perform private.fail('VALIDATION_FAILED', 'Use or discard.'); end if;
  select * into v from public.inv_items where id = p_item for update;
  if not found then perform private.fail('CONFLICT', 'That item is no longer there.'); end if;
  v_access := private.inv_access(v.holder_id);
  if v_access = 'none' or (v_access = 'shared' and not exists (select 1 from public.inv_holders h where h.id = v.holder_id and h.kind = 'stash')) then
    perform private.fail('FORBIDDEN', 'You cannot change this item.');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > v.quantity then
    perform private.fail('CONFLICT', 'Only ' || v.quantity || ' left.');
  end if;
  if p_quantity = v.quantity then
    delete from public.inv_items where id = p_item;
  else
    update public.inv_items set quantity = quantity - p_quantity, version = version + 1, updated_at = now() where id = p_item;
  end if;
  perform private.inv_log(p_kind, p_item, v.name, p_quantity, v.holder_id, null, null, p_note, p_request);
  return jsonb_build_object('left', v.quantity - p_quantity);
end;
$$;

-- Moves coins. p_from null: the DM creates coins (a reward). p_to null: coins are spent.
-- Players: from their own character to anywhere (stash, another character); from the stash or
-- released loot to their own character (or loot to the stash).
create or replace function public.inv_coins_move(p_from uuid, p_to uuid, p_coins jsonb, p_request uuid, p_note text default '')
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v bigint[];
  v_from text;
  v_to text;
  v_from_kind text;
  v_to_kind text;
  v_action text;
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  v := private.inv_coins(p_coins);
  if p_from is not distinct from p_to then perform private.fail('VALIDATION_FAILED', 'Choose two different purses.'); end if;
  select kind into v_from_kind from public.inv_holders where id = p_from;
  select kind into v_to_kind from public.inv_holders where id = p_to;
  if (p_from is not null and v_from_kind is null) or (p_to is not null and v_to_kind is null) then
    perform private.fail('NOT_FOUND', 'No such purse.');
  end if;
  v_from := case when p_from is null then (case when private.is_dm() then 'dm' else 'none' end) else private.inv_access(p_from) end;
  v_to := case when p_to is null then 'spend' else private.inv_access(p_to) end;
  if v_from = 'dm' then
    v_action := case when p_from is null then 'grant' when p_to is null then 'adjust' when v_to_kind = 'character' then 'assign' else 'return' end;
  elsif v_from = 'own' then
    v_action := case when p_to is null then 'spend' when v_to_kind = 'stash' then 'deposit' when v_to_kind = 'character' then 'give' end;
    if v_action is null or (v_to_kind = 'stash' and v_to <> 'shared')
       or (v_to_kind = 'character' and not exists (
         select 1 from public.inv_holders h join public.articles a on a.id = h.character_id
         where h.id = p_to and a.is_party_member and private.player_visible(a.visibility, a.status))) then
      perform private.fail('FORBIDDEN', 'You cannot send coins there.');
    end if;
  elsif v_from = 'shared' and v_from_kind = 'stash' and v_to = 'own' then
    v_action := 'take';
  elsif v_from = 'shared' and v_from_kind = 'bundle' and (v_to = 'own' or (v_to_kind = 'stash' and v_to = 'shared')) then
    v_action := 'claim';
  else
    perform private.fail('FORBIDDEN', 'You cannot move these coins.');
  end if;
  -- Lock both purses in a fixed order so two opposite transfers cannot deadlock.
  perform 1 from public.inv_holders where id in (p_from, p_to) order by id for update;
  if p_from is not null then perform private.inv_purse_change(p_from, v, -1); end if;
  if p_to is not null then perform private.inv_purse_change(p_to, v, 1); end if;
  perform private.inv_log(v_action, null, '', null, p_from, p_to, private.inv_coins_json(v), p_note, p_request);
  return jsonb_build_object('action', v_action);
end;
$$;

-- Changes coins of one denomination into another, exactly (1 pp = 10 gp = 20 ep = 100 sp = 1000 cp).
-- A conversion that would leave a fraction is refused rather than rounded.
create or replace function public.inv_coins_convert(p_holder uuid, p_from text, p_to text, p_amount bigint, p_request uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_access text;
  v_rates constant bigint[] := array[1, 10, 50, 100, 1000];
  v_i integer := array_position(array['cp', 'sp', 'ep', 'gp', 'pp'], p_from);
  v_j integer := array_position(array['cp', 'sp', 'ep', 'gp', 'pp'], p_to);
  v_value bigint;
  v_out bigint[] := array[0, 0, 0, 0, 0];
  v_in bigint[] := array[0, 0, 0, 0, 0];
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  v_access := private.inv_access(p_holder);
  if v_access = 'none' or (v_access = 'shared' and not exists (select 1 from public.inv_holders h where h.id = p_holder and h.kind = 'stash')) then
    perform private.fail('FORBIDDEN', 'You cannot change these coins.');
  end if;
  if v_i is null or v_j is null or v_i = v_j then perform private.fail('VALIDATION_FAILED', 'Choose two different coins.'); end if;
  if p_amount is null or p_amount < 1 or p_amount > 1000000000000 then perform private.fail('VALIDATION_FAILED', 'Give a whole number of coins.'); end if;
  v_value := p_amount * v_rates[v_i];
  if v_value % v_rates[v_j] <> 0 then
    perform private.fail('VALIDATION_FAILED', p_amount || ' ' || p_from || ' does not change into a whole number of ' || p_to || '.');
  end if;
  v_out[v_i] := p_amount;
  v_in[v_j] := v_value / v_rates[v_j];
  perform private.inv_purse_change(p_holder, v_out, -1);
  perform private.inv_purse_change(p_holder, v_in, 1);
  perform private.inv_log('convert', null, '', null, p_holder, p_holder,
    jsonb_build_object('out', private.inv_coins_json(v_out), 'in', private.inv_coins_json(v_in)), '', p_request);
  return jsonb_build_object('received', private.inv_coins_json(v_in));
end;
$$;

-- Shares the coins of the stash (or a released loot bundle) equally between characters. Each
-- denomination is divided on its own; what does not divide evenly stays where it was.
create or replace function public.inv_coins_split(p_from uuid, p_characters uuid[], p_request uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  h public.inv_holders;
  v_access text;
  v_n integer;
  v_each bigint[];
  v_char uuid;
  v_to uuid;
  v_first boolean := true;
  v_tos uuid[];
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  v_access := private.inv_access(p_from);
  if v_access not in ('shared', 'dm') then perform private.fail('FORBIDDEN', 'You cannot share out these coins.'); end if;
  select * into h from public.inv_holders where id = p_from;
  if not found then perform private.fail('NOT_FOUND', 'No such purse.'); end if;
  if h.kind = 'character' then perform private.fail('VALIDATION_FAILED', 'Share coins from the party stash or a loot bundle.'); end if;
  select count(distinct c) into v_n from unnest(p_characters) c;
  if v_n < 1 or v_n <> cardinality(p_characters) then perform private.fail('VALIDATION_FAILED', 'Choose the characters to share with, each once.'); end if;
  if exists (select 1 from unnest(p_characters) c where not exists (
      select 1 from public.articles a where a.id = c and a.type = 'character' and a.is_party_member)) then
    perform private.fail('VALIDATION_FAILED', 'Coins can be shared only between party members.');
  end if;
  -- Lock every purse involved in one fixed order, as transfers do, so they cannot deadlock.
  select array_agg(private.inv_holder_of(c)) into v_tos from unnest(p_characters) c;
  perform 1 from public.inv_holders where id = any (v_tos || p_from) order by id for update;
  select * into h from public.inv_holders where id = p_from;
  v_each := array[h.cp / v_n, h.sp / v_n, h.ep / v_n, h.gp / v_n, h.pp / v_n];
  if v_each[1] + v_each[2] + v_each[3] + v_each[4] + v_each[5] = 0 then
    perform private.fail('CONFLICT', 'There are not enough coins to share between ' || v_n || '.');
  end if;
  foreach v_char in array p_characters loop
    v_to := private.inv_holder_of(v_char);
    perform private.inv_purse_change(p_from, v_each, -1);
    perform private.inv_purse_change(v_to, v_each, 1);
    perform private.inv_log('split', null, '', null, p_from, v_to, private.inv_coins_json(v_each), '',
                            case when v_first then p_request end);
    v_first := false;
  end loop;
  return jsonb_build_object('each', private.inv_coins_json(v_each), 'shares', v_n);
end;
$$;

-- Offers (part of) an item from a character the caller controls to another character.
create or replace function public.inv_offer_create(p_item uuid, p_quantity integer, p_to_character uuid, p_note text, p_request uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v public.inv_items;
  v_to uuid;
  v_id uuid;
begin
  perform private.inv_require_writer();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  select * into v from public.inv_items where id = p_item for update;
  if not found then perform private.fail('CONFLICT', 'That item is no longer there.'); end if;
  if private.inv_access(v.holder_id) not in ('own', 'dm')
     or not exists (select 1 from public.inv_holders h where h.id = v.holder_id and h.kind = 'character') then
    perform private.fail('FORBIDDEN', 'You can offer only items your own character carries.');
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > v.quantity then perform private.fail('CONFLICT', 'Only ' || v.quantity || ' left.'); end if;
  if not exists (select 1 from public.articles a where a.id = p_to_character and a.type = 'character' and a.is_party_member
                 and private.player_visible(a.visibility, a.status)) then
    perform private.fail('VALIDATION_FAILED', 'Offer items to a party member.');
  end if;
  v_to := private.inv_holder_of(p_to_character);
  if v_to = v.holder_id then perform private.fail('VALIDATION_FAILED', 'Choose another character.'); end if;
  if exists (select 1 from public.inv_offers o where o.item_id = p_item and o.to_holder = v_to and o.status = 'pending') then
    perform private.fail('CONFLICT', 'This item is already offered to that character.');
  end if;
  insert into public.inv_offers (item_id, quantity, from_holder, to_holder, note, created_by)
  values (p_item, p_quantity, v.holder_id, v_to, left(coalesce(p_note, ''), 300), (select auth.uid()))
  returning id into v_id;
  -- The request id is recorded so a repeated click does not make a second offer.
  insert into public.inv_ledger (actor, actor_name, action, item_id, item_name, quantity, from_holder, from_label, to_holder, to_label, note, dm_only, request_id)
  select (select auth.uid()), private.inv_actor_name(), 'offer', p_item, v.name, p_quantity, v.holder_id, private.inv_label(v.holder_id),
         v_to, private.inv_label(v_to), 'Offered', false, p_request;
  return jsonb_build_object('offer_id', v_id);
end;
$$;

-- Accept, decline (the receiving character's player or the DM) or cancel (the offering player).
create or replace function public.inv_offer_decide(p_offer uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  o public.inv_offers;
  v public.inv_items;
  v_dest uuid;
begin
  perform private.inv_require_writer();
  select * into o from public.inv_offers where id = p_offer for update;
  if not found then perform private.fail('NOT_FOUND', 'No such offer.'); end if;
  if o.status <> 'pending' then perform private.fail('CONFLICT', 'This offer has already been ' || o.status || '.'); end if;
  if p_action = 'cancel' then
    if private.inv_access(o.from_holder) not in ('own', 'dm') then perform private.fail('FORBIDDEN', 'Only the offering player can cancel.'); end if;
    update public.inv_offers set status = 'cancelled', decided_by = (select auth.uid()), decided_at = now() where id = p_offer;
    return jsonb_build_object('status', 'cancelled');
  end if;
  if p_action not in ('accept', 'decline') then perform private.fail('VALIDATION_FAILED', 'Accept or decline.'); end if;
  if private.inv_access(o.to_holder) not in ('own', 'dm') then perform private.fail('FORBIDDEN', 'Only the receiving character''s player can answer.'); end if;
  if p_action = 'decline' then
    update public.inv_offers set status = 'declined', decided_by = (select auth.uid()), decided_at = now() where id = p_offer;
    return jsonb_build_object('status', 'declined');
  end if;
  select * into v from public.inv_items where id = o.item_id for update;
  if not found or v.holder_id <> o.from_holder or v.quantity < o.quantity then
    update public.inv_offers set status = 'cancelled', decided_by = (select auth.uid()), decided_at = now() where id = p_offer;
    return jsonb_build_object('status', 'cancelled', 'reason', 'The item is no longer available.');
  end if;
  v_dest := private.inv_place(v, o.quantity, o.to_holder);
  update public.inv_offers set status = 'accepted', decided_by = (select auth.uid()), decided_at = now() where id = p_offer;
  -- Other offers of the same item that can no longer be met are withdrawn.
  update public.inv_offers x set status = 'cancelled', decided_at = now()
  where x.item_id = o.item_id and x.status = 'pending' and x.id <> p_offer
    and (not exists (select 1 from public.inv_items i where i.id = x.item_id and i.holder_id = x.from_holder and i.quantity >= x.quantity));
  perform private.inv_log('transfer', v_dest, v.name, o.quantity, o.from_holder, o.to_holder, null, o.note, gen_random_uuid());
  return jsonb_build_object('status', 'accepted', 'item_id', v_dest);
end;
$$;

-- DM: create or edit a loot bundle (optionally tied to a session journal).
create or replace function public.inv_bundle_save(p_bundle jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := nullif(p_bundle ->> 'id', '')::uuid;
  v_session uuid := nullif(p_bundle ->> 'session_article_id', '')::uuid;
  v_holder uuid;
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  if v_session is not null and not exists (select 1 from public.articles a where a.id = v_session and a.type = 'session') then
    perform private.fail('VALIDATION_FAILED', 'Choose a session journal.');
  end if;
  if v_id is null then
    insert into public.inv_bundles (title, note, session_article_id, created_by)
    values (btrim(coalesce(p_bundle ->> 'title', '')), coalesce(p_bundle ->> 'note', ''), v_session, (select auth.uid()))
    returning id into v_id;
    insert into public.inv_holders (kind, bundle_id) values ('bundle', v_id) returning id into v_holder;
  else
    update public.inv_bundles set title = btrim(coalesce(p_bundle ->> 'title', title)), note = coalesce(p_bundle ->> 'note', note),
      session_article_id = case when p_bundle ? 'session_article_id' then v_session else session_article_id end
    where id = v_id;
    if not found then perform private.fail('NOT_FOUND', 'No such loot bundle.'); end if;
    select id into v_holder from public.inv_holders where bundle_id = v_id;
  end if;
  return jsonb_build_object('bundle_id', v_id, 'holder_id', v_holder);
end;
$$;

-- DM: release (players see and claim it), close (no more claiming; leftovers may go to the stash),
-- reopen, or delete an unreleased bundle.
create or replace function public.inv_bundle_state(p_bundle uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  b public.inv_bundles;
  h public.inv_holders;
  i public.inv_items;
  v_stash uuid;
  v_left bigint[];
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  select * into b from public.inv_bundles where id = p_bundle for update;
  if not found then perform private.fail('NOT_FOUND', 'No such loot bundle.'); end if;
  select * into h from public.inv_holders where bundle_id = p_bundle for update;
  if p_action = 'release' then
    update public.inv_bundles set released_at = coalesce(released_at, now()), closed_at = null where id = p_bundle;
  elsif p_action = 'close' then
    update public.inv_bundles set closed_at = now() where id = p_bundle;
  elsif p_action = 'close_to_stash' then
    v_stash := private.inv_holder_of(null);
    for i in select * from public.inv_items where holder_id = h.id order by created_at for update loop
      perform private.inv_log('return', private.inv_place(i, i.quantity, v_stash), i.name, i.quantity, h.id, v_stash, null, 'Unclaimed loot', gen_random_uuid());
    end loop;
    v_left := array[h.cp, h.sp, h.ep, h.gp, h.pp];
    if v_left[1] + v_left[2] + v_left[3] + v_left[4] + v_left[5] > 0 then
      perform private.inv_purse_change(h.id, v_left, -1);
      perform private.inv_purse_change(v_stash, v_left, 1);
      perform private.inv_log('return', null, '', null, h.id, v_stash, private.inv_coins_json(v_left), 'Unclaimed coins', gen_random_uuid());
    end if;
    update public.inv_bundles set closed_at = now(), released_at = coalesce(released_at, now()) where id = p_bundle;
  elsif p_action = 'reopen' then
    update public.inv_bundles set closed_at = null where id = p_bundle;
  elsif p_action = 'delete' then
    if b.released_at is not null and (exists (select 1 from public.inv_items where holder_id = h.id) or h.cp + h.sp + h.ep + h.gp + h.pp > 0) then
      perform private.fail('CONFLICT', 'Players have seen this loot. Close it instead, or move what is left first.');
    end if;
    delete from public.inv_bundles where id = p_bundle;
  else
    perform private.fail('VALIDATION_FAILED', 'Unknown action.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- DM: reveal the true name, one property (by position), the attunement, the rarity, or everything.
create or replace function public.inv_item_reveal(p_item uuid, p_what text, p_index integer default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v public.inv_items;
  s public.inv_item_secrets;
  e jsonb;
  k integer;
  v_note text;
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  select * into v from public.inv_items where id = p_item for update;
  if not found then perform private.fail('NOT_FOUND', 'No such item.'); end if;
  select * into s from public.inv_item_secrets where item_id = p_item for update;
  if not found then perform private.fail('VALIDATION_FAILED', 'This item has nothing secret to reveal.'); end if;
  if p_what in ('name', 'all') and s.true_name <> '' and not s.name_revealed then
    update public.inv_items set name = s.true_name where id = p_item;
    update public.inv_item_secrets set name_revealed = true where item_id = p_item;
    v_note := 'Identified as ' || s.true_name;
  end if;
  if p_what in ('property', 'all') then
    for k in 0 .. jsonb_array_length(s.properties) - 1 loop
      e := s.properties -> k;
      if (p_what = 'all' or k = p_index) and not coalesce((e ->> 'revealed')::boolean, false) then
        update public.inv_items set known_properties = known_properties
          || (case when coalesce((e ->> 'curse')::boolean, false) then 'Curse: ' else '' end || (e ->> 'text')) where id = p_item;
        s.properties := jsonb_set(s.properties, array[k::text, 'revealed'], 'true');
        v_note := coalesce(v_note || '; ', '') || case when coalesce((e ->> 'curse')::boolean, false) then 'A curse was revealed' else 'A property was revealed' end;
      end if;
    end loop;
    update public.inv_item_secrets set properties = s.properties where item_id = p_item;
  end if;
  if p_what in ('attunement', 'all') and s.true_attunement is not null then
    update public.inv_items set attunement = s.true_attunement, attuned = false where id = p_item;
    update public.inv_item_secrets set true_attunement = null where item_id = p_item;
    v_note := coalesce(v_note || '; ', '') || case when s.true_attunement = 'required' then 'Requires attunement' else 'Needs no attunement' end;
  end if;
  if p_what in ('rarity', 'all') and s.true_rarity is not null then
    update public.inv_items set rarity = s.true_rarity where id = p_item;
    update public.inv_item_secrets set true_rarity = null where item_id = p_item;
    v_note := coalesce(v_note || '; ', '') || 'Rarity revealed';
  end if;
  if v_note is null then perform private.fail('CONFLICT', 'Nothing left to reveal there.'); end if;
  update public.inv_items set version = version + 1, updated_at = now() where id = p_item;
  perform private.inv_refresh_identification(p_item);
  perform private.inv_log('reveal', p_item, v.name, null, v.holder_id, null, null, v_note, gen_random_uuid());
  return jsonb_build_object('note', v_note);
end;
$$;

-- DM: set an item's quantity (0 removes it) or add or remove coins, with a reason.
create or replace function public.inv_adjust(p_holder uuid, p_item uuid, p_quantity integer, p_coins jsonb, p_remove boolean, p_reason text, p_request uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v public.inv_items;
  v_c bigint[];
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  if btrim(coalesce(p_reason, '')) = '' then perform private.fail('VALIDATION_FAILED', 'Give a reason for the correction.'); end if;
  if p_item is not null then
    select * into v from public.inv_items where id = p_item for update;
    if not found then perform private.fail('NOT_FOUND', 'No such item.'); end if;
    if p_quantity is null or p_quantity < 0 or p_quantity > 1000000 then perform private.fail('VALIDATION_FAILED', 'Quantity must be 0 or more.'); end if;
    if p_quantity = 0 then delete from public.inv_items where id = p_item;
    else update public.inv_items set quantity = p_quantity, version = version + 1, updated_at = now() where id = p_item; end if;
    perform private.inv_log('adjust', p_item, v.name, p_quantity - v.quantity, v.holder_id, null, null, p_reason, p_request);
  else
    v_c := private.inv_coins(p_coins);
    perform private.inv_purse_change(p_holder, v_c, case when p_remove then -1 else 1 end);
    perform private.inv_log('adjust', null, '', null, case when p_remove then p_holder end, case when p_remove then null else p_holder end,
                            private.inv_coins_json(v_c), p_reason, p_request);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- DM: reverse an earlier move of coins or items, as a new "correct" entry. An entry can be corrected
-- once; a correction that the current balances cannot cover is refused (use an adjustment then).
create or replace function public.inv_correct(p_entry bigint, p_reason text, p_request uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  l public.inv_ledger;
  v public.inv_items;
  v_c bigint[];
  v_dest uuid;
begin
  perform private.inv_require_writer();
  perform private.require_dm();
  if private.inv_seen(p_request) then return jsonb_build_object('repeated', true); end if;
  if btrim(coalesce(p_reason, '')) = '' then perform private.fail('VALIDATION_FAILED', 'Give a reason for the correction.'); end if;
  select * into l from public.inv_ledger where id = p_entry;
  if not found then perform private.fail('NOT_FOUND', 'No such entry.'); end if;
  perform pg_advisory_xact_lock(hashtextextended('inv-correct:' || p_entry::text, 0));
  if exists (select 1 from public.inv_ledger x where x.corrects = p_entry) then
    perform private.fail('CONFLICT', 'This entry has already been corrected.');
  end if;
  if l.action not in ('grant', 'deposit', 'take', 'claim', 'assign', 'give', 'transfer', 'return', 'split', 'spend', 'add') then
    perform private.fail('VALIDATION_FAILED', 'This kind of entry cannot be reversed automatically. Use an adjustment.');
  end if;
  if l.item_id is null and l.coins is not null then
    v_c := private.inv_coins(l.coins);
    perform 1 from public.inv_holders where id in (l.from_holder, l.to_holder) order by id for update;
    if l.to_holder is not null then perform private.inv_purse_change(l.to_holder, v_c, -1); end if;
    if l.from_holder is not null then perform private.inv_purse_change(l.from_holder, v_c, 1); end if;
    perform private.inv_log('correct', null, '', null, l.to_holder, l.from_holder, l.coins, p_reason, p_request, p_entry);
  elsif l.item_id is not null then
    select * into v from public.inv_items where id = l.item_id for update;
    if not found or v.holder_id is distinct from l.to_holder or v.quantity < l.quantity then
      perform private.fail('CONFLICT', 'The item has moved or been used since. Use an adjustment instead.');
    end if;
    if l.from_holder is null then
      if v.quantity = l.quantity then delete from public.inv_items where id = v.id;
      else update public.inv_items set quantity = quantity - l.quantity, version = version + 1, updated_at = now() where id = v.id; end if;
      perform private.inv_log('correct', v.id, v.name, l.quantity, l.to_holder, null, null, p_reason, p_request, p_entry);
    else
      v_dest := private.inv_place(v, l.quantity, l.from_holder);
      perform private.inv_log('correct', v_dest, v.name, l.quantity, l.to_holder, l.from_holder, null, p_reason, p_request, p_entry);
    end if;
  else
    perform private.fail('VALIDATION_FAILED', 'This entry cannot be reversed automatically. Use an adjustment.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-------------------------------------------------------------------------------
-- Grants
-------------------------------------------------------------------------------
do $$
declare
  f text;
begin
  foreach f in array array[
    'private.inv_ledger_append_only()', 'private.inv_reader()', 'private.inv_require_writer()', 'private.inv_controls_character(uuid)',
    'private.inv_party_member()', 'private.inv_seen(uuid)', 'private.inv_label(uuid)', 'private.inv_secret_holder(uuid)',
    'private.inv_actor_name()', 'private.inv_log(text, uuid, text, integer, uuid, uuid, jsonb, text, uuid, bigint)',
    'private.inv_holder_of(uuid)', 'private.inv_access(uuid)', 'private.inv_coins(jsonb)', 'private.inv_coins_json(bigint[])',
    'private.inv_purse_change(uuid, bigint[], integer)', 'private.inv_stackable(public.inv_items)',
    'private.inv_place(public.inv_items, integer, uuid)', 'private.inv_public_article(uuid)', 'private.inv_refresh_identification(uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  -- Row-level security policies call this one as the reader.
  execute 'grant execute on function private.inv_reader() to authenticated';
  foreach f in array array[
    'public.inv_holder(uuid)', 'public.inv_set_controller(uuid, uuid, boolean)', 'public.inv_players()',
    'public.inv_item_add(uuid, jsonb, jsonb, uuid)', 'public.inv_item_edit(uuid, jsonb, jsonb, integer)',
    'public.inv_item_move(uuid, uuid, uuid, integer, uuid, text)', 'public.inv_item_remove(uuid, integer, text, uuid, text)',
    'public.inv_coins_move(uuid, uuid, jsonb, uuid, text)', 'public.inv_coins_convert(uuid, text, text, bigint, uuid)',
    'public.inv_coins_split(uuid, uuid[], uuid)', 'public.inv_offer_create(uuid, integer, uuid, text, uuid)',
    'public.inv_offer_decide(uuid, text)', 'public.inv_bundle_save(jsonb)', 'public.inv_bundle_state(uuid, text)',
    'public.inv_item_reveal(uuid, text, integer)', 'public.inv_adjust(uuid, uuid, integer, jsonb, boolean, text, uuid)',
    'public.inv_correct(bigint, text, uuid)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
