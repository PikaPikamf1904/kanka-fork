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
  // History refuses TRUNCATE. On this disposable test database the table owner switches that trigger off
  // for the reset only, inside one transaction.
  await db(`begin; alter table public.inv_ledger disable trigger inv_ledger_no_truncate;
    truncate public.inv_ledger, public.inv_offers, public.inv_item_secrets, public.inv_items, public.inv_holders, public.inv_bundles, public.character_controllers cascade;
    alter table public.inv_ledger enable trigger inv_ledger_no_truncate; commit`);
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
  await dm.getByLabel('Name', { exact: true }).fill('potion heal');
  await dm.getByRole('button', { name: 'Potion of Healing', exact: true }).click();
  await expect(dm.getByText(/Creative Commons Attribution 4\.0/)).toBeVisible();
  await dm.getByLabel('How many').first().fill('2');
  await dm.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dm.getByRole('button', { name: /2 × Potion of Healing/ })).toBeVisible();

  await dm.getByText('Add an item').click();
  await dm.getByLabel('Name', { exact: true }).fill('Plain Iron Ring');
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
  await bundle.getByLabel('Name', { exact: true }).fill('Zz Lantern of the quarry');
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

test('equip, change coins, offer and accept, share out, wiki links, edit after a reveal, reverse, correct, loot notes', async ({ browser }) => {
  test.setTimeout(180_000);
  await db(`insert into public.articles (slug, type, title, summary, visibility, status, published_at)
            values ('zz-sunstone-lantern', 'item', 'Zz Sunstone Lantern', 'Synthetic.', 'players', 'published', now())
            on conflict (slug) do nothing`);
  const one = `Ashplayer ${Date.now() % 1_000_000}`;
  const two = `Birchplayer ${Date.now() % 1_000_000}`;
  const c1 = await browser.newContext();
  const p1 = await c1.newPage();
  await enrollAsPlayer(p1, one);
  const c2 = await browser.newContext();
  const p2 = await c2.newPage();
  await enrollAsPlayer(p2, two);
  for (const [slug, name] of [[ASH, one], [BIRCH, two]]) {
    await db(`insert into public.character_controllers (character_id, user_id)
              select a.id, m.user_id from public.articles a, public.campaign_members m where a.slug = $1 and m.display_name = $2`, [slug, name]);
  }

  const dmCtx = await browser.newContext();
  const dm = await dmCtx.newPage();
  await signInAsDm(dm);
  await dm.goto(`/treasury?c=${(await db<{ id: string }>('select id from public.articles where slug = $1', [ASH]))[0]!.id}`);
  await expect(dm.getByRole('tab', { name: 'Zz Ash' })).toHaveAttribute('aria-selected', 'true');
  await dm.getByRole('button', { name: 'Give coins (DM)' }).click();
  await dm.locator('#coins-grant-gp').fill('10');
  await dm.getByRole('button', { name: 'Do it' }).click();
  await expect(dm.getByLabel('Coins: 10 gp')).toBeVisible();

  const add = async (name: string, chip: string | null, secret?: { truth: string; prop: string }) => {
    await dm.getByText('Add an item').first().click();
    await dm.getByLabel('Name', { exact: true }).fill(name);
    if (chip) await dm.getByRole('button', { name: chip, exact: true }).click();
    if (secret) {
      await dm.getByRole('button', { name: /Add secret details/ }).click();
      await dm.getByLabel('True name').fill(secret.truth);
      await dm.getByLabel('Property 1').fill(secret.prop);
    }
    await dm.getByRole('button', { name: 'Add', exact: true }).click();
  };
  await add('sunstone', '📜 Zz Sunstone Lantern');
  await add('longsword', 'Longsword');
  await add('Dull Amulet', null, { truth: 'ZZAMULETTRUE', prop: 'Hums at night' });
  await expect(dm.getByRole('button', { name: /Dull Amulet.*Unidentified/ })).toBeVisible();

  // Reveal the name, then edit the description: the reveal must survive the edit.
  await dm.getByRole('button', { name: /Dull Amulet/ }).click();
  await dm.getByRole('button', { name: 'Reveal the name' }).click();
  const amulet = dm.getByRole('button', { name: /ZZAMULETTRUE.*Partly identified/ });
  await expect(amulet).toBeVisible();
  const amuletRow = dm.getByRole('listitem').filter({ has: amulet });
  await amuletRow.getByRole('button', { name: 'Edit' }).click();
  await expect(amuletRow.getByLabel('Name', { exact: true })).toHaveValue('ZZAMULETTRUE');
  await amuletRow.getByLabel('Description', { exact: true }).fill('Edited after the reveal.');
  await amuletRow.getByRole('button', { name: 'Save' }).click();
  await expect(dm.getByRole('button', { name: /ZZAMULETTRUE.*Partly identified/ })).toBeVisible();
  await expect(dm.getByText('Edited after the reveal.')).toBeVisible();

  // Correct: starts from the current quantity and refuses an empty field.
  await amuletRow.getByRole('button', { name: 'Correct' }).click();
  await expect(amuletRow.getByLabel('New quantity')).toHaveValue('1');
  await amuletRow.getByLabel('New quantity').fill('');
  await amuletRow.getByLabel('Reason').fill('Found a second one');
  await expect(amuletRow.getByRole('button', { name: 'Correct', exact: true }).last()).toBeDisabled();
  await amuletRow.getByLabel('New quantity').fill('2');
  await amuletRow.getByRole('button', { name: 'Correct', exact: true }).last().click();
  await expect(dm.getByRole('button', { name: /2 × ZZAMULETTRUE/ })).toBeVisible();

  // Player one: wiki link, equip, change coins, offer (withdraw once, then offer again).
  await p1.goto('/treasury');
  await p1.getByRole('button', { name: /Zz Sunstone Lantern/ }).click();
  await expect(p1.getByRole('link', { name: /Read about it in the wiki/ })).toHaveAttribute('href', '/wiki/zz-sunstone-lantern');
  await p1.getByRole('button', { name: /^Longsword/ }).click();
  await p1.getByRole('group', { name: 'Actions for Longsword' }).getByRole('button', { name: 'Equip' }).click();
  await expect(p1.getByRole('button', { name: /Longsword.*Equipped/ })).toBeVisible();
  await p1.getByRole('button', { name: 'Change coins' }).click();
  await p1.getByLabel('How many coins').fill('1');
  await p1.getByLabel('From').selectOption('gp');
  await p1.getByLabel('Into').selectOption('sp');
  await expect(p1.getByText('= 10 sp')).toBeVisible();
  await p1.getByRole('button', { name: 'Do it' }).click();
  await expect(p1.getByLabel('Coins: 9 gp, 10 sp')).toBeVisible();

  const offer = async () => {
    const open = p1.getByRole('group', { name: 'Actions for Longsword' });
    if (!(await open.isVisible())) await p1.getByRole('button', { name: /Longsword/ }).click();
    await open.getByRole('button', { name: 'Offer to…' }).click();
    await p1.getByLabel('Offer to').selectOption({ label: 'Zz Birch' });
    await p1.getByRole('button', { name: 'Offer', exact: true }).click();
    await expect(p1.getByRole('region', { name: 'Your offers' })).toContainText('Longsword');
  };
  await offer();
  await p1.getByRole('button', { name: 'Withdraw' }).click();
  await expect(p1.getByRole('region', { name: 'Your offers' })).toHaveCount(0);
  await offer();

  await p2.goto('/treasury');
  const waiting = p2.getByRole('region', { name: 'Offers waiting for you' });
  await expect(waiting).toContainText('Longsword');
  await waiting.getByRole('button', { name: 'Accept' }).click();
  await expect(p2.getByRole('button', { name: /^Longsword/ })).toBeVisible();

  // Share the stash between the two synthetic characters only.
  await p1.goto('/treasury');
  await p1.getByRole('button', { name: 'Spend or send' }).click();
  await p1.locator('#coins-send-gp').fill('4');
  await p1.getByLabel('Where to').selectOption({ label: 'The party stash' });
  await p1.getByRole('button', { name: 'Do it' }).click();
  await p1.getByRole('tab', { name: 'Party stash' }).click();
  await p1.getByRole('button', { name: 'Share out equally' }).click();
  for (const box of await p1.getByRole('group', { name: 'Share between' }).getByRole('checkbox').all()) {
    const label = await box.evaluate((e) => e.parentElement?.textContent ?? '');
    if (!label.includes('Zz ')) await box.uncheck();
  }
  await expect(p1.getByText(/Each gets 2 gp/)).toBeVisible();
  await p1.getByRole('button', { name: 'Do it' }).click();
  await expect(p1.getByLabel('Coins: no coins')).toBeVisible();
  await p1.getByRole('tab', { name: 'Zz Ash' }).click();
  await expect(p1.getByLabel('Coins: 7 gp, 10 sp')).toBeVisible();

  // DM: reverse the lantern grant from the history (with a reason).
  await dm.getByRole('tab', { name: 'History' }).click();
  const history = dm.getByRole('region', { name: 'History' });
  const grant = history.getByRole('listitem').filter({ hasText: 'Zz Sunstone Lantern given to Zz Ash by the DM' });
  await grant.getByRole('button', { name: 'Reverse…' }).click();
  await grant.getByLabel('Reason for the correction').fill('Given by mistake');
  await grant.getByRole('button', { name: 'Reverse' }).click();
  await expect(grant.getByText('Corrected')).toBeVisible();
  await p1.reload();
  await expect(p1.getByRole('button', { name: /Zz Sunstone Lantern/ })).toHaveCount(0);

  // Loot with a note; closing sends the leftovers to the stash. An unreleased bundle can be deleted.
  await dm.getByRole('tab', { name: /^Loot/ }).click();
  await dm.getByLabel('Bundle title').fill('Zz Mill loot');
  await dm.getByLabel('Note for the players (optional)').fill('Found under the mill wheel.');
  await dm.getByRole('button', { name: 'Create' }).click();
  const mill = dm.getByRole('region', { name: 'Zz Mill loot' });
  await mill.getByText('Add an item').click();
  await mill.getByLabel('Name', { exact: true }).fill('Zz Millstone chip');
  await mill.getByRole('button', { name: 'Add', exact: true }).click();
  await mill.getByRole('button', { name: 'Release to the players' }).click();
  await p1.goto('/treasury?c=loot');
  await expect(p1.getByText('Found under the mill wheel.')).toBeVisible();
  await mill.getByRole('button', { name: 'Close, leftovers to the stash' }).click();
  await expect(dm.getByRole('region', { name: 'Zz Mill loot' })).toHaveCount(0);
  await p1.getByRole('tab', { name: 'Party stash' }).click();
  await expect(p1.getByRole('button', { name: /Zz Millstone chip/ })).toBeVisible();

  await dm.getByLabel('Bundle title').fill('Zz Spare bundle');
  await dm.getByRole('button', { name: 'Create' }).click();
  dm.once('dialog', (d) => void d.accept());
  await dm.getByRole('region', { name: 'Zz Spare bundle' }).getByRole('button', { name: 'Delete' }).click();
  await expect(dm.getByRole('region', { name: 'Zz Spare bundle' })).toHaveCount(0);

  await db("delete from public.articles where slug = 'zz-sunstone-lantern'");
  await c1.close(); await c2.close(); await dmCtx.close();
});
