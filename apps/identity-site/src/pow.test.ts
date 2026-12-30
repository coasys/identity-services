import { describe, expect, it } from 'vitest';

import { powHolds, referenceSolver } from '../tests/pow.ts';
import { solvePow } from './pow.ts';

describe('solvePow', () => {
  it('finds a proof that the store’s rule takes, and nothing weaker', async () => {
    const pow = await solvePow('QmScid', 10, { solver: referenceSolver, roundTries: 500 });
    expect(pow.bits).toBe(10);
    expect(powHolds('QmScid', pow, 10)).toBe(true);
    // Another ID's proof does not hold for this one (a chance of 1 in 1024 of being wrong).
    expect(powHolds('QmOther', pow, 10)).toBe(false);
    expect(powHolds('QmScid', pow, 22)).toBe(false);
  });

  it('works in rounds, gives the page the thread between them, and reports progress', async () => {
    const calls: number[] = [];
    const progress: number[] = [];
    let turns = 0;
    // A task between rounds lets this timer run, one per pause.
    const tick = setInterval(() => turns++, 0);
    const solver = (scid: string, bits: number, start: number, tries: number) => {
      calls.push(start);
      return referenceSolver(scid, bits, start, tries);
    };
    await solvePow('QmScid', 12, { solver, roundTries: 100, onProgress: (f) => progress.push(f) });
    clearInterval(tick);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls).toEqual(calls.map((_, i) => i * 100));
    expect(turns).toBeGreaterThan(0);
    expect(progress.at(-1)).toBe(1);
    expect(progress.slice(0, -1).every((f) => f > 0 && f <= 0.95)).toBe(true);
  });

  it.each([-1, 1.5, 65])('refuses %s bits', async (bits) => {
    await expect(solvePow('QmScid', bits, { solver: referenceSolver })).rejects.toThrow('bits of work');
  });
});
