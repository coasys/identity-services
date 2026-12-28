import { describe, expect, it } from 'vitest';

import { cleanCapabilities, describeCapabilities } from './frame';
import { NODE } from './nodeTerm';
import { permissionView } from './permissionView';

function inspect(asks: string) {
  const view = permissionView(asks);
  const details = view.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')?.textContent).toBe('Details');
  expect(details.querySelector('code')?.textContent).toBe(asks);
  details.remove();
  return view;
}

describe('permissionView', () => {
  it('explains the seven Coasys grants in five sentences, including deletion and transcription', () => {
    const grants = [
      ['agent', 'READ'],
      ['expression', 'READ CREATE'],
      ['perspective', 'READ SUBSCRIBE CREATE UPDATE DELETE'],
      ['neighbourhood', 'READ CREATE UPDATE'],
      ['language', 'READ CREATE'],
      ['runtime.known_link_languages', 'READ'],
      ['artificial intelligence', 'READ CREATE PROMPT TRANSCRIBE'],
    ].map(([domain, verbs]) => ({ with: { domain, pointers: ['*'] }, can: verbs.split(' ') }));
    const view = inspect(describeCapabilities(cleanCapabilities(grants)!));
    expect(Array.from(view.children, (p) => p.textContent)).toEqual([
      'See your name and picture.',
      'Read and write in your spaces, follow changes, and create, edit or delete spaces.',
      'Join, share and update shared spaces.',
      `See and create languages for sharing data, and see which ones your ${NODE} knows.`,
      `Use the AI on your ${NODE}, create AI resources and transcribe calls.`,
    ]);
    expect(view.querySelector('b')?.textContent).toBe('delete spaces');
  });

  it('keeps full access first and shows every unknown alongside summaries', () => {
    const view = inspect('full access to everything; READ on agent; WRITE on new; WRITE on new');
    expect(view.firstElementChild?.textContent).toBe('It asks for full access to everything.');
    expect(view.textContent).toContain('See your name and picture.');
    expect(view.textContent?.match(/WRITE on new/g)).toHaveLength(2);
  });

  it.each([
    'READ on everything',
    'READ on agent (only p1, p2)',
    'READ on agent.fake',
    'READ, DELETE on agent',
    'READ, CREATE, PROMPT, TRANSCRIBE, ADMIN on artificial intelligence',
    'everything on perspective',
    'READ on agent<img src=x>',
    'constructor',
  ])('does not turn %s into a known grant or markup', (asks) => {
    const view = inspect(asks);
    expect(view.textContent).toBe(`It asks for ${asks}.`);
    expect(view.querySelector('img')).toBeNull();
  });

  it('does not imply deletion or language creation from half a pair', () => {
    const view = inspect('READ, CREATE on expression; READ on runtime.known_link_languages');
    expect(view.textContent).not.toMatch(/delete|create/i);
    expect(view.textContent).toContain('Read and write in your spaces.');
    expect(view.textContent).toContain(`See which languages your ${NODE} knows.`);
  });
});
