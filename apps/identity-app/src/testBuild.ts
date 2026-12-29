/** The one line the dev app shows on every screen. The site build does not draw it. */
export const TEST_BUILD_LINE = 'Test build';

/**
 * The line to show, or null.
 * The web site shares this tree and must stay quiet. A native build whose id does not end in `.dev` stays quiet too.
 */
export function testBuildNotice(platform: string, appId: string): string | null {
  if (platform === 'web' || !appId.endsWith('.dev')) return null;
  return TEST_BUILD_LINE;
}

/** Puts the line at the start of the document. There is no control that removes it. */
export function showTestBuild(line: string, doc: Document = document): HTMLParagraphElement {
  const note = doc.createElement('p');
  note.dataset.coasysTestBuild = '1';
  note.textContent = line;
  doc.body.prepend(note);
  return note;
}
