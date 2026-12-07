// The daily Gazette: the DM fills the mornings from imported stories, reorders and unschedules; the DM
// desk warns when the queue is short; players see nothing until the database prints a story, then a
// "New edition" mark on the home page. Synthetic stories only.
import { expect, test } from '@playwright/test';
import { db } from './db.ts';
import { enrollAsPlayer, noHorizontalOverflow, recordApi, screenshot, signInAsDm } from './support.ts';

const tag = Date.now().toString(36);
const T = [`Daily Goats ${tag}`, `Daily Bells ${tag}`, `Daily Ferry ${tag}`];

test.beforeEach(async () => {
  await db('delete from public.news_proposals');
  // Local seed only: start from an empty queue so the counts below are exact.
  await db("update public.articles set publish_at = null where type = 'news' and status = 'draft'");
  for (const title of T) {
    await db(`insert into public.news_proposals (title, subtitle, body, section, reliability, reporter, warnings)
              values ($1, 'A deck', $2, 'local', 'rumor', 'mossbottom', array['DM note: ZZDAILYPRIVATE'])`, [title, `DAILYE2E text of ${title}.`]);
  }
});
test.afterEach(async () => {
  await db('delete from public.news_proposals');
  await db("delete from public.articles where type = 'news' and title like 'Daily % ' || $1", [tag]);
});

test('fill the mornings, reorder, unschedule and reschedule; players see a story only once printed', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await db("update public.campaign_settings set timezone = 'America/Phoenix', gazette_time = '05:45'");
  await signInAsDm(page);
  await page.goto('/dm');
  await expect(page.getByTestId('gazette-queue-alert')).toContainText('nothing scheduled');

  await page.goto('/dm/news');
  const panel = page.locator('#proposals');
  await expect(panel.getByTestId('news-proposal')).toHaveCount(3);
  await expect(panel.getByText('DM note: ZZDAILYPRIVATE').first()).toBeVisible();
  await panel.getByRole('button', { name: 'Choose all' }).click();
  for (const t of T) await panel.getByTestId('news-proposal').filter({ hasText: t }).getByRole('button', { name: 'Read it' }).click();
  await panel.getByRole('button', { name: 'Schedule one per morning' }).click();
  const times: string[] = [];
  for (const t of T) {
    const row = panel.getByTestId('news-proposal').filter({ hasText: t });
    await expect(row.getByLabel('What happens')).toHaveValue('schedule');
    times.push(await row.getByLabel(/Release on/).inputValue());
  }
  expect(times.every((v) => v.endsWith('T05:45'))).toBe(true);
  const days = times.map((v) => Date.parse(`${v.slice(0, 10)}T00:00:00Z`));
  expect(days[1]! - days[0]!).toBe(86_400_000);
  expect(days[2]! - days[1]!).toBe(86_400_000);
  await panel.getByLabel(/I have read these 3 stories in full/).check();
  await panel.getByRole('button', { name: /^Accept, approve and schedule/ }).click();

  const queue = page.getByRole('region', { name: 'Daily editions' });
  await expect(queue.getByTestId('queue-summary')).toContainText('3 stories scheduled');
  await expect(queue.getByText('Only 3 stories are left in the queue.')).toBeVisible();
  await expect(queue.getByTestId('queue-story')).toHaveText([new RegExp(T[0]!), new RegExp(T[1]!), new RegExp(T[2]!)]);

  // Reorder: the first story moves to the second morning; the mornings stay.
  await queue.getByRole('button', { name: `Move “${T[0]}” later` }).click();
  await expect(queue.getByTestId('queue-story')).toHaveText([new RegExp(T[1]!), new RegExp(T[0]!), new RegExp(T[2]!)]);

  // Unschedule the last one; it stays approved and can be put back on the next free morning.
  page.once('dialog', (d) => void d.accept());
  await queue.getByTestId('queue-story').filter({ hasText: T[2]! }).getByRole('button', { name: 'Unschedule' }).click();
  await expect(queue.getByTestId('queue-summary')).toContainText('2 stories scheduled');
  await expect(queue.getByTestId('queue-summary')).toContainText('1 approved without a date');
  await queue.getByLabel(`Schedule “${T[2]}”`).check();
  await queue.getByRole('button', { name: /^Schedule 1 from/ }).click();
  await expect(queue.getByTestId('queue-summary')).toContainText('3 stories scheduled');
  await screenshot(page, 'gazette-daily-queue');
  const rows = await db<{ title: string; local: string }>(
    `select title, to_char(publish_at at time zone 'America/Phoenix', 'YYYY-MM-DD HH24:MI') as local from public.articles
     where type = 'news' and title like 'Daily % ' || $1 order by publish_at`, [tag]);
  expect(rows.map((r) => r.title)).toEqual([T[1], T[0], T[2]]);
  expect(rows.every((r) => r.local.endsWith('05:45'))).toBe(true);
  expect(new Set(rows.map((r) => r.local.slice(0, 10))).size).toBe(3);

  await page.setViewportSize({ width: 390, height: 844 });
  await noHorizontalOverflow(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  // A player sees none of it, in the Gazette or in search.
  const ctx = await browser.newContext();
  const bodies = recordApi(ctx);
  const player = await ctx.newPage();
  await enrollAsPlayer(player, `Reader ${tag}`);
  await player.goto('/news');
  for (const t of T) await expect(player.getByRole('link', { name: t })).toHaveCount(0);
  await player.goto(`/search?q=${encodeURIComponent(`Daily Goats ${tag}`)}`);
  await expect(player.locator('main#main')).toBeVisible();
  await player.waitForLoadState('networkidle');
  // (The player's own "Recent searches" chip repeats the query; the results list must not.)
  await expect(player.locator('.search-results').getByText(T[0]!)).toHaveCount(0);
  // Make this browser's previous visit three hours ago, so anything printed since is new.
  await player.goto('/');
  await player.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('chronicle-visits:')) {
      localStorage.setItem(k, JSON.stringify({ current: new Date(Date.now() - 3 * 3_600_000).toISOString(), previous: null }));
    }
  });

  // The morning comes: the database job prints the first story (as pg_cron would, with nobody signed in).
  // (Local seed only: age the sample stories, so a freshly seeded stack cannot outrank this one.)
  await db("update public.articles set published_at = published_at - interval '2 days' where type = 'news' and status = 'published' and published_at > now() - interval '1 day'");
  await db("update public.articles set publish_at = now() - interval '1 minute' where type = 'news' and title = $1", [T[1]]);
  await db('select private.release_due_stories_job()');
  await player.goto('/');
  const card = player.getByRole('region', { name: /Goblin Gazette/ });
  await expect(card.getByRole('link', { name: T[1]! })).toBeVisible();
  await expect(card.getByText('New edition')).toBeVisible();
  await expect(player.getByText(T[0]!)).toHaveCount(0);
  await expect(player.getByText('ZZDAILYPRIVATE')).toHaveCount(0);
  await screenshot(player, 'gazette-new-edition-home');
  // Nothing the player's browser received held an unprinted headline or the DM note.
  const leaked = bodies.filter((b) => b.body.includes('ZZDAILYPRIVATE') || b.body.includes(T[0]!) || b.body.includes(T[2]!));
  expect(leaked.map((b) => b.url)).toEqual([]);
  await ctx.close();
});
