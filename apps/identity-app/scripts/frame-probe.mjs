#!/usr/bin/env node
/**
 * Checks whether a cross-origin frame can see the Android bridge.
 *
 * The debug build is debuggable, so Chrome DevTools can attach to the WebView.
 * Start the app on the emulator, then from apps/identity-app:
 *
 *   node scripts/frame-probe.mjs
 *
 * The script forwards tcp:9222 to webview_devtools_remote_<pid>, injects
 * <iframe src="https://dev-check.coasys.id/">, and attaches to that frame.
 * The frame must not see window.androidBridge or NativeKeyWrap, and
 * window.top.androidBridge.postMessage must throw.
 *
 * A throwaway build with android.useLegacyBridge true, and without
 * removeJavascriptInterface, is the other run:
 *
 *   node scripts/frame-probe.mjs --expect-bridge
 *
 * That frame must see androidBridge, and a seal from the main frame must
 * reject with "the bridge is not origin-restricted".
 *
 * WebView 124 is enough for this probe. It does not need Ed25519.
 */

import { execFileSync } from 'node:child_process';

const adb = process.env.ADB ?? 'adb';
const pkg = process.env.APP_ID ?? 'org.coasys.id.dev';
const port = Number(process.env.CDP_PORT ?? 9222);
const frameUrl = 'https://dev-check.coasys.id/';
const expectBridge = process.argv.includes('--expect-bridge');
const refusal = 'the bridge is not origin-restricted';

function adbOut(args) {
  return execFileSync(adb, args, { encoding: 'utf8' }).trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const pid = adbOut(['shell', 'pidof', pkg]).split(/\s+/).find(Boolean);
if (!pid) {
  console.error(`no process for ${pkg}`);
  process.exit(1);
}
adbOut(['forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`]);

const targets = async () => {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error(`devtools list ${response.status}`);
  return response.json();
};

const pages = (await targets()).filter((target) => target.type === 'page' && target.webSocketDebuggerUrl);
const page = pages.find((target) => String(target.url).includes('coasys-id.invalid')) ?? pages[0];
if (!page) {
  console.error('no WebView page target');
  process.exit(1);
}

/** WebView does not list a cross-origin iframe as its own target. Use the frame's main world. */

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let next = 0;
  /** @type {Map<number, (message: any) => void>} */
  const pending = new Map();
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error(`websocket ${wsUrl}`)));
  });
  /** @type {((message: any) => void) | undefined} */
  let onEvent;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    const done = message.id ? pending.get(message.id) : undefined;
    if (done) {
      pending.delete(message.id);
      done(message);
    } else if (onEvent) onEvent(message);
  });
  return {
    ready: opened,
    set onEvent(handler) {
      onEvent = handler;
    },
    send(method, params = {}, sessionId) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        pending.set(id, (message) => {
          if (message.error) reject(new Error(`${method}: ${JSON.stringify(message.error)}`));
          else resolve(message.result);
        });
        const frame = { id, method, params };
        if (sessionId) frame.sessionId = sessionId;
        ws.send(JSON.stringify(frame));
      });
    },
    close() {
      ws.close();
    },
  };
}

const client = connect(page.webSocketDebuggerUrl);
await client.ready;
await client.send('Runtime.enable');

const main = await client.send('Runtime.evaluate', {
  expression: `({
    bridge: typeof window.androidBridge,
    href: location.href,
    webview: typeof window.WEBVIEW_SERVER_URL
  })`,
  returnByValue: true,
});

await client.send('Runtime.evaluate', {
  expression: `(() => {
    const old = document.getElementById('coasys-frame-probe');
    if (old) old.remove();
    const frame = document.createElement('iframe');
    frame.id = 'coasys-frame-probe';
    frame.src = ${JSON.stringify(frameUrl)};
    (document.body || document.documentElement).append(frame);
    return frame.src;
  })()`,
  returnByValue: true,
});

await client.send('Page.enable');
await client.send('Runtime.enable');
let child;
let frameContextId;
const deadline = Date.now() + 15000;
while (Date.now() < deadline) {
  const tree = await client.send('Page.getFrameTree');
  child = (tree.frameTree.childFrames ?? []).map((entry) => entry.frame).find((frame) => frame.name === 'coasys-frame-probe');
  if (child && child.url && child.url !== 'about:blank') break;
  await sleep(300);
}
if (!child || child.url === 'about:blank') {
  console.error('the iframe did not leave about:blank');
  console.log(JSON.stringify({ main: main.result?.value, child }, null, 2));
  client.close();
  process.exit(1);
}
const contexts = [];
client.onEvent = (message) => {
  if (message.method === 'Runtime.executionContextCreated') contexts.push(message.params.context);
};
await client.send('Runtime.disable').catch(() => undefined);
await client.send('Runtime.enable');
await sleep(400);
frameContextId = contexts.find((context) => context.auxData?.frameId === child.id && context.auxData?.isDefault)?.id;
if (!frameContextId) {
  console.error('no main world for the iframe');
  console.log(JSON.stringify({ child, contexts }, null, 2));
  client.close();
  process.exit(1);
}
const frame = await client.send('Runtime.evaluate', {
  contextId: frameContextId,
  returnByValue: true,
  expression: `({
    bridge: typeof window.androidBridge,
    plugin: typeof window.Capacitor?.Plugins?.NativeKeyWrap,
    href: location.href,
    topPost: (() => {
      try {
        window.top.androidBridge.postMessage('probe');
        return 'called';
      } catch (error) {
        return 'thrown:' + (error && error.name);
      }
    })()
  })`,
});

let seal = 'not-run';
if (expectBridge) {
  const called = await client.send('Runtime.evaluate', {
    expression: `(async () => {
      const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NativeKeyWrap;
      if (!plugin || !plugin.seal) return 'no-plugin';
      try {
        await plugin.seal({ slot: 'frame-probe', plain: btoa('x') });
        return 'resolved';
      } catch (error) {
        return String(error && error.message || error);
      }
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  seal = called.result?.value;
}

const report = {
  main: main.result?.value,
  frame: { ...frame.result?.value, frameUrl: child.url, unreachableUrl: child.unreachableUrl ?? null },
  seal,
};
console.log(JSON.stringify(report, null, 2));
client.close();

const frameBridge = report.frame?.bridge;
const framePlugin = report.frame?.plugin;
const topPost = String(report.frame?.topPost ?? '');
let ok = true;
if (expectBridge) {
  if (frameBridge === 'undefined') ok = false;
  if (!String(seal).includes(refusal)) ok = false;
} else {
  if (frameBridge !== 'undefined') ok = false;
  if (framePlugin !== 'undefined') ok = false;
  if (!topPost.startsWith('thrown:')) ok = false;
}
process.exit(ok ? 0 : 1);
