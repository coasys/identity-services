/**
 * "Add a bot" on `/me` of a phone, against a real identity-store and a real executor as the bot: the built site, the
 * link given by hand, the code of both sides, the key log, and the removal.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Ad4mClient } from '@coasys/ad4m';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import { buildSite, createIdentity, newPhone, shot } from './pages.ts';
import { startHost, startStore } from './programs.ts';
import { listen, PORTS, SITE, siteWithVouch, startCaptcha } from './servers.ts';

const { AD4M_IDENTITY_STORE, AD4M_EXECUTOR } = process.env;

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.skip(
  !AD4M_IDENTITY_STORE || !AD4M_EXECUTOR,
  'set AD4M_IDENTITY_STORE and AD4M_EXECUTOR to the binaries of an ad4m build',
);

let dir = '';
let store: Awaited<ReturnType<typeof startStore>>;
let node: Awaited<ReturnType<typeof startHost>>;
let bot: Ad4mClient;
let servers: http.Server[] = [];
let phone: BrowserContext;
let page: Page;
let scid = '';
const said: string[] = [];
const asked: string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  dir = mkdtempSync(path.join(tmpdir(), 'identity-site-bot-'));
  store = await startStore(AD4M_IDENTITY_STORE!, 4402, SITE);
  const dist = path.join(dir, 'dist');
  buildSite(dist, store);
  servers = [await startCaptcha(), await listen(PORTS.site, siteWithVouch(dist))];
  phone = await newPhone(browser);
  phone.on('console', (message) => said.push(message.text()));
  phone.on('request', (request) => asked.push(request.url(), request.postData() ?? ''));
  // Chromium on Linux has no share sheet; a phone does.
  await phone.addInitScript(() => {
    navigator.share = async (data) => void ((window as unknown as { shared: unknown }).shared = data);
  });
  page = await phone.newPage();
  await page.goto(`${SITE}/create`);
  await createIdentity(page);
  await page.goto(`${SITE}/me`);
  await expect(page.getByRole('heading', { name: 'Your devices' })).toBeVisible({ timeout: 20_000 });
  scid = (await page.locator('.identity').textContent())!.replaceAll(' ', '');
  // The bot's executor takes the links of this person only.
  node = await startHost(AD4M_EXECUTOR!, 4403, store, 'Bot', `did:scid:coasys:1:${scid}`);
  bot = new Ad4mClient(node.url, node.admin);
});

test.afterAll(async () => {
  bot?.close();
  await phone?.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await node?.stop();
  await store?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
const heading = (name: string) => expect(page.getByRole('heading', { name })).toBeVisible({ timeout: 20_000 });
/** The keys of the log at the store, as anyone reads them. */
const keys = async () => {
  const { events } = (await (await fetch(`${store.url}/v1/logs/${scid}?from=0`)).json()) as {
    events: { op: string; add?: { sign: string; kind?: string }[] }[];
  };
  return events.flatMap((event) => (event.op === 'add' ? event.add! : []));
};

async function makeLink(see: (name: string) => Promise<void> = async () => undefined): Promise<string> {
  await press('Add a bot');
  await see('bot-1-intro');
  await press('Make a link');
  await heading('Give this link to your bot');
  await see('bot-2-link');
  return page.getByLabel('Link for your bot').inputValue();
}

const links: string[] = [];

test('a cancelled link takes no bot', async () => {
  const link = await makeLink();
  links.push(link);
  await press('Cancel');
  await heading('Cancelled');
  await shot(page, 'bot-cancelled');
  await expect
    .poll(async () => (await bot.identity.claimOffer(link, 'Data').catch((e: Error) => e.message)) as unknown)
    .toMatch(/cancelled|gone|410|closed/);
  await press('Back');
  await heading('Your devices');
  expect((await keys()).filter((key) => key.kind === 'bot')).toEqual([]);
});

test('the person adds the bot after comparing the code', async () => {
  const link = await makeLink((name) => shot(page, name));
  links.push(link);
  await press('Share link');
  expect(await page.evaluate(() => (window as unknown as { shared: unknown }).shared)).toEqual({ text: link });
  const claimed = await bot.identity.claimOffer(link, 'Data');
  expect(claimed.kind).toBe('bot');
  await heading('Is this your bot’s code?');
  await expect(page.locator('.match')).toHaveText(claimed.matchCode);
  await shot(page, 'bot-3-code');
  // One link, one answer.
  await expect(bot.identity.claimOffer(link, 'Second')).rejects.toThrow();
  await press('Add');
  await heading('Bot added');
  await shot(page, 'bot-4-added');
  await expect
    .poll(() => bot.identity.joinStatus(claimed.offerId), { timeout: 20_000 })
    .toMatchObject({ state: 'spent', keyId: expect.any(String) });
  // The bot asked for the master key as well: it got a bot's key and nothing else.
  const me = (await bot.agent.me()).did.replace('did:key:', '');
  expect((await keys()).find((key) => key.sign === me)).toMatchObject({ kind: 'bot' });
  await press('My ID');
  await expect(page.locator('button.item', { hasText: 'Data' })).toContainText('Your bot');
  await shot(page, 'bot-5-list');
});

test('the person removes the bot', async () => {
  await page.locator('button.item', { hasText: 'Data' }).click();
  await shot(page, 'bot-6-remove');
  await press('Remove it');
  await expect(page.getByText('Data was removed.')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('button.item', { hasText: 'Data' })).toHaveCount(0);
});

test('the links are in no address, no request and no console', async () => {
  expect(links).toHaveLength(2);
  const { urls, kept } = await page.evaluate(() => ({
    urls: [location.href, document.referrer, ...performance.getEntries().map((entry) => entry.name)],
    kept: JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  }));
  for (const link of links) {
    const secret = link.split('#')[1];
    expect(secret).toMatch(/^coasys:offer:1:/);
    for (const text of [...said, ...asked, ...urls, kept]) expect(text).not.toContain(secret);
  }
});
