// The Treasury: the DM links a player to a character, gives coins and items (one with secrets),
// releases loot; the player sees only what is theirs to see, uses, claims and shares.
// Synthetic characters and items only.
import { expect, test } from '@playwright/test';
import { db } from './db.ts';
import { enrollAsPlayer, noHorizontalOverflow, recordApi, screenshot, signInAsDm } from './support.ts';

const ASH = 'zz-treasury-ash';
const BIRCH = 'zz-treasury-birch';
const SECRET = 'ZZSECRETRINGNAME';
const CURSE = 'ZZSECRETCURSE binds the wearer';
const NAME = `Treasurer ${Date.now() % 1_000_000}`;

async function clean() {
  await db('truncate public.inv_ledger, public.inv_offers, public.inv_item_secrets, public.inv_items, public.inv_holders, public.inv_bundles, public.character_controllers cascade');
  await db('delete from public.articles where slug = any($1)', [[ASH, BIRCH]]);
}
test.beforeEach(async () => {
  await clean();
  for (const [slug, title] of [[ASH, 'Zz Ash'], [BIRCH, 'Zz Birch']]) {
    await db(`insert into public.articles (slug, type, title, summary, visibility, status, published_at, is_party_member)
              values ($1, 'character', $2, 'Synthetic.', 'players', 'published', now(), true)`, [slug, title]);
  }
});
test.afterEach(clean);

test('DM grants, links and releases; the player uses, claims and shares, and never sees secrets', async ({ browser }) => {
  test.setTimeout(120_000);
  const playerCtx = await browser.newContext();
  const bodies = recordApi(playerCtx);
  const player = await playerCtx.newPage();
  await enrollAsPlayer(player, NAME);
  await player.goto('/treasury');
  await expect(player.getByRole('heading', { name: 'The Treasury', level: 1 })).toBeVisible();
  await expect(player.getByText(/ask the DM to link your account/)).toBeVisible();

  const dmCtx = await browser.newContext();
  const dm = await dmCtx.newPage();
  await signInAsDm(dm);
  await dm.goto('/treasury');
  await dm.getByText('Who manages which character').click();
  await dm.getByLabel(`${NAME} manages Zz Ash`).click();
  await expect(dm.getByLabel(`${NAME} manages Zz Ash`)).toBeChecked();

  // Coins and items for Ash.
  await dm.getByRole('tab', { name: 'Zz Ash' }).click();
  await dm.getByRole('button', { name: 'Give coins (DM)' }).click();
  await dm.locator('#coins-grant-gp').fill('25');
  await dm.getByRole('button', { name: 'Do it' }).click();
  await expect(dm.getByLabel('Coins: 25 gp')).toBeVisible();

  await dm.getByText('Add an item').click();
  await dm.getByLabel('Name').fill('potion heal');
  await dm.getByRole('button', { name: 'Potion of Healing', exact: true }).click();
  await expect(dm.getByText(/Creative Commons Attribution 4\.0/)).toBeVisible();
  await dm.getByLabel('How many').first().fill('2');
  await dm.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dm.getByRole('button', { name: /2 × Potion of Healing/ })).toBeVisible();

  await dm.getByText('Add an item').click();
  await dm.getByLabel('Name').fill('Plain Iron Ring');
  await dm.getByRole('button', { name: /Add secret details/ }).click();
  await dm.getByLabel('True name').fill(SECRET);
  await dm.getByLabel('Property 1').fill(CURSE);
  await dm.getByLabel('Curse').check();
  await dm.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dm.getByRole('button', { name: /Plain Iron Ring.*Unidentified/ })).toBeVisible();

  // Loot: created hidden, then released.
  await dm.getByRole('tab', { name: /^Loot/ }).click();
  await dm.getByLabel('Bundle title').fill('Zz Quarry storeroom');
  await dm.getByRole('button', { name: 'Create' }).click();
  const bundle = dm.getByRole('region', { name: 'Zz Quarry storeroom' });
  await expect(bundle.getByText('Not released')).toBeVisible();
  await bundle.getByText('Add an item').click();
  await bundle.getByLabel('Name').fill('Zz Lantern of the quarry');
  await bundle.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(bundle.getByText('Zz Lantern of the quarry')).toBeVisible();

  // Before release, the player sees no loot.
  await player.goto('/treasury?c=loot');
  await expect(player.getByText('No loot is waiting to be claimed.')).toBeVisible();
  await dm.getByRole('button', { name: 'Release to the players' }).click();
  await expect(bundle.getByText('Not released')).toHaveCount(0);

  // The player now manages Ash.
  await player.goto('/treasury');
  await expect(player.getByRole('tab', { name: 'Zz Ash' })).toHaveAttribute('aria-selected', 'true');
  await expect(player.getByLabel('Coins: 25 gp')).toBeVisible();
  await player.getByRole('button', { name: /2 × Potion of Healing/ }).click();
  await player.getByRole('button', { name: 'Use one' }).click();
  await expect(player.getByRole('button', { name: /^Potion of Healing/ })).toBeVisible();
  await player.getByRole('button', { name: /Plain Iron Ring/ }).click();
  await expect(player.getByText('Unidentified').first()).toBeVisible();

  await player.getByRole('button', { name: 'Spend or send' }).click();
  await player.locator('#coins-send-gp').fill('5');
  await player.getByLabel('Where to').selectOption({ label: 'The party stash' });
  await player.getByRole('button', { name: 'Do it' }).click();
  await expect(player.getByLabel('Coins: 20 gp')).toBeVisible();

  await player.getByRole('tab', { name: /^Loot/ }).click();
  await player.getByRole('button', { name: 'Claim for Zz Ash' }).click();
  const loot = player.getByRole('region', { name: 'Zz Quarry storeroom' });
  await expect(loot.getByText('Empty.')).toBeVisible();
  await expect(loot.getByText('Zz Lantern of the quarry')).toHaveCount(0);

  await player.getByRole('tab', { name: 'Party stash' }).click();
  await expect(player.getByLabel('Coins: 5 gp')).toBeVisible();

  await player.getByRole('tab', { name: 'History' }).click();
  const history = player.getByRole('region', { name: 'History' });
  await expect(history.getByText('Zz Lantern of the quarry claimed from Zz Quarry storeroom by Zz Ash')).toBeVisible();
  await expect(history.getByText('5 gp put in the party stash by Zz Ash')).toBeVisible();
  await expect(history.getByText(/Potion of Healing used by Zz Ash/)).toBeVisible();
  await screenshot(player, 'treasury-history');

  // Birch is read-only for this player.
  await player.getByRole('tab', { name: 'Zz Birch' }).click();
  await expect(player.getByRole('button', { name: 'Add an item' })).toHaveCount(0);
  await expect(player.getByText('Add an item')).toHaveCount(0);

  // The character page shows the belongings.
  await player.goto(`/wiki/${ASH}`);
  const belongings = player.getByRole('region', { name: 'Belongings' });
  await expect(belongings.getByText('20 gp')).toBeVisible();
  await expect(belongings.getByRole('link', { name: /Open in the Treasury/ })).toHaveAttribute('href', /\/treasury\?c=/);

  // Phone width.
  await player.setViewportSize({ width: 390, height: 844 });
  await player.goto('/treasury');
  await expect(player.getByLabel('Coins: 20 gp')).toBeVisible();
  await noHorizontalOverflow(player);
  await screenshot(player, 'treasury-phone');

  // The DM reveals the curse; the player then sees it, and the true name stays hidden.
  await dm.getByRole('tab', { name: 'Zz Ash' }).click();
  await dm.getByRole('button', { name: /Plain Iron Ring/ }).click();
  await dm.getByRole('button', { name: `Reveal: ${CURSE}` }).click();
  await expect(dm.getByRole('button', { name: /Plain Iron Ring.*Partly identified/ })).toBeVisible();
  await screenshot(dm, 'treasury-dm');
  await player.reload();
  await player.getByRole('button', { name: /Plain Iron Ring/ }).click();
  await expect(player.getByText(`Curse: ${CURSE}`)).toBeVisible();

  // Nothing the player's browser received contained the hidden name.
  const leaked = bodies.filter((b) => b.body.includes(SECRET));
  expect(leaked.map((b) => b.url)).toEqual([]);
  await playerCtx.close();
  await dmCtx.close();
});
