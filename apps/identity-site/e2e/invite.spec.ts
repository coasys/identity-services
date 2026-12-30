import { expect, test } from '@playwright/test';

import { newPhone, shot } from './pages.ts';
import { SITE, startWorld, type World } from './servers.ts';

/** The states of `/invite` that need no executor: a browser with no key, and a link that names no host. */
let world: World;
test.beforeEach(async () => {
  world = await startWorld('dist-e2e');
});
test.afterEach(async () => {
  await world.close();
});

const LINK = '/invite#host=https%3A%2F%2Fgarden.example&secret=s3cret-test-value';

test('a phone with no ID is sent to create one, and the fragment is gone from the address at once', async ({
  browser,
}) => {
  const phone = await newPhone(browser);
  const page = await phone.newPage();
  await page.goto(`${SITE}${LINK}`);
  await expect(page.getByRole('heading', { name: 'Create your ID first' })).toBeVisible();
  expect(page.url()).toBe(`${SITE}/invite/`);
  expect(await page.evaluate(() => window.location.hash)).toBe('');
  expect(await page.locator('body').textContent()).not.toContain('s3cret-test-value');
  await expect(page.getByRole('link', { name: 'Create my ID' })).toHaveAttribute('href', '/create');
  await expect(page.getByRole('link', { name: 'Restore my ID' })).toHaveAttribute('href', '/restore');
  // Another app can take the app's scheme: nothing on the page leads the secret there.
  const hrefs = await page.locator('a').evaluateAll((all) => all.map((a) => a.getAttribute('href') ?? ''));
  expect(hrefs.filter((href) => href.startsWith('org.coasys.id.e2e:') || href.includes('s3cret'))).toEqual([]);
  await expect(page.getByText('This invite is private.')).toBeVisible();
  await shot(page, '40-invite-create-first');
  await page.getByRole('button', { name: 'Show QR code' }).click();
  await expect(page.locator('img.qr')).toBeVisible();
  await shot(page, '40a-invite-private-code');
  await phone.close();
});

test('an invite with no secret opens in the app, with the host and nothing else', async ({ browser }) => {
  const phone = await newPhone(browser);
  const page = await phone.newPage();
  await page.goto(`${SITE}/invite#host=garden.example&note=s3cret`);
  await expect(page.getByRole('link', { name: 'Open the Coasys ID app' })).toHaveAttribute(
    'href',
    'org.coasys.id.e2e://invite#host=https%3A%2F%2Fgarden.example',
  );
  await phone.close();
});

test('the scan page hands no text to the app that is no browser’s code', async ({ browser }) => {
  const phone = await newPhone(browser);
  const page = await phone.newPage();
  await page.goto(`${SITE}/d#coasys:offer:1:s3cret`);
  await expect(page.getByRole('link', { name: 'Open the Coasys ID app' })).toHaveAttribute('href', 'org.coasys.id.e2e://');
  await phone.close();
});

test('a computer with no ID shows the QR code of the whole link, and the link nowhere as text', async ({ page }) => {
  await page.goto(`${SITE}${LINK}`);
  await expect(page.getByRole('heading', { name: 'Open this on your phone' })).toBeVisible();
  expect(page.url()).toBe(`${SITE}/invite/`);
  const qr = page.locator('img.qr');
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(qr).toHaveAttribute('alt', 'QR code of the invite link');
  const text = (await page.locator('body').textContent())!;
  expect(text).not.toContain('s3cret-test-value');
  expect(text).not.toContain('garden.example');
  await expect(page.getByRole('button')).toHaveCount(0);
  await shot(page, '41-invite-open-on-phone');
});

test('a link that names no host says so', async ({ page }) => {
  await page.goto(`${SITE}/invite#secret=only`);
  await expect(page.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
  expect(page.url()).toBe(`${SITE}/invite/`);
  await shot(page, '42-invite-no-host');
});

test('a second link in the same tab is read like the first', async ({ page }) => {
  await page.goto(`${SITE}/invite#secret=only`);
  await expect(page.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
  await page.evaluate(() => (window.location.hash = '#host=garden.example'));
  await expect(page.getByRole('heading', { name: 'Open this on your phone' })).toBeVisible();
  expect(page.url()).toBe(`${SITE}/invite/`);
});

test('every spelling of /invite is a page of its own, with no referrer and nothing stored', async ({ request }) => {
  for (const path of ['/invite', '/invite/', '/invite/index.html']) {
    const response = await request.get(`${SITE}${path}`);
    expect(response.status(), path).toBe(200);
    const headers = response.headers();
    expect(headers['referrer-policy'], path).toBe('no-referrer');
    expect(headers['cache-control'], path).toContain('no-store');
    expect(headers['x-frame-options'], path).toBe('DENY');
    expect(headers['content-security-policy'], path).toContain("frame-ancestors 'none'");
  }
});
