import { powSolveRange } from '@coasys/identity-wasm';

import { ready } from './wasm';

/** What the store wants with event #0 of a new log when no email check came first. */
export interface Pow {
  /** The 16-byte nonce, base58btc without a prefix. */
  nonce: string;
  /** The leading zero bits the proof has: the store's own number. */
  bits: number;
}

/** Looks at the nonces `start` to `start + tries - 1` (one per counter) and answers the first that meets `bits`. */
export type RangeSolver = (scid: string, bits: number, start: number, tries: number) => string | undefined;

/** The solver of `@coasys/identity-wasm`: the one place that names the export. */
export const wasmSolver: RangeSolver = (scid, bits, start, tries) => powSolveRange(scid, bits, start, tries);

/**
 * The most bits the page solves, as the native clients (`MAX_SOLVE_BITS` in `ad4m-identity-core`). Above it the
 * page sends no proof, and the store chooses: an email check, or a refusal.
 */
export const MAX_SOLVE_BITS = 26;

/** The nonces one round tries before the page gets the thread back. */
export const ROUND_TRIES = 50_000;

/** The thread goes back to the page for a moment, so that it can paint and answer a tap. */
const yieldToPage = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export interface SolveOptions {
  /** Default: the wasm solver, started first. */
  solver?: RangeSolver;
  roundTries?: number;
  /** Called after each round with a number from 0 to 1, a guess from the average work (`2^bits` tries). */
  onProgress?: (fraction: number) => void;
}

/**
 * Finds a proof for a new log in rounds, so that the page stays alive. It stops only when a nonce is found: the
 * work is chance, and the average is `2^bits` tries.
 */
export async function solvePow(scid: string, bits: number, options: SolveOptions = {}): Promise<Pow> {
  const { roundTries = ROUND_TRIES, onProgress } = options;
  if (!Number.isInteger(bits) || bits < 0 || bits > MAX_SOLVE_BITS) {
    throw new Error(`the store asked for ${bits} bits of work`);
  }
  let solver = options.solver;
  if (!solver) {
    await ready();
    solver = wasmSolver;
  }
  const expected = 2 ** bits;
  for (let start = 0; ; start += roundTries) {
    const nonce = solver(scid, bits, start, roundTries);
    if (nonce !== undefined) {
      onProgress?.(1);
      return { nonce, bits };
    }
    onProgress?.(Math.min(0.95, (start + roundTries) / expected));
    await yieldToPage();
  }
}
