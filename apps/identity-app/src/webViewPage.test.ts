// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { bridgeGuardMessage, UNSAFE_BRIDGE } from '../../identity-site/src/bridgeGuard';
import { person } from '../../identity-site/tests/page';
import { showTestBuild, testBuildNotice, TEST_BUILD_LINE } from './testBuild';
import { oldWebViewPage, showOldWebView } from './webViewGate';

const UA =
  'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.219 Mobile Safari/537.36';

describe('the old WebView page', () => {
  it('shows one message and Try again reloads', async () => {
    const main = document.createElement('main');
    main.id = 'app';
    document.body.append(main);
    const page = oldWebViewPage(UA, false);
    expect(page).not.toBeNull();
    const reload = vi.fn();
    showOldWebView(page!, reload);
    const ui = person(main);
    await ui.sees('Update Android System WebView');
    await ui.sees("This phone's WebView is too old for Coasys ID.");
    await ui.sees('Coasys ID needs Android System WebView 137 or newer.');
    await ui.sees("Open Google Play, search for 'Android System WebView' and update it, then open Coasys ID again.");
    await ui.sees('This WebView reports Chrome/124.0.6367.219.');
    expect(document.title).toBe('Update Android System WebView · Coasys ID');
    expect(main.querySelectorAll('button')).toHaveLength(1);
    await ui.press('Try again');
    expect(reload).toHaveBeenCalledOnce();
    main.remove();
  });

  it('shows the unsafe-bridge page, including the extra sentence at WebView 137', async () => {
    const main = document.createElement('main');
    main.id = 'app';
    document.body.append(main);
    const page = bridgeGuardMessage(137, false, true);
    expect(page).not.toBeNull();
    showOldWebView(page!, () => {});
    const ui = person(main);
    await ui.sees('Update Android System WebView');
    await ui.sees('Coasys ID needs Android System WebView 137 or newer.');
    await ui.sees(UNSAFE_BRIDGE);
    expect(main.querySelectorAll('button')).toHaveLength(1);
    expect(main.querySelector('button')?.textContent).toBe('Try again');
    main.remove();
  });
});

describe('the dev test-build line', () => {
  it('shows Test build only in the native dev app', () => {
    expect(TEST_BUILD_LINE).toBe('Test build');
    expect(testBuildNotice('android', 'org.coasys.id.dev')).toBe('Test build');
    expect(testBuildNotice('ios', 'org.coasys.id.dev')).toBe('Test build');
    expect(testBuildNotice('web', 'org.coasys.id.dev')).toBeNull();
    expect(testBuildNotice('android', 'org.coasys.id')).toBeNull();
  });

  it('puts a line on the start page with no way to dismiss it', () => {
    document.body.replaceChildren();
    const note = showTestBuild('Test build');
    expect(note.textContent).toBe('Test build');
    expect(document.body.textContent).toContain('Test build');
    expect(note.querySelector('button')).toBeNull();
    expect(document.body.querySelector('button')).toBeNull();
    note.remove();
  });
});
