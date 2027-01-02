import { bold, button, linkTo, node, paragraph, quiet, status } from '../look/parts';

export const OPEN_APP = 'Open the Coasys ID app';

/** How the person gets back to the browser: a phone gives a page no way to do it for them. */
export const goBack = (): HTMLElement =>
  paragraph(bold('Go back to your browser.'), ' On an iPhone, tap its name at the top left.');

/** After this time with the page still in front, the app did not open. */
const LATE_MS = 2500;

/**
 * The button that opens the app, and the line under it for a phone that has none: a page cannot ask whether an app is
 * there, it only sees that nothing took its place.
 */
export function openApp(href: string, kind: 'main' | 'plain' = 'main'): { link: HTMLElement; missing: HTMLElement } {
  const missing = status('');
  const link = linkTo(OPEN_APP, href, kind);
  link.addEventListener('click', () => {
    setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      missing.textContent = 'Nothing opened? Then the app isn’t on this phone, or it needs an update.';
    }, LATE_MS);
  });
  return { link, missing };
}

/** Puts a text on the clipboard. The browser asks nothing: the person pressed the button. */
export function copyButton(text: string): HTMLButtonElement {
  const copy = button('Copy code', async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = 'Copied';
    } catch {
      copy.replaceWith(quiet('Copying didn’t work. Remember the code.'));
    }
  });
  return copy;
}

/** The steps of a screen, numbered. */
export function steps(...lines: (string | HTMLElement)[][]): HTMLOListElement {
  const list = node('ol', '', 'steps');
  for (const line of lines) {
    const item = node('li');
    item.append(...line);
    list.append(item);
  }
  return list;
}
