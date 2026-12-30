import { describe, expect, it, vi } from 'vitest';

import { powHolds, referenceSolver } from '../tests/pow.ts';
import { MAX_SOLVE_BITS, solvePow } from './pow.ts';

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

  it('takes the most bits the native clients solve', async () => {
    const solver = vi.fn(() => 'nonce');
    await expect(solvePow('QmScid', MAX_SOLVE_BITS, { solver })).resolves.toEqual({ nonce: 'nonce', bits: 26 });
  });

  it.each([-1, 1.5, MAX_SOLVE_BITS + 1, 64])('refuses %s bits before any work', async (bits) => {
    const solver = vi.fn(() => 'nonce');
    await expect(solvePow('QmScid', bits, { solver })).rejects.toThrow('bits of work');
    expect(solver).not.toHaveBeenCalled();
  });
});
