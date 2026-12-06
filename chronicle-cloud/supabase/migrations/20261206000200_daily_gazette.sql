-- Chronicle cloud: the daily Goblin Gazette. Requires 20261126000100 (scheduled stories).
--
-- 1. Release without visitors. Until now a scheduled story was printed when a signed-in member next
--    opened the site (public.release_due_stories). Nothing was printed while nobody visited, so the
--    home page's "new since your last visit" and any reader arriving through a direct link or an
--    assistant depended on someone else having opened Chronicle first. Now a database job (pg_cron,
--    included free with Supabase) runs private.release_due_stories_job() every minute, using the
--    database clock. It prints exactly what the old function printed: approved Gazette stories
--    whose time has come, through the same guards and triggers. A story printed late is still dated
--    by its scheduled time (private.set_published_at), so a 5:45 story always reads 5:45.
--    The visitor-triggered release stays as a fallback; both are idempotent. Where pg_cron is not
--    available (the local test stack) the job is simply not created. If the job misses runs (an
--    outage), the next run prints every overdue story, each dated by its own scheduled time. A story
--    a guard refuses is skipped with a warning and retried every minute; the others still print.
-- 2. A morning time for the Gazette: campaign_settings.gazette_time, wall-clock time in the
--    campaign's time zone (default 05:45; the campaign zone is America/Phoenix, so 12:45 UTC).
-- 3. news_schedule_daily: the DM schedules chosen approved stories on consecutive mornings in one
--    transaction. A morning that already has a story (scheduled or printed) is skipped, so a daily
--    sequence never doubles up, and stories the DM scheduled on purpose keep their times.
-- 4. news_reorder_schedule: swaps the order of already scheduled stories, keeping their times.
-- 5. schedule_news_proposals accepts up to 40 proposals at once (a month of stories).
--
-- Rollback (local only):
--   select cron.unschedule('chronicle-release-due-stories'); select cron.unschedule('chronicle-prune-cron-history');  -- where pg_cron exists
--   drop function if exists public.news_schedule_daily(uuid[], date, text), public.news_reorder_schedule(uuid[]),
--     private.gazette_instant(date, text), private.release_due_stories_job();
--   alter table public.campaign_settings drop column if exists gazette_time;
--   and restore public.release_due_stories() from 20261126000100 and the batch limit of 20 in
--   public.schedule_news_proposals from 20261127000100.

alter table public.campaign_settings
  add column if not exists gazette_time text not null default '05:45' check (gazette_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
grant select (gazette_time) on public.campaign_settings to authenticated;

-------------------------------------------------------------------------------
-- 1. Release
-------------------------------------------------------------------------------
create or replace function private.release_due_stories_job()
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_n integer := 0;
begin
  -- Oldest first. Rows another run is printing right now are skipped (that run prints them), so the
  -- minute job and a visitor's release never print a story twice.
  for v_id in
    select a.id from public.articles a
    where a.type::text = 'news' and a.status = 'draft' and a.publish_at is not null and a.publish_at <= now()
      and exists (select 1 from public.news_stories s where s.article_id = a.id and s.review_state = 'approved')
    order by a.publish_at
    for update of a skip locked
  loop
    -- Each story in its own subtransaction: one that a guard refuses stays unprinted (and is tried
    -- again next minute) without holding back the others.
    begin
      update public.articles set status = 'published', visibility = 'players'
      where id = v_id and status = 'draft';
      if found then v_n := v_n + 1; end if;
    exception when others then
      raise warning 'Gazette story % was not printed: %', v_id, sqlerrm;
    end;
  end loop;
  return v_n;
end;
$$;

create or replace function public.release_due_stories()
returns integer language plpgsql security definer set search_path = ''
as $$
begin
  if not (private.is_member() or private.is_dm()) then
    return 0;
  end if;
  return private.release_due_stories_job();
end;
$$;

revoke all on function private.release_due_stories_job() from public, anon, authenticated;
grant execute on function private.release_due_stories_job() to service_role;
revoke all on function public.release_due_stories() from public, anon, authenticated;
grant execute on function public.release_due_stories() to authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron with schema pg_catalog;
      -- As Supabase documents for enabling pg_cron.
      grant usage on schema cron to postgres;
      grant all privileges on all tables in schema cron to postgres;
      -- cron.schedule with a name replaces an existing job of that name, so this is safe to re-run.
      execute $job$ select cron.schedule('chronicle-release-due-stories', '* * * * *', 'select private.release_due_stories_job()') $job$;
      -- pg_cron keeps a row per run forever (about 1,440 a day here): keep one week of run history.
      execute $job$ select cron.schedule('chronicle-prune-cron-history', '17 10 * * *',
        $q$delete from cron.job_run_details where end_time < now() - interval '7 days'$q$) $job$;
    exception when insufficient_privilege or undefined_file or object_not_in_prerequisite_state then
      -- Only where the extension cannot be created by this role (a plain local PostgreSQL): the
      -- hosted project allows it. Check afterwards with: select jobname, schedule from cron.job;
      raise notice 'pg_cron could not be enabled (%): stories are released when a member opens Chronicle.', sqlerrm;
    end;
  else
    raise notice 'pg_cron is not available here: stories are released when a member opens Chronicle.';
  end if;
end $$;

-------------------------------------------------------------------------------
-- 2-4. Daily scheduling
-------------------------------------------------------------------------------
-- A local date and "HH:MM" in the campaign's time zone, as an exact instant.
create or replace function private.gazette_instant(p_date date, p_time text)
returns timestamptz language sql stable set search_path = ''
as $$
  select ((p_date::text || ' ' || p_time)::timestamp) at time zone
         coalesce((select s.timezone from public.campaign_settings s limit 1), 'UTC');
$$;

-- Schedules approved, unprinted stories one per morning, in the given order, from p_start (a date
-- in the campaign's zone) at p_time (default: the Gazette's morning time). Mornings that already
-- have a story, and mornings whose time has passed, are skipped.
create or replace function public.news_schedule_daily(p_articles uuid[], p_start date, p_time text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_time text;
  v_tz text;
  v_taken date[];
  v_day date;
  v_at timestamptz;
  v_id uuid;
  v_art public.articles;
  v_out jsonb := '[]'::jsonb;
begin
  perform private.require_dm();
  if private.request_client() <> 'web' then
    perform private.fail('FORBIDDEN', 'Only the DM, on the Chronicle website, can schedule Gazette stories.');
  end if;
  if coalesce(cardinality(p_articles), 0) not between 1 and 60 then
    perform private.fail('VALIDATION_FAILED', 'Choose between 1 and 60 stories.');
  end if;
  if (select count(distinct x) from unnest(p_articles) x) <> cardinality(p_articles) then
    perform private.fail('VALIDATION_FAILED', 'Each story can be chosen once.');
  end if;
  if p_start is null then perform private.fail('VALIDATION_FAILED', 'Choose the first morning.'); end if;
  select coalesce(p_time, s.gazette_time), coalesce(s.timezone, 'UTC') into v_time, v_tz from public.campaign_settings s limit 1;
  v_time := coalesce(v_time, '05:45');
  if v_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then perform private.fail('VALIDATION_FAILED', 'Give the time as HH:MM.'); end if;
  -- One scheduler at a time, so two tabs cannot both take the same morning.
  perform pg_advisory_xact_lock(hashtextextended('gazette-daily', 0));
  foreach v_id in array p_articles loop
    select * into v_art from public.articles where id = v_id and type::text = 'news' for update;
    if not found then perform private.fail('NOT_FOUND', 'No such Gazette story.'); end if;
    if v_art.status = 'published' then
      perform private.fail('CONFLICT', format('"%s" is already printed.', left(v_art.title, 80)));
    end if;
    if not exists (select 1 from public.news_stories s where s.article_id = v_id and s.review_state = 'approved') then
      perform private.fail('FORBIDDEN', format('Approve "%s" before scheduling it.', left(v_art.title, 80)));
    end if;
  end loop;
  -- Mornings already used by other stories, scheduled or printed.
  select coalesce(array_agg(distinct (coalesce(a.publish_at, a.published_at) at time zone v_tz)::date), '{}') into v_taken
  from public.articles a
  where a.type::text = 'news' and a.id <> all (p_articles)
    and (a.publish_at is not null or (a.status = 'published' and a.published_at is not null));
  v_day := p_start;
  foreach v_id in array p_articles loop
    loop
      v_at := ((v_day::text || ' ' || v_time)::timestamp) at time zone v_tz;
      exit when v_at > now() and not (v_day = any (v_taken));
      v_day := v_day + 1;
    end loop;
    update public.articles set publish_at = v_at where id = v_id;
    v_taken := v_taken || v_day;
    v_out := v_out || jsonb_build_array(jsonb_build_object('article_id', v_id, 'publish_at', v_at, 'date', v_day));
    v_day := v_day + 1;
  end loop;
  return v_out;
end;
$$;

-- Puts already scheduled stories in a new order: the same set of times, assigned in this order.
create or replace function public.news_reorder_schedule(p_articles uuid[])
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_times timestamptz[];
  v_n integer;
  i integer;
begin
  perform private.require_dm();
  if private.request_client() <> 'web' then
    perform private.fail('FORBIDDEN', 'Only the DM, on the Chronicle website, can schedule Gazette stories.');
  end if;
  v_n := coalesce(cardinality(p_articles), 0);
  if v_n < 2 or (select count(distinct x) from unnest(p_articles) x) <> v_n then
    perform private.fail('VALIDATION_FAILED', 'Choose at least two scheduled stories, each once.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('gazette-daily', 0));
  perform 1 from public.articles where id = any (p_articles) for update;
  select array_agg(a.publish_at order by a.publish_at) into v_times
  from public.articles a
  where a.id = any (p_articles) and a.type::text = 'news' and a.status = 'draft' and a.publish_at is not null and a.publish_at > now();
  if coalesce(cardinality(v_times), 0) <> v_n then
    perform private.fail('CONFLICT', 'Every story must still be scheduled and not yet printed. Reload and try again.');
  end if;
  for i in 1 .. v_n loop
    update public.articles set publish_at = v_times[i] where id = p_articles[i];
  end loop;
  return jsonb_build_object('reordered', v_n);
end;
$$;

revoke all on function private.gazette_instant(date, text) from public, anon, authenticated;
revoke all on function public.news_schedule_daily(uuid[], date, text), public.news_reorder_schedule(uuid[]) from public, anon, authenticated;
grant execute on function public.news_schedule_daily(uuid[], date, text), public.news_reorder_schedule(uuid[]) to authenticated;

-------------------------------------------------------------------------------
-- 5. A month of proposals at once
-------------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.schedule_news_proposals(jsonb)'::regprocedure) into v_def;
  if position('not between 1 and 20' in v_def) > 0 then
    v_def := replace(replace(v_def, 'not between 1 and 20', 'not between 1 and 40'), 'Choose between 1 and 20 proposals.', 'Choose between 1 and 40 proposals.');
    execute v_def;
  end if;
end $$;

notify pgrst, 'reload schema';
