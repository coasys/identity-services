/**
 * An ID that this browser holds and the identity store does not know (a dev store that was reset): `/create` sends it
 * to `/me`, which shows one way out, the removal, and erases only on its button. The store is the network edge here:
 * it answers 404 with its `not-found` code for every log, as it does for an ID it never had.
 */
import { expect, type Page, test } from '@playwright/test';

import { shot } from './pages.ts';
import { SITE, startWorld, type World } from './servers.ts';

let world: World;
test.beforeEach(async ({ page, context }) => {
  world = await startWorld('dist-e2e');
  await context.addInitScript(() => window.localStorage.setItem('coasys-any-device', '1'));
  await page.route('**/v1/logs/*', (route) =>
    route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '{"error":"not-found"}' }),
  );
});
test.afterEach(async () => {
  await world.close();
});

/** Seals a stand-in for the master key, as `site.spec.ts` does: the pages only ask whether there is one. */
const holdAnId = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('coasys-master-key', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('master');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const transaction = open.result.transaction('master', 'readwrite');
          transaction.objectStore('master').put({ scid: 'gone' }, 'current');
          transaction.oncomplete = () => (open.result.close(), done());
        };
      }),
  );
const held = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((done) => {
        const open = indexedDB.open('coasys-master-key', 1);
        open.onsuccess = () => {
          const request = open.result.transaction('master').objectStore('master').count();
          request.onsuccess = () => (open.result.close(), done(request.result));
        };
      }),
  );

const title = 'Can’t find this ID';

/** Remove it, through the warning step. */
async function removeIt(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Remove it' }).click();
  await expect(page.getByRole('heading', { name: 'Remove this ID from this device?' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove it' }).click();
}

test('/me says the ID is only on this device, offers Try again, and removes it after a warning', async ({ page }) => {
  await page.goto(`${SITE}/how-it-works`);
  await holdAnId(page);
  await page.goto(`${SITE}/me`);
  await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('It’s still on this device. Try again in a few minutes.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'contact@coasys.org' })).toHaveAttribute('href', 'mailto:contact@coasys.org');
  await expect(page.locator('body')).not.toContainText(/server/i);
  await shot(page, '49d-me-unknown-id');
  await removeIt(page);
  await expect(page.getByRole('heading', { name: 'Removed from this phone' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create an ID' })).toBeVisible();
  expect(await held(page)).toBe(0);
});

test('opening /me#remove erases nothing until Remove it is pressed', async ({ page }) => {
  await page.goto(`${SITE}/how-it-works`);
  await holdAnId(page);
  await page.goto(`${SITE}/me#remove`);
  await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 20_000 });
  expect(await held(page)).toBe(1);
});

test('/create sends that ID to /me, offers no way into it, and the removal needs only the warning', async ({ page }) => {
  await page.goto(`${SITE}/how-it-works`);
  await holdAnId(page);
  await page.goto(`${SITE}/create`);
  await expect(page).toHaveURL(/\/me\/?$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('link', { name: 'Open it' })).toHaveCount(0);
  await removeIt(page);
  await expect(page.getByRole('heading', { name: 'Removed from this phone' })).toBeVisible({ timeout: 20_000 });
  expect(await held(page)).toBe(0);
});
