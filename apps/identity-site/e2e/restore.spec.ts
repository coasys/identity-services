/**
 * Entering a recovery phrase on a phone, in the built site: the twelve fields, the words to tap and what the page says
 * when it does not work. The store is answered by the test, so this needs no program of ad4m and runs in all three
 * browsers. Each phrase is made here from random bytes and is nobody's.
 */
import { randomBytes } from 'node:crypto';

import { masterWords } from '@coasys/identity-wasm';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import { loadWasm } from '../tests/wasm.ts';
import { newPhone, shot } from './pages.ts';
import { SITE, startWorld, type World } from './servers.ts';

loadWasm();

const phrase = (): string[] => masterWords(randomBytes(16));
const word = (page: Page, n: number) => page.getByLabel(`Word ${n}`, { exact: true });
const values = (page: Page) => page.locator('.word input').evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value));
const suggestions = (page: Page) => page.locator('.suggest button');
const send = (page: Page) => page.getByRole('button', { name: 'Restore my ID' }).click();

let world: World;
let phone: BrowserContext;
let said: string[];
let asked: string[];
/** What the store says to a question about a key. */
let answer: 'none' | 'down' | 'error';

test.beforeEach(async ({ browser }) => {
  world = await startWorld('dist-e2e');
  phone = await newPhone(browser);
  said = [];
  asked = [];
  answer = 'none';
  await phone.route('http://127.0.0.1:4402/**', (route) => {
    asked.push(route.request().url());
    if (answer === 'down') return route.abort('connectionfailed');
    const headers = { 'access-control-allow-origin': SITE };
    const body = JSON.stringify(answer === 'error' ? {} : { error: 'not-found' });
    return route.fulfill({ status: answer === 'error' ? 503 : 404, headers, contentType: 'application/json', body });
  });
  phone.on('console', (message) => said.push(message.text()));
});
test.afterEach(async () => {
  await phone.close();
  await world.close();
});

const open = async (): Promise<Page> => {
  const page = await phone.newPage();
  await page.goto(`${SITE}/restore`);
  await expect(word(page, 12)).toBeVisible();
  return page;
};

test('a phrase typed a word at a time, with the key for next between them', async () => {
  const page = await open();
  await shot(page, 'restore-1-empty');
  const words = phrase();
  await word(page, 1).click();
  // As a person types: the focus moves only on the key for next, and stays in the last field when all are in.
  for (const [i, each] of words.entries()) {
    await page.keyboard.type(each);
    await expect(word(page, i + 1)).toBeFocused();
    if (i < 11) await page.keyboard.press('Enter');
  }
  expect(await values(page)).toEqual(words);
  await expect(word(page, 12)).toBeFocused();
  await expect(page.getByText('12 of 12 words')).toBeVisible();
  await shot(page, 'restore-4-all-in');

  // Nothing of it is kept or in an address.
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.cookie]));
  expect(kept).not.toContain(words.join(' '));
  await send(page);
  await expect(page.getByText('No ID uses this recovery phrase. Check the words, or create a new ID.')).toBeVisible();
  await expect(page.getByText('R-NONE')).toBeVisible();
  expect(await values(page)).toEqual(words);
  await shot(page, 'restore-6-no-id');
  for (const url of [...asked, ...said]) expect(url).not.toContain(words.join(' '));
});

test('whole words typed with spaces fill the same fields', async () => {
  const page = await open();
  const words = phrase();
  await word(page, 1).click();
  await page.keyboard.type(`${words.join(' ')} `);
  expect(await values(page)).toEqual(words);
});

test('nothing is filled in for the person, and the focus stays in the field', async () => {
  const page = await open();
  await word(page, 1).click();
  await page.keyboard.type('cabi');
  expect((await values(page)).slice(0, 2)).toEqual(['cabi', '']);
  await expect(word(page, 1)).toBeFocused();
  await page.keyboard.type('m');
  expect((await values(page)).slice(0, 2)).toEqual(['cabim', '']);
  await expect(word(page, 1)).toHaveAttribute('aria-invalid', 'true');
  await expect(word(page, 1)).toBeFocused();
});

test('words to tap, a word the list lacks, and mending one', async () => {
  const page = await open();
  await page.setViewportSize({ width: 320, height: 420 });
  await word(page, 1).click();
  await page.keyboard.type('ca');
  await expect(suggestions(page)).toHaveCount(4);
  // The bar is inside what is left of the screen, and does not cover the field.
  const [bar, field] = await Promise.all([page.locator('.suggest').boundingBox(), word(page, 1).boundingBox()]);
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(421);
  expect(field!.y + field!.height).toBeLessThanOrEqual(bar!.y);
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/restore-2-suggestions-320-${colorScheme}.png` });
  }
  await page.getByRole('button', { name: 'cable', exact: true }).click();
  expect((await values(page))[0]).toBe('cable');
  await expect(word(page, 1)).toBeFocused();

  // The last field of the right column, with the keyboard's room taken.
  await word(page, 12).click();
  await page.keyboard.type('ca');
  const [under, last] = await Promise.all([page.locator('.suggest').boundingBox(), word(page, 12).boundingBox()]);
  expect(last!.y + last!.height).toBeLessThanOrEqual(under!.y);
  await word(page, 12).fill('');

  await word(page, 2).click();
  await page.keyboard.type('cabn');
  await expect(word(page, 2)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert').filter({ hasText: 'Word 2 isn’t in the list. Did you mean “cabin”?' })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/restore-3-not-in-list-320.png` });
  await page.getByRole('button', { name: 'cabin', exact: true }).click();
  expect((await values(page))[1]).toBe('cabin');

  // Back to the first field: what is typed takes the place of the word there.
  await word(page, 1).click();
  await page.keyboard.type('zebra');
  expect((await values(page)).slice(0, 3)).toEqual(['zebra', 'cabin', '']);
  await expect(word(page, 1)).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'restore-5-part');
});

test('each reason is said in its own words', async () => {
  const page = await open();
  await word(page, 1).fill(Array.from({ length: 12 }, () => 'zebra').join(' '));
  await send(page);
  await expect(page.getByText('One word is wrong or two are swapped.')).toBeVisible();
  expect(asked).toEqual([]);
  await shot(page, 'restore-7-not-together');

  const words = phrase();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await word(page, 1).fill(words.join(' '));
  answer = 'down';
  await send(page);
  await expect(page.getByText('Coasys didn’t answer.')).toBeVisible();
  await expect(page.getByText('R-NET', { exact: false })).toBeVisible();
  await shot(page, 'restore-8-no-answer');
  answer = 'error';
  await send(page);
  await expect(page.getByText('R-NET-503')).toBeVisible();

  // Leaving the page empties the fields, also in one the browser keeps for the Back button.
  await page.goto(`${SITE}/how-it-works`);
  await page.goBack();
  await expect(word(page, 1)).toHaveValue('');
});
