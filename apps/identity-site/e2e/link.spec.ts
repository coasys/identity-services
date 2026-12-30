/**
 * "Link this browser" with a phone and a computer, each a browser of its own: the built site, a real
 * identity-store and a real host. In Chromium the phone reads the QR code with its camera: the picture of
 * the computer's screen is the camera's input. Elsewhere the phone opens the code's link, as its own
 * camera app does.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createLog, masterWords } from '@coasys/identity-wasm';
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import decodeQR from 'qr/decode.js';

import { loadWasm } from '../tests/wasm.ts';
import { buildSite, DESKTOP, newPhone, openConnect, phoneOptions, picture, redeem, shot, typeWords } from './pages.ts';
import { type Program, startHost, startStore } from './programs.ts';
import { APP_ORIGIN, embedder, listen, PORTS, SITE, siteListener } from './servers.ts';

const { AD4M_IDENTITY_STORE, AD4M_EXECUTOR } = process.env;
const YEAR = 365 * 24 * 60 * 60 * 1000;

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.skip(
  !AD4M_IDENTITY_STORE || !AD4M_EXECUTOR,
  'set AD4M_IDENTITY_STORE and AD4M_EXECUTOR to the binaries of an ad4m build',
);

let dir = '';
/** What the phone's camera sees: Chromium reads this file each time a page opens the camera. */
let camera = '';
let store: Awaited<ReturnType<typeof startStore>>;
let host: Program;
/** A host that nobody has used before the test of one phone. */
let other: Program;
/** The person's first host. */
let third: Program;
let servers: http.Server[] = [];
let phoneBrowser: Browser;
let phone: BrowserContext;
let computer: BrowserContext;
let scid = '';

const log = async () =>
  (
    (await (await fetch(`${store.url}/v1/logs/${scid}`)).json()) as {
      events: { op: string; add?: { kind?: string }[] }[];
    }
  ).events;

test.beforeAll(async ({ browser }, info) => {
  test.setTimeout(300_000);
  dir = mkdtempSync(path.join(tmpdir(), 'identity-site-link-'));
  store = await startStore(AD4M_IDENTITY_STORE!, 4402, SITE);
  [host, other, third] = await Promise.all([
    startHost(AD4M_EXECUTOR!, 4403, store),
    startHost(AD4M_EXECUTOR!, 4405, store, 'Other Host'),
    startHost(AD4M_EXECUTOR!, 4407, store, 'Third Host'),
  ]);
  const dist = path.join(dir, 'dist');
  buildSite(dist, store);
  servers = [
    await listen(PORTS.site, siteListener(dist)),
    await listen(PORTS.app, (_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end(embedder)),
  ];
  computer = await browser.newContext({ viewport: DESKTOP });
  camera = path.join(dir, 'camera.y4m');
  showCamera({ size: 720, data: new Uint8ClampedArray(720 * 720 * 4).fill(200) });
  const chromium = info.project.name === 'chromium';
  // Chromium's camera is set at its start, and Playwright's default headless build has none.
  phoneBrowser = chromium
    ? await browser.browserType().launch({
        channel: 'chromium',
        args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${camera}`],
      })
    : browser;
  phone = await phoneBrowser.newContext({
    ...phoneOptions(),
    ...(chromium ? { permissions: ['camera'] } : {}),
  });

  // The person's identity exists already: its log is at the store, and the phone restores it from the words.
  loadWasm();
  const entropy = new Uint8Array(randomBytes(16));
  const made = createLog(entropy) as { scid: string; events: unknown[] };
  scid = made.scid;
  const put = await fetch(`${store.url}/v1/logs/${scid}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: made.events }),
  });
  expect(put.ok, await put.text()).toBe(true);
  const page = await phone.newPage();
  await page.goto(`${SITE}/restore`);
  await typeWords(page, masterWords(entropy));
  await page.getByRole('button', { name: 'I still have it' }).click();
  await expect(page.getByText('Welcome back')).toBeVisible();
  await page.close();
});

test.afterAll(async ({ browser }) => {
  await phone?.close();
  if (phoneBrowser !== browser) await phoneBrowser?.close();
  await computer?.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await Promise.all([host?.stop(), other?.stop(), third?.stop()]);
  await store?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The computer's page with its QR code on the screen. */
async function showCode(page: Page): Promise<void> {
  await page.goto(`${SITE}/link`);
  await expect(page.locator('img.qr')).toBeVisible();
}

/** Puts `seen` in front of the phone's camera, as a raw video of one frame. */
function showCamera({ size, data }: { size: number; data: Uint8ClampedArray }): void {
  const luma = Buffer.alloc(size * size);
  for (let i = 0; i < luma.length; i++)
    luma[i] = 16 + ((data[i * 4] * 66 + data[i * 4 + 1] * 129 + data[i * 4 + 2] * 25) >> 8);
  const colour = Buffer.alloc((size * size) / 2, 128);
  const header = Buffer.from(`YUV4MPEG2 W${size} H${size} F10:1 Ip A1:1 C420jpeg\nFRAME\n`);
  writeFileSync(camera, Buffer.concat([header, luma, colour]));
}

/** The phone scans the code on the computer's screen, and is past the warning. */
async function scan(pc: Page): Promise<Page> {
  const seen = await picture(pc);
  const page = await phone.newPage();
  if (test.info().project.name === 'chromium') {
    showCamera(seen);
    await page.goto(`${SITE}/d`);
    await expect(page.getByText('ANOTHER browser')).toBeVisible();
    await expect(page.getByText('on web pages only')).toBeVisible();
    await shot(page, '31-phone-add-computer');
    await page.getByRole('button', { name: 'Scan the code' }).click();
  } else {
    await page.goto(decodeQR({ width: seen.size, height: seen.size, data: seen.data }));
    await page.getByRole('button', { name: 'Yes, it’s in front of me' }).click();
  }
  await expect(page.getByText('Look at the computer')).toBeVisible({ timeout: 30_000 });
  return page;
}

/** Sets this page's clock ahead, now and after a reload. (`page.clock` would move every page of the browser.) */
async function ahead(page: Page, ms: number): Promise<void> {
  const shift = (by: number) => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + by;
  };
  await page.addInitScript(shift, ms);
  await page.evaluate(shift, ms);
}

const codeOn = async (pc: Page) => (await pc.locator('.match').textContent())!;

/** The whole link up to the code: both pages, and the code the computer shows. */
async function toCode(): Promise<{ pc: Page; mobile: Page; code: string }> {
  const pc = await computer.newPage();
  await showCode(pc);
  const mobile = await scan(pc);
  await pc.getByRole('button', { name: 'Yes, it’s mine' }).click();
  await expect(mobile.getByLabel('Code on the computer')).toBeVisible();
  return { pc, mobile, code: await codeOn(pc) };
}

/** On the phone's own page: removes every linked computer. */
async function removeComputers(): Promise<void> {
  const page = await phone.newPage();
  await page.goto(`${SITE}/me`);
  await expect(page.getByRole('heading', { name: 'Your devices' })).toBeVisible({ timeout: 20_000 });
  const entry = page.getByRole('button', { name: /(Chrome|Firefox|Safari) on (Linux|macOS|Windows)/ });
  while (await entry.count()) {
    await entry.first().click();
    await page.getByRole('button', { name: 'Remove it' }).click();
    await expect(page.getByText('was removed.')).toBeVisible({ timeout: 20_000 });
  }
  await page.close();
}

/** Links the computer, whatever state it was in. */
async function link(): Promise<void> {
  const { pc, mobile, code } = await toCode();
  await mobile.getByLabel('Code on the computer').fill(code);
  await mobile.getByRole('button', { name: 'Add this browser' }).click();
  await expect(mobile.getByText('Browser added')).toBeVisible();
  await expect(pc.getByText('This browser is linked')).toBeVisible();
  // The log marks the key as a browser's: a host takes no native login from it.
  expect((await log()).at(-1)).toMatchObject({ op: 'add', add: [{ kind: 'sign-in' }] });
  await pc.close();
  await mobile.close();
}

test('an app on a computer that is not linked: the computer is linked in the app’s window, which then goes on', async () => {
  const connect = await openConnect(computer);
  await expect(connect.popup.locator('img.qr')).toBeVisible();
  await expect(connect.popup.locator('.from')).toContainText(APP_ORIGIN);
  await shot(connect.popup, '21-app-on-a-computer');
  const mobile = await scan(connect.popup);
  await connect.popup.getByRole('button', { name: 'Yes, it’s mine' }).click();
  await mobile.getByLabel('Code on the computer').fill(await codeOn(connect.popup));
  await mobile.getByRole('button', { name: 'Add this browser' }).click();
  await expect(mobile.getByText('Browser added')).toBeVisible();
  await expect(connect.popup.getByRole('heading', { name: 'Sign in to Coasys?' })).toBeVisible({ timeout: 20_000 });
  await expect(connect.popup.getByText('You have no host yet')).toBeVisible();

  // One scan was enough for both: the phone goes on to the person's first host, and the window shows it.
  await expect(mobile.getByText('You need a host to sign in, and you have none yet.')).toBeVisible();
  await shot(mobile, '35a-phone-no-host-yet');
  await mobile.getByRole('link', { name: 'Add a host' }).click();
  await mobile.getByLabel('Host address').fill(third.url);
  await mobile.getByRole('button', { name: 'Continue' }).click();
  await mobile.getByRole('checkbox', { name: 'I know this address' }).check();
  await mobile.getByRole('button', { name: 'Add this host' }).click();
  await expect(mobile.getByRole('heading', { name: 'Host added' })).toBeVisible({ timeout: 30_000 });
  await expect(connect.popup.getByRole('radio', { name: 'Third Host' })).toBeChecked({ timeout: 30_000 });
  expect((await connect.messages()).map((message) => message.type)).toEqual(['ready']);
  const answer = await connect.connect();
  expect(answer, answer.reason).toMatchObject({ type: 'connected', executor: third.url });
  await connect.close();
  await mobile.close();
});

test('a person’s own page leads to the scan page, on the phone and not on the computer', async () => {
  const page = await phone.newPage();
  await page.goto(`${SITE}/`);
  await page.waitForURL(`${SITE}/me/`);
  await page.getByRole('link', { name: 'Add a device' }).click();
  await expect(page.getByText('ANOTHER browser')).toBeVisible();
  await page.close();

  // A linked computer has the same page, which only reads.
  const pc = await computer.newPage();
  await pc.goto(`${SITE}/`);
  await pc.waitForURL(`${SITE}/me/`);
  await expect(pc.getByText('This browser', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(pc.getByRole('link', { name: 'Add a device' })).toHaveCount(0);
  await expect(pc.getByText('To add or remove a device, use your phone.')).toBeVisible();
  await shot(pc, '41-my-id-on-a-computer');
  await pc.getByRole('button', { name: 'This browser' }).click();
  await shot(pc, '47-unlink-computer');
  await pc.getByRole('button', { name: 'Remove it' }).click();
  await expect(pc.getByText('Removed from this browser')).toBeVisible();
  await pc.close();
  // The phone takes the key that is erased there off the list.
  await removeComputers();
});

test('a new host: the computer shows its code, the phone scans it and adds the host, and the computer goes on by itself', async () => {
  await link();
  const before = (await log()).length;
  const early = await openConnect(computer);
  await early.type(host.url);
  await early.popup.getByRole('button', { name: 'Sign in', exact: true }).click();
  await early.popup.getByRole('checkbox', { name: 'I know this address' }).check();
  await early.popup.getByRole('button', { name: 'Continue' }).click();
  await expect(early.popup.getByRole('heading', { name: 'Add this host on your phone' })).toBeVisible();
  await expect(early.popup.locator('.address')).toHaveText(host.url);
  await shot(early.popup, '24-sign-in-computer-new-host');
  expect(await log()).toHaveLength(before);
  // The app hears nothing yet: it would close the window.
  expect((await early.messages()).map((message) => message.type)).toEqual(['ready']);

  const mobile = await phone.newPage();
  const seen = await picture(early.popup);
  const code = decodeQR({ width: seen.size, height: seen.size, data: seen.data });
  expect(code).toBe(`${SITE}/invite#host=${encodeURIComponent(host.url)}`);
  if (test.info().project.name === 'chromium') {
    // The scanner of the app: the page behind "Add a device".
    showCamera(seen);
    await mobile.goto(`${SITE}/me`);
    await mobile.getByRole('link', { name: 'Add a device' }).click();
    await mobile.getByRole('button', { name: 'Scan the code' }).click();
  } else await mobile.goto(code);
  await expect(mobile.getByRole('heading', { name: 'Add a new host?' })).toBeVisible({ timeout: 30_000 });
  expect(mobile.url()).toBe(`${SITE}/invite/`);
  await expect(mobile.locator('.address')).toHaveText(host.url);
  expect(await log()).toHaveLength(before);
  await mobile.getByRole('checkbox', { name: 'I know this address' }).check();
  await mobile.getByRole('button', { name: 'Add this host' }).click();
  await expect(mobile.getByRole('heading', { name: 'Host added' })).toBeVisible({ timeout: 30_000 });
  await shot(mobile, '43-host-added');
  await mobile.close();

  // Nobody touches the computer.
  await expect.poll(async () => (await early.messages()).at(-1)?.type, { timeout: 30_000 }).toBe('connected');
  const through = (await early.messages()).at(-1)!;
  expect(through).toMatchObject({ executor: host.url, did: `did:scid:coasys:1:${scid}` });
  expect((await redeem(through, early.verifier)).session.role).toBe('tenant');
  await early.close();

  // The computer now offers the host by itself.
  const first = await openConnect(computer);
  await expect(first.popup.getByRole('radio', { name: 'Test Host' })).toBeChecked();
  const answer = await first.connect();
  expect(answer, answer.reason).toMatchObject({ type: 'connected', did: `did:scid:coasys:1:${scid}` });
  const { info, session } = await redeem(answer, first.verifier);
  // A person on someone else's host is a tenant, never its operator.
  expect(session.role).toBe('tenant');
  expect(info.scid).toBe(`did:scid:coasys:1:${scid}`);
  expect(info.keyId).toMatch(/^d\d+$/);
  // The app's own origin has nothing of the key.
  expect(await first.app.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual([]);
  await first.close();
});

test('the key on the computer cannot be exported', async () => {
  const page = await computer.newPage();
  await page.goto(`${SITE}/link`);
  await expect(page.getByText('This browser is linked')).toBeVisible();
  const kept = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('coasys-browser-key');
      request.onsuccess = () => resolve(request.result);
    });
    const key = await new Promise<{ sign: CryptoKeyPair }>((resolve) => {
      const request = db.transaction('key').objectStore('key').get('current');
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    const exported = await crypto.subtle.exportKey('pkcs8', key.sign.privateKey).then(
      () => true,
      () => false,
    );
    return { extractable: key.sign.privateKey.extractable, exported };
  });
  expect(kept).toEqual({ extractable: false, exported: false });
  await page.close();
});

test('the phone removes the computer: it cannot sign in, and is asked to link again', async () => {
  await removeComputers();
  expect((await log()).at(-1)!.op).toBe('revoke');

  const removed = await openConnect(computer);
  await expect(removed.popup.getByText('removed from your ID')).toBeVisible({ timeout: 20_000 });
  await expect(removed.popup.getByRole('button', { name: 'Use my ID here' })).toBeVisible();
  await shot(removed.popup, '28-computer-removed');
  await removed.close();
});

test('every screen of a link, both sides', async () => {
  const pc = await computer.newPage();
  await showCode(pc);
  await shot(pc, '22-link-computer-code');
  const mobile = await scan(pc);
  await expect(pc.getByText('Is this your ID?')).toBeVisible();
  // Both screens name the same identity, whole.
  expect(await pc.locator('.identity').textContent()).toBe(await mobile.locator('.identity').textContent());
  expect((await pc.locator('.identity').textContent())!.replaceAll(' ', '')).toBe(scid);
  await shot(pc, '23-link-is-this-your-id');
  await shot(mobile, '33-phone-look-at-computer');
  await pc.getByRole('button', { name: 'Yes, it’s mine' }).click();
  await expect(mobile.getByLabel('Code on the computer')).toBeVisible();
  await expect(pc.locator('.match')).toBeVisible();
  await shot(pc, '25-link-match-code');
  await expect(mobile.getByText('on web pages only')).toBeVisible();
  await shot(mobile, '34-phone-type-code');
  expect(await mobile.locator('main').textContent()).not.toContain(await codeOn(pc));
  await mobile.getByLabel('Code on the computer').fill(await codeOn(pc));
  await mobile.getByRole('button', { name: 'Add this browser' }).click();
  await expect(mobile.getByText('Browser added')).toBeVisible();
  await expect(pc.getByText('This browser is linked')).toBeVisible();
  await shot(mobile, '35-phone-computer-added');
  await shot(pc, '26-computer-linked');
  await mobile.close();

  // A link has no end date: a year with no use changes nothing.
  await ahead(pc, YEAR);
  await pc.reload();
  await expect(pc.getByText('This browser is linked')).toBeVisible();
  // The next tests start from a computer that is not linked.
  await pc.getByRole('button', { name: 'Remove from this browser' }).click();
  await expect(pc.getByText('Removed from this browser')).toBeVisible();
  await pc.close();
});

test('a wrong code links nothing and cannot be tried again', async () => {
  const before = (await log()).length;
  const { pc, mobile, code } = await toCode();
  await mobile.getByLabel('Code on the computer').fill(code === 'AAA AAA' ? 'BBB BBB' : 'AAA AAA');
  await mobile.getByRole('button', { name: 'Add this browser' }).click();
  await expect(mobile.getByText('That code doesn’t match the one on the computer')).toBeVisible();
  await expect(mobile.locator('input')).toHaveCount(0);
  await expect(pc.getByText('Your phone didn’t approve')).toBeVisible({ timeout: 15_000 });
  await shot(mobile, '36-phone-wrong-code');
  await shot(pc, '27a-computer-refused');
  expect(await log()).toHaveLength(before);
  await pc.close();
  await mobile.close();
});

test('cancelling on the phone deletes the offer, and the computer hears of it', async () => {
  const { pc, mobile } = await toCode();
  await mobile.getByRole('button', { name: 'Cancel' }).click();
  await expect(mobile.getByText('Linking cancelled')).toBeVisible();
  await expect(pc.getByText('Your phone didn’t approve')).toBeVisible({ timeout: 15_000 });
  await shot(mobile, '37-phone-cancelled');
  await pc.close();
  await mobile.close();
});

test('a code runs out on the computer, and the right code is refused on the phone when it is late', async () => {
  const before = (await log()).length;
  const pc = await computer.newPage();
  await showCode(pc);
  await ahead(pc, 301_000);
  await expect(pc.getByText('This code expired')).toBeVisible({ timeout: 20_000 });
  await shot(pc, '27b-computer-code-ran-out');
  await pc.close();

  const { pc: other, mobile, code } = await toCode();
  await ahead(mobile, 181_000);
  await mobile.getByLabel('Code on the computer').fill(code);
  await mobile.getByRole('button', { name: 'Add this browser' }).click();
  await expect(mobile.getByText('The code has expired')).toBeVisible();
  await shot(mobile, '38-phone-code-ran-out');
  expect(await log()).toHaveLength(before);
  await other.close();
  await mobile.close();
});

test('a link the phone’s own camera opened waits for the person, and is not in the address after', async () => {
  const pc = await computer.newPage();
  await showCode(pc);
  const seen = await picture(pc);
  const page = await phone.newPage();
  const offers: string[] = [];
  page.on('request', (r) => r.url().includes('/v1/offers') && offers.push(r.url()));
  await page.goto(decodeQR({ width: seen.size, height: seen.size, data: seen.data }));
  await expect(page.getByText('Is the computer in front of you?')).toBeVisible();
  await expect(page.getByText('ANOTHER browser')).toBeVisible();
  expect(page.url()).toBe(`${SITE}/d/`);
  await shot(page, '32-phone-opened-by-camera-app');
  await page.waitForTimeout(500);
  expect(offers).toEqual([]);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('input')).toHaveCount(0);
  await pc.close();
  await page.close();
});

test('a phone with no identity cannot approve', async ({ browser }) => {
  const context = await browser.newContext(phoneOptions());
  const page = await context.newPage();
  await page.goto(`${SITE}/d`);
  await expect(page.getByText('First you need an ID')).toBeVisible();
  await shot(page, '30-phone-no-id-yet');
  await context.close();
});

test('the scan page shows the camera, waits, and says what to do when the camera is blocked', async () => {
  test.skip(test.info().project.name !== 'chromium', 'only Chromium has a camera to test with');
  showCamera({ size: 720, data: new Uint8ClampedArray(720 * 720 * 4).fill(200) });
  const page = await phone.newPage();
  await page.goto(`${SITE}/d`);
  await page.getByRole('button', { name: 'Scan the code' }).click();
  const video = page.locator('video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  await shot(page, '31a-phone-camera');
  const track = await video.evaluateHandle((v: HTMLVideoElement) => (v.srcObject as MediaStream).getTracks()[0]);
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(await track.evaluate((t) => t.readyState), 'the camera is off after Cancel').toBe('ended');

  await phone.clearPermissions();
  await page.getByRole('button', { name: 'Scan the code' }).click();
  await expect(page.getByText('The camera is blocked')).toBeVisible();
  await shot(page, '31b-phone-camera-blocked');
  await phone.grantPermissions(['camera']);
  await page.close();
});

test('a linked browser can unlink itself, and a page with the master key needs no link', async () => {
  await link();
  const pc = await computer.newPage();
  await pc.goto(`${SITE}/link`);
  await pc.getByRole('button', { name: 'Remove from this browser' }).click();
  await expect(pc.getByText('Removed from this browser')).toBeVisible();
  await shot(pc, '27c-computer-unlinked');
  await pc.reload();
  await expect(pc.locator('img.qr')).toBeVisible();
  await pc.getByRole('button', { name: 'Cancel' }).click();
  await expect(pc.getByText('Linking cancelled')).toBeVisible();
  await shot(pc, '27d-computer-cancelled');
  await pc.close();

  const page = await phone.newPage();
  await page.goto(`${SITE}/link`);
  await expect(page.getByText('Your ID is already here')).toBeVisible();
  await shot(page, '39-link-page-on-the-phone');
  await page.close();
});

test('the app and the browser on one phone: the link, a new host, and the sign-in, with a button for each code', async ({
  browser,
}) => {
  // The app is this page on the phone that holds the ID; the test stands for the system, which opens it by its scheme.
  const own = await newPhone(browser);
  const inApp = (href: string) => {
    expect(href).toMatch(/^org\.coasys\.id\.e2e:\/\/(d|invite)\?here=1#/);
    return href.replace('org.coasys.id.e2e://', `${SITE}/`);
  };
  const button = (page: Page) => page.getByRole('link', { name: 'Open the Coasys ID app' });

  const connect = await openConnect(own);
  await expect(connect.popup.getByText('Is your ID in the Coasys ID app on this phone?')).toBeVisible();
  await shot(connect.popup, '50-browser-no-id');
  await connect.popup.getByRole('button', { name: 'Use the app' }).click();
  await expect(button(connect.popup)).toBeVisible();
  await shot(connect.popup, '51-browser-open-the-app');
  const app = await phone.newPage();
  await app.goto(inApp((await button(connect.popup).getAttribute('href'))!));
  await expect(app.getByRole('heading', { name: 'Sign in with your browser?' })).toBeVisible();
  expect(app.url()).toBe(`${SITE}/d/`);
  await shot(app, '52-app-asks');
  await app.getByRole('button', { name: 'Continue' }).click();
  await expect(app.getByRole('heading', { name: 'Your browser is next' })).toBeVisible();
  await shot(app, '53-app-go-back');
  await expect(connect.popup.getByText('Is this your ID?')).toBeVisible();
  await shot(connect.popup, '54-browser-is-this-your-id');
  await connect.popup.getByRole('button', { name: 'Yes, it’s mine' }).click();
  await expect(connect.popup.locator('.match')).toBeVisible();
  await shot(connect.popup, '55-browser-code');
  await expect(app.getByLabel('Code in your browser')).toBeVisible();
  await shot(app, '56-app-type-code');
  await app.getByLabel('Code in your browser').fill(await codeOn(connect.popup));
  await app.getByRole('button', { name: 'Add this browser' }).click();
  await expect(app.getByRole('heading', { name: 'Browser added' })).toBeVisible();
  await shot(app, '57-app-browser-added');

  // The window of the app that asked goes on: a host that is new.
  const hosts = connect.popup.getByRole('heading', { name: 'Sign in to Coasys?' });
  await expect(hosts).toBeVisible({ timeout: 20_000 });
  await connect.type(other.url);
  await connect.popup.getByRole('button', { name: 'Sign in', exact: true }).click();
  await connect.popup.getByRole('checkbox', { name: 'I know this address' }).check();
  await connect.popup.getByRole('button', { name: 'Continue' }).click();
  await expect(connect.popup.getByRole('heading', { name: 'Add this host in the app' })).toBeVisible();
  await shot(connect.popup, '58-browser-add-host-in-the-app');
  await app.goto(inApp((await button(connect.popup).getAttribute('href'))!));
  await expect(app.locator('.address')).toHaveText(other.url, { timeout: 20_000 });
  await app.getByRole('checkbox', { name: 'I know this address' }).check();
  await app.getByRole('button', { name: 'Add this host' }).click();
  await expect(app.getByRole('heading', { name: 'Host added' })).toBeVisible({ timeout: 30_000 });
  await shot(app, '59-app-host-added');
  await expect.poll(async () => (await connect.messages()).at(-1)?.type, { timeout: 30_000 }).toBe('connected');
  const answer = (await connect.messages()).at(-1)!;
  expect(answer).toMatchObject({ executor: other.url, did: `did:scid:coasys:1:${scid}` });
  expect((await redeem(answer, connect.verifier)).session.role).toBe('tenant');

  // No key passed between them: the browser has one of its own, marked as a browser's, and holds no master key.
  expect((await log()).filter((event) => event.op === 'add').at(-2)).toMatchObject({ add: [{ kind: 'sign-in' }] });
  await connect.app.goto(`${SITE}/me`);
  await expect(connect.app.getByText('To add or remove a device, use your phone.')).toBeVisible({ timeout: 20_000 });
  // The linked browser opens an invite link itself: a host's address goes to the app, an operator's secret never.
  const invite = await own.newPage();
  await invite.goto(`${SITE}/invite#host=garden.example`);
  await expect(button(invite)).toHaveAttribute(
    'href',
    'org.coasys.id.e2e://invite#host=https%3A%2F%2Fgarden.example',
  );
  await shot(invite, '61-linked-browser-invite');
  await invite.goto(`${SITE}/invite?private#host=garden.example&secret=s3cret-test-value`);
  await expect(invite.getByText('This invite is private.')).toBeVisible();
  await expect(button(invite)).toHaveCount(0);
  await shot(invite, '62-linked-browser-private-invite');
  await invite.close();
  await connect.close();
  await app.close();
  await own.close();
  await removeComputers();
});

test('a phone without the app: the button says so, and the ways of before are there', async ({ browser }) => {
  const own = await newPhone(browser);
  const connect = await openConnect(own);
  await connect.popup.getByRole('button', { name: 'Use the app' }).click();
  await connect.popup.getByRole('link', { name: 'Open the Coasys ID app' }).click();
  await expect(connect.popup.getByText('Nothing opened?')).toBeVisible();
  await shot(connect.popup, '60-browser-no-app');
  await connect.popup.getByRole('button', { name: 'Back' }).click();
  await expect(connect.popup.getByRole('button', { name: 'Create my ID' })).toBeVisible();
  await connect.close();
  await own.close();
});
