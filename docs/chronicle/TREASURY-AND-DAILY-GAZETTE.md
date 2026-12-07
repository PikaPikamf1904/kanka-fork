# The Treasury and the daily Goblin Gazette

Two features added together on `claude/chronicle-treasury-gazette`. Neither needs a paid service.

## The Treasury (`/treasury`)

One page, linked once in the sidebar. It fills the window with its own dark dashboard (it ignores the
site theme and reading-size settings). Party character pages get a short **Belongings** section linking
back to the Treasury.

- **DM dashboard**: a column per party character plus **Party stash** (coins, Equipped/Inventory, item
  tiles grouped by kind, purse worth); a tool rail (custom item, loot drop, coins, players, history,
  show/hide the player panel); a catalogue with **Items** (SRD search and filters, "Give" to the selected
  character), **Coins** (award coins) and **Loot drops**; and an **Activity Log** bar for the history.
  Choosing a tile opens the item's sheet with its actions. Below 1200 px wide the DM switches between
  **DM Dashboard** and **Player View**.
- **Player view**: the only panel players get. Their character (or the one chosen with "Choose a
  character"), a coin button, offers, **Your Loot** / **Party Loot** / **Ground** (released loot),
  Equipped/Inventory, item tiles and recent changes. Players see no catalogue, DM columns or account links.

The visual layout and labels follow the Loot Stash demo as a reference; no logos, artwork or code from it
were reused.

What it does:

- **Inventories**: weapons, armour, gear, magic items, consumables, quest items, treasure and other; quantity,
  rarity, equipped, attunement (at most three attuned items), description; search and filter by kind.
- **Coins**: cp, sp, ep, gp and pp as whole numbers. Spend, send to the stash or another character, change
  denominations (exact changes only), and share the stash equally (each denomination is divided; the
  remainder stays in the stash). Balances can never go below zero.
- **Party stash**: deposit, take, return. Any linked player may use it.
- **Trades**: "Offer to…" another character. Their player accepts or declines; the item moves only on
  acceptance, in one transaction. The giver can withdraw a waiting offer. An offer lapses if the item has
  moved meanwhile.
- **Loot** (DM): a bundle is created hidden, with an optional note for the players, filled with items and
  coins, optionally linked to a session journal (shown on the bundle), then released. Players claim items or coins; the DM can also move things directly. Closing can
  send the leftovers to the stash. Nothing is handed out automatically.
- **Identification** (DM): an item can carry secret details (true name, true rarity, true attunement, a DM
  description, hidden properties and curses). Secrets live in a separate DM-only table; players see only the
  public name and description. Revealing a property, the name, the rarity or the attunement copies just that
  into the public item. The item shows Unidentified / Partly identified until everything is revealed.
- **Item pages**: typing a name suggests the wiki's player-visible item pages; choosing one links the
  inventory entry to that page ("Read about it in the wiki") instead of copying its text. A hidden page can
  only be linked from the DM-only secret details.
- **Item catalog**: suggestions from the D&D 2024 SRD 5.2 (names, categories, rarities and one line of rules
  facts; no prices). The CC-BY-4.0 attribution is shown whenever an SRD item is used. Custom items are free text.
- **History**: every change is appended to a ledger. The DM fixes mistakes with **Reverse…** (with a
  recorded reason) or **Correct** (set a quantity); nobody edits or deletes an entry. Entries that touch a
  hidden character or an unreleased loot bundle are shown only to the DM, including entries written before
  the character was hidden. See "How far history is protected" below for the exact limits.
- **Who manages which character** (DM): links player accounts to characters. Players change only the
  inventories of their linked characters; everything else they can read. Assistants (OAuth/MCP) cannot read
  or change the Treasury.

The page refreshes when a view or tab is chosen and when the window regains focus, so changes made on another
device appear without reloading.

Out of scope by design: shops, crafting, encumbrance, loadouts, a combat tracker, character sheets,
notifications, extra dashboards.

### Database (`supabase/migrations/20261206000100_treasury.sql`)

Tables: `character_controllers`, `inv_bundles`, `inv_holders`, `inv_items`, `inv_item_secrets`,
`inv_ledger`, `inv_offers`. Row Level Security on all of them; every change goes through a
`SECURITY DEFINER` function with a pinned `search_path` (`inv_item_add`, `inv_item_edit`, `inv_item_move`,
`inv_item_remove`, `inv_coins_move`, `inv_coins_convert`, `inv_coins_split`, `inv_offer_create`,
`inv_offer_decide`, `inv_bundle_save`, `inv_bundle_state`, `inv_item_reveal`, `inv_adjust`, `inv_correct`,
`inv_set_controller`, `inv_holder`, `inv_players`). Each change takes a request ID, so a retried click is
applied once. Concurrent claims of the same item are serialised; only one succeeds.

### How far history is protected

| Who | Can add entries | Can change or delete entries |
|---|---|---|
| Players and the DM on the website | Only through the Treasury functions, which check who they are | No: no table privilege, and triggers refuse UPDATE, DELETE and TRUNCATE |
| Assistants (OAuth / MCP) | No | No |
| The service key (server code) | Yes (table privilege kept for maintenance scripts) | No: UPDATE, DELETE and TRUNCATE privileges are revoked, and the triggers refuse them |
| The database owner (`postgres`: the Supabase SQL editor, migrations) | Yes | Not by an ordinary statement (the triggers refuse it), but the owner can disable or drop the triggers or the table |
| A superuser / Supabase platform staff | Yes | Yes |

Database-level immutability therefore stops every application user and every server key, and stops the owner
from rewriting history by accident. It cannot stop someone who holds the owner's dashboard login: anything the
owner can do, they can undo. The protections for that are outside the database: keep dashboard access to
the owner, use multi-factor sign-in on the Supabase account, and keep the dated backups the release checklist
requires, against which a tampered ledger can be compared.

## The daily Gazette

An approved story can be scheduled for a morning; the database prints it at that time on its own.

- **Release without visitors**: `pg_cron` (included with Supabase at no cost) runs
  `private.release_due_stories_job()` every minute. It prints approved, scheduled stories whose time has
  passed, through the same rules as before. A story printed a minute late is still dated by its scheduled
  time. The old "release when someone opens Chronicle" path stays as a fallback; both are idempotent.
  - **Late runs**: if runs are missed (an outage), the next run prints every overdue story once, each dated
    by its own morning.
  - **Two runs at once** (the minute job and a visitor): rows being printed are locked and skipped by the
    other run, so a story is never printed twice.
  - **Retries**: each story prints in its own subtransaction. One that a database guard refuses stays
    unprinted, is logged as a warning (`cron.job_run_details`), and is tried again every minute; the others
    still print.
  - **Empty queue**: the job prints nothing and changes nothing; the DM desk shows a notice.
  - **History of runs**: a second job (`chronicle-prune-cron-history`, daily) keeps one week of
    `cron.job_run_details`, which pg_cron would otherwise keep forever.
- **Morning time**: `campaign_settings.gazette_time`, default `05:45`, read in the campaign time zone
  (America/Phoenix has no daylight saving, so always 12:45 UTC). The DM changes it on the news desk.
- **News desk → Daily editions**: how many stories are scheduled and through which date, mornings with no
  story, a warning when three or fewer remain, the list in order with ↑/↓ (the mornings stay, the stories
  swap), Unschedule (the story stays approved), and "Schedule approved stories, one each morning" from a
  chosen date. Mornings that already have a story are skipped, so hand-placed stories keep their day.
- **DM desk**: a notice when the queue is empty or nearly empty.
- **Approving imported stories**: "Schedule one per morning" fills the chosen stories into the mornings after
  the current queue, at the morning time. The DM still reads and confirms every story.
- **Package import**: besides headline, subtitle, byline, reliability, section and date, a story may carry
  `**Sources: …**`, `**DM note: …**` (repeatable) and `**Status: Draft**`. Sources and notes go to the
  proposal's DM-only fields and are never printed; a story whose text appears to contain a DM note is refused.
  A story marked as not ready is left unticked. Duplicate headlines are refused as before. Up to 40 stories
  can be approved in one batch.
- **Players**: the home page's Gazette card shows the latest story's date and a **New edition** mark when it
  was printed after the reader's previous visit (kept in their browser only). Unprinted stories are invisible
  to players everywhere, including search.

Database: `supabase/migrations/20261206000200_daily_gazette.sql` (`gazette_time`,
`private.release_due_stories_job`, the `pg_cron` job, `news_schedule_daily`, `news_reorder_schedule`, batch
limit 40).

## Deploying (needs the DM's explicit approval of this release)

The full, ordered checklist with backups, verification queries and rollback is
`docs/chronicle/RELEASE-CHECKLIST-TREASURY-GAZETTE.md`. In short:

1. Apply `20261206000100_treasury.sql`, then `20261206000200_daily_gazette.sql`, to the hosted project.
2. Check the job exists: `select jobname, schedule, active from cron.job;` should list
   `chronicle-release-due-stories`, `* * * * *`, active. If the migration printed "pg_cron could not be
   enabled", enable the extension in the Supabase dashboard (Database → Extensions → pg_cron) and run the
   `cron.schedule(...)` line from the migration once.
3. Check the time zone is America/Phoenix and the morning time is 05:45 (news desk → Daily editions).
4. Merge the branch; Cloudflare Pages builds the site.
5. Link each player account to their character (Treasury → Who manages which character).

Rollback notes are at the top of each migration. Ledger rows are append-only by design; to remove the
Treasury entirely, drop its tables.

## Tests

- Database: `tests/db/treasury.test.ts` (30), `tests/db/daily-gazette.test.ts` (16, including a real
  `pg_cron` run where the extension is installed), `tests/db/gazette-batch.test.ts`.
- Unit: `src/lib/treasury.test.ts`, `src/lib/gazetteQueue.test.ts`, `src/lib/gazettePackage.test.ts`.
- Browser: `tests/e2e/treasury.spec.ts`, `tests/e2e/daily-gazette.spec.ts` (both check that no API
  response sent to the player contains a secret or an unprinted headline, and phone width).
