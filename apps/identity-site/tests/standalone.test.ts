import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readPin, withIntegrity, withPin } from '../../../scripts/ad4m-pin.mjs';

const read = (...parts: string[]) => readFileSync(path.resolve(import.meta.dirname, '..', ...parts), 'utf8');
const rootManifest = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../package.json'), 'utf8'));
const siteManifest = JSON.parse(read('package.json'));
const COMMIT = '8f50337e674ab298e137f6b4aec018861a8b24f3';
const OTHER = '0123456789abcdef0123456789abcdef01234567';

describe('the ad4m pin', () => {
  it('names one full commit for ad4m, connect and identity-wasm together', () => {
    expect(readPin(rootManifest)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('moves all three packages to the new commit and nothing else', () => {
    const moved = withPin(rootManifest, OTHER);
    expect(readPin(moved)).toBe(OTHER);
    expect(moved.pnpm.overrides).toEqual({
      '@coasys/ad4m': `https://pkg.pr.new/coasys/ad4m/@coasys/ad4m@${OTHER}`,
      '@coasys/connect': `https://pkg.pr.new/coasys/ad4m/@coasys/connect@${OTHER}`,
      '@coasys/identity-wasm': `https://pkg.pr.new/coasys/ad4m/@coasys/identity-wasm@${OTHER}`,
    });
    expect({ ...moved, pnpm: undefined }).toEqual({ ...rootManifest, pnpm: undefined });
  });

  it('refuses a short sha', () => {
    expect(() => withPin(rootManifest, '8f50337')).toThrow(/40-character/);
  });

  it('reads a mixed pin as an error', () => {
    const mixed = withPin(rootManifest, COMMIT);
    mixed.pnpm.overrides['@coasys/connect'] = mixed.pnpm.overrides['@coasys/connect'].replace(COMMIT, OTHER);
    expect(() => readPin(mixed)).toThrow(/different commits/);
  });

  it('reads a package that is not a snapshot as an error', () => {
    const versioned = withPin(rootManifest, COMMIT);
    versioned.pnpm.overrides['@coasys/ad4m'] = '0.13.1';
    expect(() => readPin(versioned)).toThrow(/not pinned to a full-commit/);
  });

  it('writes an integrity on a tarball resolution, once', () => {
    const url = `https://pkg.pr.new/coasys/ad4m/@coasys/ad4m@${COMMIT}`;
    const lock = `  '@coasys/ad4m@${url}':\n    resolution: {tarball: ${url}}\n`;
    const locked = withIntegrity(lock, { [url]: 'sha512-abc' });
    expect(locked).toContain(`resolution: {integrity: sha512-abc, tarball: ${url}}`);
    expect(withIntegrity(locked, { [url]: 'sha512-abc' })).toBe(locked);
  });

  it('records an integrity for each snapshot in the lockfile', () => {
    const lock = readFileSync(path.resolve(import.meta.dirname, '../../../pnpm-lock.yaml'), 'utf8');
    const pinned = readPin(rootManifest);
    for (const name of ['ad4m', 'connect', 'identity-wasm']) {
      expect(lock).toMatch(
        new RegExp(`resolution: \\{integrity: sha512-[^,]+, tarball: https://pkg.pr.new/coasys/ad4m/@coasys/${name}@${pinned}\\}`),
      );
    }
  });

  it('leaves the version of each package to the override: the site says `*`', () => {
    for (const name of ['@coasys/ad4m', '@coasys/connect', '@coasys/identity-wasm']) {
      expect(siteManifest.dependencies[name]).toBe('*');
    }
  });
});

describe('the site builds without WE', () => {
  it('declares no WE package and no workspace dependency', () => {
    const all = { ...siteManifest.dependencies, ...siteManifest.devDependencies };
    expect(Object.keys(all).filter((n) => n.startsWith('@we/') || n === '@coasys/identity-portal')).toEqual([]);
    expect(Object.values(all).filter((v) => String(v).startsWith('workspace:'))).toEqual([]);
  });

  it('imports no WE module and no virtual module in its sources', () => {
    const files = (dir: string): string[] =>
      readdirSync(path.resolve(import.meta.dirname, '..', dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
      );
    const sources = [...files('src'), 'site-build.ts', 'vite.config.ts', 'vitest.config.ts'];
    for (const file of sources) {
      if (!/\.(ts|css|html)$/.test(file)) continue;
      const text = read(file);
      expect(text, file).not.toMatch(/from '@we\/|import '@we\/|@coasys\/identity-portal|virtual:we-/);
    }
  });
});
