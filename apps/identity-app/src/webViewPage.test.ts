// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { person } from '../../identity-site/tests/page';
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
});
