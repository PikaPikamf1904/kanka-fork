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
| PR #50: Treasury and daily Gazette UI | website | needs both migrations first. The Treasury is a full-window dashboard (party columns, rules catalogue, award coins, player view, activity log); no backend change from the reviewed migrations |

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

Record each step in a private release record (date, time, who, result). Stop at the first failure and go to
section 8.


- [ ] Follow `BACKUP-RESTORE-CHECKLIST.md` sections 1 and 2. At minimum: a schema and data dump of `public`
      and `private`, the migration list, and the row counts of `articles`, `news_stories`,
      `news_proposals`, `campaign_members` and `campaign_settings`.
- [ ] The project is on the Supabase **Free plan** (checked 2026-12-06). Free projects have no backups the
      owner can download, so a manual dump taken from the owner's computer (`supabase db dump`, schema and
      data) is the only restore point. Take it, and store it privately outside the repository.
- [ ] Record the time, and the commit currently deployed on Cloudflare Pages.
- [ ] Check the dump before going on: it is not empty, it contains `create table public.articles`, and the row
      counts recorded above match `grep -c` of the matching `COPY` blocks closely enough to trust it. A dump that
      was never opened is not a backup.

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

### 4a. Proof that the jobs actually run on the hosted project (not just that they are registered)

A row in `cron.job` only proves registration. Execution is proved by `cron.job_run_details`, which pg_cron
writes after every run. Take two readings at least three minutes apart:

```sql
select count(*) as runs, max(start_time) as last_start,
       count(*) filter (where status = 'succeeded') as ok,
       count(*) filter (where status <> 'succeeded') as not_ok
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'chronicle-release-due-stories');

select status, return_message, start_time, end_time - start_time as took
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'chronicle-release-due-stories')
order by start_time desc limit 5;
```

- [ ] `runs` grew by about one per minute between the two readings, `last_start` is within the last two
      minutes, `not_ok` is 0, and each recent row says `succeeded` (`return_message` is `1 row`).
- [ ] If any row says `failed`, read its `return_message`; the job is safe to leave running (it changes nothing
      while no approved story is due), but do not schedule stories until it succeeds.
- [ ] The next day, after 10:17 UTC: the prune job has one `succeeded` row
      (`... where jobid = (select jobid from cron.job where jobname = 'chronicle-prune-cron-history')`).
- [ ] The first real printing is the final proof. When the DM has approved and scheduled the first story, check
      the next morning, after 12:45 UTC (05:45 in Phoenix):

  ```sql
  select a.title, a.status, a.visibility, a.published_at, a.publish_at
  from public.articles a where a.type::text = 'news' and a.publish_at::date = current_date;
  select status, start_time from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'chronicle-release-due-stories')
    and start_time between date_trunc('day', now()) + interval '12 hours 44 minutes'
                       and date_trunc('day', now()) + interval '12 hours 47 minutes'
  order by start_time;
  ```

  The story is `published`, `players`, with `published_at` = `publish_at` = 12:45 UTC, and the 12:45 run
  `succeeded`, before any player opened the site. (If a player visited between 12:45 and the job, the visitor
  release may have printed it first; the date is the same either way. To prove the job alone, check with the
  database logs that no signed-in request arrived between 12:45:00 and the 12:45 run.)

No synthetic story is published on production for this proof: every story printed there is a real one the DM
approved.

If `cron.job` is missing (the `cron` schema does not exist) or empty, pg_cron was not enabled: the migration
only prints a notice in that case, which the tool may not show. Enable pg_cron under Dashboard → Integrations
→ Cron, then run the two `cron.schedule(...)` statements from the migration once and repeat the checks.

## 5. After the website deploys

- [ ] As the DM: Treasury opens; **Who manages which character** lists the players; link each player to their
      character. Do not add invented possessions or balances.
- [ ] As the DM: the dashboard shows a column per character and **Party stash**, the catalogue and the
      **Activity Log** bar; on a phone, **DM Dashboard** / **Player View** switch views.
- [ ] As a player (a real account or a test one): only the player panel appears (no catalogue, DM columns or
      account links); only their own character can be changed; **Party Loot** and recent changes open; no
      DM-only item details appear.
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
| Browser | `bash scripts/e2e-local.sh --trace off` | 159 passed (3 Treasury tests, one new for the dashboard) |
| Build | `npm run -s build` | pass; main bundle 60.30 kB gzip, Treasury chunk 18.36 kB gzip (+6.08 kB CSS) |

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

- **Free plan pausing**: see section 10.

- History immutability stops application users and the service key; the database owner can still disable the
  triggers (see "How far history is protected" in `TREASURY-AND-DAILY-GAZETTE.md`).
- Changes made on another device appear when a tab is chosen or the window regains focus (no realtime push).
- Creating a loot bundle has no duplicate-click guard; a double click can make two empty bundles (the DM
  deletes the extra one). Every coin and item change is protected against repeats.
- Opposite operations on the same purses at the same moment (the DM closing a bundle to the stash while a
  player claims from it) can make Postgres cancel one of them with a deadlock error; nothing is half-applied,
  and the player retries. Transfers and sharing out lock purses in a fixed order and cannot deadlock each other.

## 10. Free plan pausing and the morning Gazette

What Supabase documents (guide "Project Pausing", read 2026-12-07):

- A Free project is paused when it has not had enough **user database activity** over the past 7 days.
  "Typically a few user requests to the database each day over the previous week is enough."
- The owner gets a warning email roughly **one week before** the pause, and a second email when it happens.
  After the warning, visiting the project in the Supabase dashboard, or real requests from the application,
  prevent the pause.
- A paused project can be resumed from the dashboard for **90 days**, with its data and settings.
- Only a paid plan is exempt. The Free plan has no setting that turns pausing off.

What that means here:

- A paused project runs nothing, so no story prints while it is paused. pg_cron's own minute job is not
  documented as "user activity"; do not count on it keeping the project awake.
- Nothing is lost. On resume, the next minute's run prints every overdue approved story, each dated by its own
  05:45 (tested: "outage catch-up" in `tests/db/daily-gazette.test.ts`). Readers see several mornings appear at
  once.

The plan (no cost, no artificial traffic):

1. **Real use is the protection.** Each player who opens Chronicle makes real requests; a daily paper is a
   reason to open it. While the party plays and reads, the project stays active.
2. **The warning email is the safety net.** Make sure the Supabase account's email reaches the DM's inbox
   (not spam). On a warning, the DM opens Chronicle or the Supabase dashboard; both are the remedies Supabase
   itself lists. This is a person reacting to a notice, not an automated keep-alive.
3. **If it pauses anyway**, the DM resumes it in the dashboard (within 90 days) and checks section 4a's queries;
   the overdue stories print on their own.
4. **Not used**: scheduled pings from GitHub Actions, uptime monitors or any other robot whose only purpose is
   to look active. They work around the Free plan's rule rather than within it.
5. **If pausing becomes a real problem** (for example a long break between sessions), the documented fix is a
   paid plan. That is a cost decision for the DM and is not part of this release.

