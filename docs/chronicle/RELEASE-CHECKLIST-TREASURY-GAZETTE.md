# Release checklist: the Treasury and the daily Gazette

Status: **not released.** Nothing below has been applied to production, merged or deployed. Each step that
changes production needs the DM's explicit approval of this exact release. Approval of an earlier Chronicle
release does not cover this one.

Never put a credential, a database URL, a key or a project identifier in this file or the release record.

## 0. What is being released

| Part | Where | Production effect |
|---|---|---|
| PR #49: remove the Kanka application | repository only | none at runtime (the Pages build root is `chronicle-cloud/`, which #49 does not touch) |
| `20261206000100_treasury.sql` | database | 7 new tables, functions and policies; changes no existing table |
| `20261206000200_daily_gazette.sql` | database | new column `campaign_settings.gazette_time`, enables `pg_cron` with 2 jobs, replaces `release_due_stories()` (same signature), raises the batch limit to 40 |
| PR #50: Treasury and daily Gazette UI | website | needs both migrations first |

Both migrations are **additive**: the website currently in production keeps working on the migrated
database, so the database can be migrated first and the website deployed afterwards.

## 1. Merge order (recommended)

1. Back up (section 2).
2. Apply the two migrations (section 3) and verify them (section 4). The live website is unaffected.
3. Merge PR #49. It deletes only files outside `chronicle-cloud/` and `docs/chronicle/`, so it does not
   conflict with PR #50. The integration branch (base + #49 + #50) passed the full suite (section 7).
4. Merge PR #50. Cloudflare Pages builds and deploys `chronicle-cloud/`.
5. Post-deploy checks (section 5).

Why this order: PR #50's website calls functions that only exist after the migrations, so the database
must come first. Merging #49 before #50 keeps each production deployment to one change.

## 2. Before anything: backup

- [ ] Follow `BACKUP-RESTORE-CHECKLIST.md` sections 1 and 2. At minimum: a schema and data dump of `public`
      and `private`, the migration list, and the row counts of `articles`, `news_stories`,
      `news_proposals`, `campaign_members` and `campaign_settings`.
- [ ] The project is on the Supabase **Free plan** (checked 2026-12-06). Free projects have no backups the
      owner can download, so a manual dump taken from the owner's computer (`supabase db dump`, schema and
      data) is the only restore point. Take it, and store it privately outside the repository.
- [ ] Record the time, and the commit currently deployed on Cloudflare Pages.

## 3. Apply the migrations

- [ ] Confirm the last applied migration on production is `mentions` and that `inv_*`, `character_controllers`,
      `gazette_time` and `cron.job` entries do not exist yet. (Checked read-only on 2026-12-06: true, and
      `pg_cron` 1.6.4 is available but not installed.)
- [ ] Apply `20261206000100_treasury.sql`, then `20261206000200_daily_gazette.sql`, one at a time, through the
      route that also records migration history: the one the 40 earlier Chronicle migrations used (Supabase's
      apply-migration tool, with the names `treasury` and `daily_gazette`). The
      dashboard SQL editor runs the SQL but records no history. Each file runs in its own transaction; if one
      fails, it rolls back completely.
- [ ] Afterwards: `select count(*) from supabase_migrations.schema_migrations;` gives 42 (40 before), and
      `select name from supabase_migrations.schema_migrations order by version desc limit 2;` gives
      `daily_gazette`, `treasury`.
- [ ] **Do not use `supabase db push`.** Production recorded earlier migrations under different version
      numbers than the file names in this repository (for example `mentions` is `20261201200829` there and
      `20261128000100_mentions.sql` here), so `db push` would try to apply all 42 files again.
- [ ] Both migrations can be re-run safely (verified locally): `create or replace`, `if not exists`, and
      `cron.schedule` by name replaces the existing job.

## 4. Verify the database (read-only queries)

```sql
-- pg_cron is on and both jobs exist
select jobname, schedule, active from cron.job order by jobname;
--   chronicle-prune-cron-history | 17 10 * * *  | t
--   chronicle-release-due-stories | * * * * *   | t

-- the morning time and zone
select timezone, gazette_time from public.campaign_settings;   -- America/Phoenix | 05:45

-- RLS on every Treasury table
select relname, relrowsecurity from pg_class
where relname in ('character_controllers','inv_bundles','inv_holders','inv_items','inv_item_secrets','inv_ledger','inv_offers');

-- the job runs and prints nothing while nothing is due
select private.release_due_stories_job();   -- 0

-- a few minutes later: the job is running every minute without errors
select status, count(*) from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'chronicle-release-due-stories')
group by status;
```

If `cron.job` is missing (the `cron` schema does not exist) or empty, pg_cron was not enabled: the migration
only prints a notice in that case, which the tool may not show. Enable pg_cron under Dashboard → Integrations
→ Cron, then run the two `cron.schedule(...)` statements from the migration once and repeat the checks.

## 5. After the website deploys

- [ ] As the DM: Treasury opens; **Who manages which character** lists the players; link each player to their
      character. Do not add invented possessions or balances.
- [ ] As a player (a real account or a test one): only their own character can be changed; the stash and
      history open; no DM-only item details appear.
- [ ] News desk → **Daily editions** shows 05:45 and America/Phoenix, and "0 scheduled".
- [ ] The home page shows the latest printed story's date.

## 6. Stories (separate approval)

- [ ] Import the private packages through News desk → Import Gazette package. Every story arrives unapproved.
- [ ] Read and approve each story; then "Schedule one per morning". The first one prints at the next 5:45.
- [ ] Letters from Krynn are entered by hand with the letter editor (the import cannot carry sender,
      recipient and signature).

## 7. Validation of this release (local, synthetic data)

Run on the integration branch (base + PR #49 + PR #50 with review fixes):

| Check | Command | Result |
|---|---|---|
| Lint | `npm run -s lint` | pass |
| Types | `npx tsc -b` | pass |
| Unit | `npm test` | 400 passed, 3 skipped |
| Database (with pg_cron running) | `npm run -s test:db` | 475 passed (40 files) |
| Browser | `bash scripts/e2e-local.sh --trace off` | 158 passed |
| Build | `npm run -s build` | pass; main bundle 60.29 kB gzip, Treasury chunk 12.73 kB gzip |

`pg_cron` on the hosted project has not been exercised: it is verified on a local PostgreSQL with pg_cron
configured by hand. Section 4's last query is the first proof on production.

## 8. Rollback

- **Website**: Cloudflare Pages → roll back to the previous production deployment. The database can stay
  migrated; the old website works with it.
- **Daily Gazette database changes** (in one transaction):

  ```sql
  select cron.unschedule('chronicle-release-due-stories');
  select cron.unschedule('chronicle-prune-cron-history');
  -- then re-run the public.release_due_stories() definition from 20261126000100_living_world.sql,
  -- and the batch limit of 20 in public.schedule_news_proposals from 20261127000100_gazette_batch_proposals.sql
  drop function if exists public.news_schedule_daily(uuid[], date, text), public.news_reorder_schedule(uuid[]),
    private.gazette_instant(date, text), private.release_due_stories_job();
  alter table public.campaign_settings drop column if exists gazette_time;
  ```

  Visitor-triggered printing keeps working after this.
- **Treasury**: new tables only. If no real inventory has been entered, drop them (the list is at the top of the
  migration). Once players have used it, prefer keeping the tables and rolling back only the website: the
  history is meant to be kept.
- Restoring the backup from section 2 is the last resort, and loses anything written after it.

## 9. Known limits

- **Free plan pausing**: Supabase pauses a Free project after about a week of low user activity, and warns the
  owner by email first. A paused project runs no cron jobs, so no story prints until it is resumed. Whether
  the minute job itself counts as activity is not documented; assume it does not. Regular visits by players
  keep it active; the paid plan removes pausing.

- History immutability stops application users and the service key; the database owner can still disable the
  triggers (see "How far history is protected" in `TREASURY-AND-DAILY-GAZETTE.md`).
- Changes made on another device appear when a tab is chosen or the window regains focus (no realtime push).
- Creating a loot bundle has no duplicate-click guard; a double click can make two empty bundles (the DM
  deletes the extra one). Every coin and item change is protected against repeats.
- Opposite operations on the same purses at the same moment (the DM closing a bundle to the stash while a
  player claims from it) can make Postgres cancel one of them with a deadlock error; nothing is half-applied,
  and the player retries. Transfers and sharing out lock purses in a fixed order and cannot deadlock each other.
