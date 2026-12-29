/**
 * Debug-only exercise of the real vault. `copy-web.mjs --selftest` bundles this.
 * `build:android` does not. No network. No identity. The secret is a random 32-byte throwaway
 * and is never written to the page, the log, or localStorage. Only its SHA-256 is kept, so a
 * process death can still be checked.
 */
import { registerPlugin } from '@capacitor/core';

import { adoptNative, indexedDbMasterVault, sealMaster, withMaster } from '../../identity-site/src/masterVault';
import { forgetSlot, readNativeWrap, type NativeWrap } from '../../identity-site/src/nativeWrap';

registerPlugin('NativeKeyWrap');

const DB = 'coasys-master-key';
const STORE = 'master';
const SLOT = 'current';
const PHASE = 'coasys-selftest-phase';
const HASH = 'coasys-selftest-hash';
const SCID = 'coasys-selftest-scid';

const lines: string[] = [];

function say(line: string): void {
  lines.push(line);
  console.info(`SELFTEST ${line}`);
  const root = document.getElementById('out');
  if (!root) return;
  const paragraph = document.createElement('p');
  paragraph.textContent = line;
  root.append(paragraph);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function openedHash(): Promise<string> {
  return withMaster(indexedDbMasterVault, (master) => sha256(master.secret));
}

function plugin(): NativeWrap {
  const found = readNativeWrap();
  if (!found) throw new Error('NativeKeyWrap is not available');
  return found;
}

function putWebRecord(record: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record, SLOT);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error ?? new Error('IndexedDB put failed'));
      };
    };
  });
}

/** The old record: a non-extractable AES-GCM wrap key in IndexedDB, no native slot. */
async function seedWebRecord(scid: string, secret: Uint8Array): Promise<void> {
  const wrapKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, secret as BufferSource));
  await putWebRecord({ scid, index: 0, wrapKey, wrapped: { iv, data }, createdAt: Date.now() });
}

async function keepHash(scid: string, secret: Uint8Array): Promise<void> {
  localStorage.setItem(SCID, scid);
  localStorage.setItem(HASH, await sha256(secret));
}

async function ed25519(): Promise<void> {
  await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
  say('ED25519 generateKey PASS');
}

async function seal(): Promise<void> {
  await ed25519();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await keepHash('selftest-seal', secret);
  await sealMaster(indexedDbMasterVault, 'selftest-seal', { index: 0, secret });
  const got = await openedHash();
  if (got !== localStorage.getItem(HASH)) throw new Error('seal read-back mismatch');
  localStorage.setItem(PHASE, 'reopen');
  say('SEAL PASS');
  say('Force-stop, then open this page again.');
}

async function reopen(): Promise<void> {
  const got = await openedHash();
  if (got !== localStorage.getItem(HASH)) throw new Error('reopen mismatch');
  if ((await indexedDbMasterVault.load())?.scid !== 'selftest-seal') throw new Error('reopen scid');
  say('REOPEN PASS');
  await indexedDbMasterVault.exclusive((tx) => tx.clear());
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await keepHash('selftest-move', secret);
  await seedWebRecord('selftest-move', secret);
  secret.fill(0);
  localStorage.setItem(PHASE, 'migrate');
  say('SEEDED PASS');
  say('Force-stop, then open this page again.');
}

async function migrate(): Promise<void> {
  await adoptNative();
  const sealed = await indexedDbMasterVault.load();
  if (!sealed) throw new Error('migrate found no record');
  if (sealed.wrapKey) throw new Error('migrate left the WebCrypto wrap key');
  if (sealed.nativeSlot !== 'selftest-move') throw new Error('migrate native slot');
  const got = await openedHash();
  if (got !== localStorage.getItem(HASH)) throw new Error('migrate read-back mismatch');
  say('MIGRATE PASS');
  const native = plugin();
  const stashed = await native.unstash?.({ slot: 'selftest-move' });
  if (!stashed?.iv || !stashed.data) throw new Error('unstash empty after migrate');
  say('UNSTASH PASS');
  await forgetSlot(native, 'selftest-move');
  const after = await native.unstash?.({ slot: 'selftest-move' });
  if (after?.iv || after?.data) throw new Error('unstash still held the blob');
  const index = await native.unstash?.({ slot: 'coasys-stash-index' });
  if (index?.iv || index?.data) throw new Error('unstash still held the index');
  say('FORGET PASS');
  localStorage.setItem(PHASE, 'done');
  say('SELFTEST DONE');
}

async function main(): Promise<void> {
  const phase = localStorage.getItem(PHASE) ?? 'seal';
  say(`phase ${phase}`);
  if (phase === 'seal') await seal();
  else if (phase === 'reopen') await reopen();
  else if (phase === 'migrate') await migrate();
  else say('SELFTEST DONE');
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'failed';
  say(`FAIL ${message}`);
});
