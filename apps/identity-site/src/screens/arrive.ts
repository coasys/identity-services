import { actions, button, more, paragraph, type Stage } from '../look/parts';
import type { GoOn } from './create';

export interface ArriveDeps {
  stage: Stage;
  title: string;
  text: string;
  /** Runs `/create` or `/restore` on this stage. */
  create: (goOn: GoOn, onRestore: () => void) => void;
  restore: (goOn: GoOn) => void;
  /** The last button of both, which leads back to what the person came for. */
  back: string;
  /** The way to the app, on a phone where the ID may be in it. `again` shows this question again; `done`: this browser has a key. */
  app?: (again: () => void, done: () => void) => HTMLElement;
}

/**
 * A phone with no ID, sent here by an app or by a computer's code: one question, two answers. Both flows run on
 * this page, so what the person came for is still here when they are done. Answers when this browser holds an ID.
 */
export const arrive = ({ stage, title, text, create, restore, back, app }: ArriveDeps): Promise<void> =>
  new Promise((resolve) => {
    const goOn = { text: back, go: resolve };
    const ask = (): void =>
      stage.show(
        title,
        paragraph(text),
        actions(
          button('Create my ID', () => create(goOn, () => restore(goOn)), 'main'),
          button('I already have one', () => restore(goOn)),
        ),
        ...(app ? [paragraph('Is your ID in the Coasys ID app on this phone? Then use it from there.'), actions(app(ask, resolve))] : []),
        more(
          'What is a Coasys ID?',
          'One sign-in for all your devices. To set it up, you need an email address and paper to write down your recovery phrase.',
        ),
      );
    ask();
  });
