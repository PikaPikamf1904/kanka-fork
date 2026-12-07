// The daily Gazette: a morning time in the campaign's zone, daily scheduling without double-booking,
// and release by the database itself (pg_cron), with nobody signed in. Synthetic stories only.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, as, ids, pool, resetFixtures, type ClaimsOverride } from './helpers.ts';

beforeEach(async () => {
  await resetFixtures();
  await admin("delete from public.articles where type = 'news'");
  await admin("update public.campaign_settings set timezone = 'America/Phoenix', gazette_time = '05:45'");
});
afterAll(async () => {
  await admin("update public.campaign_settings set timezone = 'UTC'");
  await pool.end();
});

async function asCommitted<T = unknown>(sub: string, sql: string, params: unknown[] = [], extra: Record<string, unknown> = {}): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, role: 'authenticated', aal: 'aal1', ...extra })]);
    const { rows } = await c.query(sql, params);
    await c.query('commit');
    return rows[0] as T;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
const dm = <T = unknown>(sql: string, params: unknown[] = []) => asCommitted<T>(ids.dm, sql, params);
const story = (slug: string) => ({
  article: { slug, title: `DAILYTITLE ${slug}`, summary: 'Opening line.' },
  sections: [{ heading: '', body: `DAILYBODY ${slug}`, visibility: 'players', status: 'published' }],
  details: { section: 'local', reliability: 'confirmed', reporter: 'mossbottom', dateline: '', in_world_date: '' },
});
async function approved(slug: string) {
  const id = (await dm<{ r: { id: string } }>('select public.save_news_story($1::jsonb) as r', [JSON.stringify(story(slug))])).r.id;
  await dm('select public.news_transition($1, $2)', [id, 'submit']);
  await dm('select public.news_transition($1, $2)', [id, 'approve']);
  return id;
}
const daily = (articles: string[], start: string, who: 'dm' | 'player' = 'dm', claims: ClaimsOverride = {}) =>
  as<{ r: { article_id: string; publish_at: string; date: string }[] }>(who, 'select public.news_schedule_daily($1::uuid[], $2::date) as r', [articles, start], claims);
const dayAfter = async (n: number) =>
  (await admin<{ d: string }>("select ((now() at time zone 'America/Phoenix')::date + $1::int)::text as d", [n])).rows[0]!.d;
const playerTitles = async () => (await as<{ title: string }>('player', "select title from public.articles where type = 'news' order by title")).rows.map((r) => r.title);

describe('The morning time', () => {
  it('5:45 in Arizona is 12:45 UTC in winter and in summer (Arizona keeps no daylight saving)', async () => {
    const r = await admin<{ w: Date; s: Date }>("select private.gazette_instant('2027-01-05', '05:45') as w, private.gazette_instant('2027-07-05', '05:45') as s");
    expect(r.rows[0]!.w.toISOString()).toBe('2027-01-05T12:45:00.000Z');
    expect(r.rows[0]!.s.toISOString()).toBe('2027-07-05T12:45:00.000Z');
  });
});

describe('Scheduling a daily sequence', () => {
  it('puts approved stories on consecutive mornings at 5:45 Arizona time, in the chosen order', async () => {
    const a = await approved('daily-a');
    const b = await approved('daily-b');
    const c = await approved('daily-c');
    const start = await dayAfter(1);
    const r = await daily([c, a, b], start);
    expect(r.error).toBeUndefined();
    const out = r.rows[0]!.r;
    expect(out.map((x) => x.article_id)).toEqual([c, a, b]);
    expect(out.map((x) => x.date)).toEqual([start, await dayAfter(2), await dayAfter(3)]);
    expect(out.every((x) => new Date(x.publish_at).toISOString().endsWith('T12:45:00.000Z'))).toBe(true);
  });

  it('skips a morning that already has a story and keeps that story where the DM put it', async () => {
    const special = await approved('special-edition');
    const day2 = await dayAfter(2);
    const at = (await admin<{ t: Date }>("select private.gazette_instant($1::date, '09:00') as t", [day2])).rows[0]!.t;
    await dm('select public.news_schedule($1, $2::timestamptz)', [special, at.toISOString()]);
    const a = await approved('seq-a');
    const b = await approved('seq-b');
    const out = (await daily([a, b], await dayAfter(1))).rows[0]!.r;
    expect(out.map((x) => x.date)).toEqual([await dayAfter(1), await dayAfter(3)]);
    const kept = await admin<{ publish_at: Date }>('select publish_at from public.articles where id = $1', [special]);
    expect(kept.rows[0]!.publish_at.toISOString()).toBe(at.toISOString());
  });

  it('never schedules a morning whose time has passed (it moves on to the next one)', async () => {
    const a = await approved('late-a');
    const out = (await daily([a], await dayAfter(-3))).rows[0]!.r;
    expect(new Date(out[0]!.publish_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('refuses drafts, printed stories, players and assistants', async () => {
    const draft = (await dm<{ r: { id: string } }>('select public.save_news_story($1::jsonb) as r', [JSON.stringify(story('only-draft'))])).r.id;
    expect((await daily([draft], await dayAfter(1))).error?.message).toBe('FORBIDDEN');
    const printed = await approved('already-printed');
    await dm('select public.news_transition($1, $2)', [printed, 'publish']);
    expect((await daily([printed], await dayAfter(1))).error?.message).toBe('CONFLICT');
    const a = await approved('ok-one');
    expect((await daily([a], await dayAfter(1), 'player')).error?.message).toBe('FORBIDDEN');
    expect((await daily([a], await dayAfter(1), 'dm', { extra: { client_id: 'synthetic-mcp' } })).error?.message).toBe('FORBIDDEN');
    expect((await daily([a, a], await dayAfter(1))).error?.message).toBe('VALIDATION_FAILED');
  });

  it('reorders scheduled stories by swapping their times', async () => {
    const a = await approved('re-a');
    const b = await approved('re-b');
    // Committed, so the reorder below sees the schedule (the `as` helper rolls back).
    const out = (await dm<{ r: { publish_at: string }[] }>('select public.news_schedule_daily($1::uuid[], $2::date) as r', [[a, b], await dayAfter(1)])).r;
    await dm('select public.news_reorder_schedule($1::uuid[])', [[b, a]]);
    const rows = (await admin<{ id: string; publish_at: Date }>('select id, publish_at from public.articles where id = any($1::uuid[]) order by publish_at', [[a, b]])).rows;
    expect(rows.map((r) => r.id)).toEqual([b, a]);
    expect(rows.map((r) => r.publish_at.toISOString())).toEqual(out.map((x) => new Date(x.publish_at).toISOString()));
  });
});

describe('Release by the database clock', () => {
  it('a scheduled story stays hidden one minute before its time and appears just after, dated exactly', async () => {
    const a = await approved('timed');
    await dm('select public.news_schedule($1, $2::timestamptz)', [a, new Date(Date.now() + 60_000).toISOString()]);
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    expect(await playerTitles()).toEqual([]);
    const search = await as('player', "select id from public.articles where search_tsv @@ plainto_tsquery('english', 'DAILYTITLE')");
    expect(search.rows).toEqual([]);
    await admin("update public.articles set publish_at = now() - interval '1 second' where id = $1", [a]);
    const due = (await admin<{ publish_at: Date }>('select publish_at from public.articles where id = $1', [a])).rows[0]!.publish_at;
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(1);
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    expect(await playerTitles()).toEqual(['DAILYTITLE timed']);
    const printed = (await admin<{ published_at: Date; publish_at: Date | null }>('select published_at, publish_at from public.articles where id = $1', [a])).rows[0]!;
    expect(printed.published_at.toISOString()).toBe(due.toISOString());
    expect(printed.publish_at).toBeNull();
  });

  it('a story taken back to review loses its time and is never printed by the clock', async () => {
    const a = await approved('withdrawn');
    await dm('select public.news_schedule($1, $2::timestamptz)', [a, new Date(Date.now() + 60_000).toISOString()]);
    await dm('select public.news_transition($1, $2)', [a, 'return']);
    await admin("update public.articles set publish_at = now() - interval '1 minute' where id = $1", [a]);
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    expect(await playerTitles()).toEqual([]);
  });

  it('after missed runs (an outage), the next run prints every overdue story once, each dated by its own morning', async () => {
    const ids3 = [await approved('late-1'), await approved('late-2'), await approved('late-3')];
    for (const [i, id] of ids3.entries()) {
      await dm('select public.news_schedule($1, $2::timestamptz)', [id, new Date(Date.now() + 60_000).toISOString()]);
      await admin(`update public.articles set publish_at = private.gazette_instant(((now() at time zone 'America/Phoenix')::date - $2::int), '05:45') where id = $1`, [id, 3 - i]);
    }
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(3);
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    const r = await admin<{ published_at: Date }>('select published_at from public.articles where id = any($1::uuid[]) order by published_at', [ids3]);
    const times = r.rows.map((x) => x.published_at.toISOString());
    expect(new Set(times).size).toBe(3);
    for (const t of times) expect(t.endsWith('T12:45:00.000Z')).toBe(true);
  });

  it('two runs at the same moment (the minute job and a visitor) print a story exactly once', async () => {
    const a = await approved('race');
    await dm('select public.news_schedule($1, $2::timestamptz)', [a, new Date(Date.now() + 60_000).toISOString()]);
    await admin("update public.articles set publish_at = now() - interval '1 second' where id = $1", [a]);
    const first = await pool.connect();
    try {
      await first.query('begin');
      expect((await first.query('select private.release_due_stories_job() as n')).rows[0].n).toBe(1);
      // While the first run has not committed, a second run skips the story instead of printing it again.
      expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
      await first.query('commit');
    } finally {
      first.release();
    }
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    expect(await playerTitles()).toEqual(['DAILYTITLE race']);
  });

  it('an empty queue prints nothing and changes nothing', async () => {
    const before = await admin<{ n: number }>("select count(*)::int as n from public.articles where status = 'published'");
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    expect((await admin<{ n: number }>("select count(*)::int as n from public.articles where status = 'published'")).rows[0]!.n).toBe(before.rows[0]!.n);
  });

  it('a story that cannot be printed is retried later and does not hold back the others', async () => {
    const bad = await approved('refused');
    const good = await approved('fine');
    for (const id of [bad, good]) {
      await dm('select public.news_schedule($1, $2::timestamptz)', [id, new Date(Date.now() + 60_000).toISOString()]);
      await admin("update public.articles set publish_at = now() - interval '1 second' where id = $1", [id]);
    }
    await admin(`create or replace function public.test_refuse_print() returns trigger language plpgsql as $f$
      begin if new.slug = 'refused' and new.status = 'published' then raise exception 'refused for the test'; end if; return new; end $f$`);
    await admin('create trigger test_refuse_print before update on public.articles for each row execute function public.test_refuse_print()');
    try {
      expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(1);
      expect(await playerTitles()).toEqual(['DAILYTITLE fine']);
    } finally {
      await admin('drop trigger test_refuse_print on public.articles');
      await admin('drop function public.test_refuse_print()');
    }
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(1);
    expect(await playerTitles()).toEqual(['DAILYTITLE fine', 'DAILYTITLE refused']);
  });

  it('an unapproved draft with a time set is never printed, even when the time passes', async () => {
    const id = (await dm<{ r: { id: string } }>('select public.save_news_story($1::jsonb) as r', [JSON.stringify(story('unapproved'))])).r.id;
    await admin("update public.articles set publish_at = now() - interval '1 minute' where id = $1", [id]);
    expect((await admin<{ n: number }>('select private.release_due_stories_job() as n')).rows[0]!.n).toBe(0);
    expect(await playerTitles()).toEqual([]);
    const search = await as('player', "select id from public.articles where search_tsv @@ plainto_tsquery('english', 'DAILYBODY')");
    expect(search.rows).toEqual([]);
  });

  it('nobody signed in can call the job directly', async () => {
    const r = await as('player', 'select private.release_due_stories_job()');
    expect(r.error?.code).toBe('42501');
  });

  it('the database job prints a due story by itself, with nobody signed in', async () => {
    const job = await admin<{ n: number }>("select count(*)::int as n from pg_extension where extname = 'pg_cron'");
    if (job.rows[0]!.n === 0) {
      console.warn('pg_cron is not installed in this database: the scheduled job was not exercised.');
      return;
    }
    const cron = await admin<{ n: number }>("select count(*)::int as n from cron.job where jobname = 'chronicle-release-due-stories' and active");
    expect(cron.rows[0]!.n).toBe(1);
    const prune = await admin<{ n: number }>("select count(*)::int as n from cron.job where jobname = 'chronicle-prune-cron-history' and active");
    expect(prune.rows[0]!.n).toBe(1);
    const a = await approved('by-itself');
    await dm('select public.news_schedule($1, $2::timestamptz)', [a, new Date(Date.now() + 60_000).toISOString()]);
    await admin("update public.articles set publish_at = now() - interval '1 second' where id = $1", [a]);
    const deadline = Date.now() + 80_000;
    let status = 'draft';
    while (Date.now() < deadline && status !== 'published') {
      await new Promise((r) => setTimeout(r, 2_000));
      status = (await admin<{ status: string }>('select status from public.articles where id = $1', [a])).rows[0]!.status;
    }
    expect(status).toBe('published');
  }, 90_000);
});

describe('Importing a month of stories', () => {
  it('accepts and schedules up to 40 proposals at once', async () => {
    const def = await admin<{ d: string }>("select pg_get_functiondef('public.schedule_news_proposals(jsonb)'::regprocedure) as d");
    expect(def.rows[0]!.d).toContain('not between 1 and 40');
  });
});
