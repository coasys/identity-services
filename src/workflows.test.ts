import { describe, expect, it } from 'vitest';
import ci from '../.github/workflows/ci.yml?raw';
import deploy from '../.github/workflows/deploy.yml?raw';

/** Every `uses:` of a workflow, with its line. */
const uses = (text: string) =>
  text
    .split('\n')
    .map((line) => line.match(/^\s*(?:-\s+)?uses:\s*(\S+)/)?.[1])
    .filter((ref): ref is string => ref !== undefined);

describe('the workflows run only the action code they name', () => {
  // A tag can be moved to other code by whoever controls the action's repository, and the deploy jobs
  // hold the Cloudflare token: every action outside this repository is pinned by its full commit.
  it.each([
    ['ci.yml', ci],
    ['deploy.yml', deploy],
  ])('%s', (_name, text) => {
    const refs = uses(text);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      if (ref.startsWith('./')) continue;
      expect(ref, ref).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
    }
  });
});
