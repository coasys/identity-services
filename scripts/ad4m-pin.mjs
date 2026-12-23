#!/usr/bin/env node
/**
 * The one place that moves the ad4m pin of the identity site.
 *
 *   pnpm ad4m:pin                    print the commit the three packages are pinned to
 *   pnpm ad4m:pin <40-hex commit>    pin all three to that commit's pkg.pr.new snapshot, then `pnpm install`
 *   pnpm ad4m:pin <commit> --no-install   only rewrite package.json
 *   pnpm ad4m:pin --lock             write the sha512 of the pinned tarballs into pnpm-lock.yaml (done after every re-pin)
 *
 * The pin is the root `pnpm.overrides` of @coasys/ad4m, @coasys/connect and @coasys/identity-wasm, each
 * `https://pkg.pr.new/coasys/ad4m/<package>@<commit>`: a snapshot ad4m publishes for every commit on `dev`
 * and every pull request head. They are pinned together, to one commit and one kind; this script refuses
 * a short sha and reads a mixed pin as an error. The site's own package.json says `*`: only this
 * override decides what installs.
 *
 * A snapshot can expire. To move to a release instead, put its npm version in the three overrides by hand.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGES = ['@coasys/ad4m', '@coasys/connect', '@coasys/identity-wasm'];
const SNAPSHOT = (name, commit) => `https://pkg.pr.new/coasys/ad4m/${name}@${commit}`;
const file = path.resolve(import.meta.dirname, '..', 'package.json');
const lockfile = path.resolve(import.meta.dirname, '..', 'pnpm-lock.yaml');

/** The commit all three overrides name; throws when one is missing, not a snapshot, or on another commit. */
export function readPin(manifest) {
  const overrides = manifest.pnpm?.overrides ?? {};
  const commits = PACKAGES.map((name) => {
    const url = overrides[name];
    if (!url) throw new Error(`pnpm.overrides has no entry for ${name}`);
    const match = /^https:\/\/pkg\.pr\.new\/coasys\/ad4m\/(@coasys\/[a-z0-9-]+)@([0-9a-f]{40})$/.exec(url);
    if (!match || match[1] !== name) throw new Error(`${name} is not pinned to a full-commit pkg.pr.new snapshot: ${url}`);
    return match[2];
  });
  if (new Set(commits).size !== 1) throw new Error(`the three packages are pinned to different commits: ${commits.join(', ')}`);
  return commits[0];
}

/** The manifest with all three overrides on `commit`. */
export function withPin(manifest, commit) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('give the full 40-character commit sha');
  const overrides = { ...manifest.pnpm?.overrides };
  for (const name of PACKAGES) overrides[name] = SNAPSHOT(name, commit);
  return { ...manifest, pnpm: { ...manifest.pnpm, overrides } };
}

/**
 * The lockfile with an `integrity` on each snapshot tarball. pnpm records none for a tarball URL, so
 * without it a frozen install accepts whatever bytes the URL serves; with it, pnpm enforces the hash.
 * `integrities` maps a tarball URL to its `sha512-...`; a resolution already carrying one is left alone.
 */
export function withIntegrity(lock, integrities) {
  let out = lock;
  for (const [url, integrity] of Object.entries(integrities)) {
    out = out.replace(`resolution: {tarball: ${url}}`, `resolution: {integrity: ${integrity}, tarball: ${url}}`);
  }
  return out;
}

/** Downloads the three snapshots of `commit` and writes their sha512 into the lockfile. */
async function lockIntegrity(commit) {
  const integrities = {};
  for (const name of PACKAGES) {
    const url = SNAPSHOT(name, commit);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    integrities[url] = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  }
  writeFileSync(lockfile, withIntegrity(readFileSync(lockfile, 'utf8'), integrities));
  console.log('wrote the integrity of the three tarballs into pnpm-lock.yaml');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [commit] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const install = !process.argv.includes('--no-install');
  try {
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    if (process.argv.includes('--lock')) {
      await lockIntegrity(readPin(manifest));
    } else if (!commit) {
      console.log(readPin(manifest));
    } else {
      writeFileSync(file, JSON.stringify(withPin(manifest, commit), null, 2) + '\n');
      console.log(`pinned ${PACKAGES.join(', ')} to ${commit}`);
      if (install) {
        // A new pin always changes the lockfile; with CI set, pnpm would refuse that by default.
        execFileSync('pnpm', ['install', '--no-frozen-lockfile'], { stdio: 'inherit' });
        await lockIntegrity(commit);
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
