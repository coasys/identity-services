import { describe, expect, it } from 'vitest';
import type { Env } from '../env';
import { hexToBytes } from '../vouch/note';
import { joiningMode, provisionSelf, selfConfig } from './self';

/**
 * A proof of the Rust signer (`ad4m unyt testnet-provision`, ad4m 0.13.1-staging.31) for a throwaway key,
 * the seed `07` x 32. Ed25519 is deterministic, so the same time, nonce, key and agent must give the same
 * bytes: that is the check that this encoder and the one of rust-executor/src/unyt_join.rs agree.
 */
const SIGNER_SEED = '07'.repeat(32);
const SIGNER = 'uhCAk6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iycnBzo';
const DNA_HASH = 'uhC0keZucLe8jiXyxUiQ_yumv80Scvu02U-YKWVxqOEl-m_StzoG1';
const PROGENITOR = 'uhCAkRaI6Ncw-eT3g2egvADdzC2DYELcuJmdKN2nIqgR_MVVPXFib';
const NETWORK_SEED = 'coasys-dev-hf-1';
const RUST_TIME = '2026-12-31T12:19:16.081Z';
const RUST_NONCE = 'a57ad27a76d081c5e0c2bd4ee113cef0';
const RUST_PROOF =
  'g6lzaWduYXR1cmXEQMWyUl7Ngnt3XHnWDJySQVnvP0MX8niAmsvMw4FIXFgAy6Y2+9EgECLUVzxPj/iTfUlaUkq5ZIotDdZTfL26dgmkZGF0YYSpZm9yX2FnZW50xCeEICRFojo1zD55PeDZ6C8AN3MLYNgQty4mZ0o3aciqBH8xVU9cWJuoZG5hX2hhc2jEJ4QtJHmbnC3vI4l8sVIkP8rpr/NEnL7tNlPmCllcajhJfpv0rc6Btal0aW1lc3RhbXC4MjAyNi0xMi0zMVQxMjoxOToxNi4wODFapW5vbmNl2SBhNTdhZDI3YTc2ZDA4MWM1ZTBjMmJkNGVlMTEzY2VmMKZzaWduZXLEJ4QgJOpKbGPinFIKvvVQexMuxfmVR3auvr57kkIe6mkURtIsnJwc6A==';

const settings = (over: Partial<Env> = {}): Env =>
  ({
    ENVIRONMENT: 'dev',
    JOINING_MODE: 'self',
    UNYT_SIGNER_KEY: SIGNER_SEED,
    UNYT_SIGNER: SIGNER,
    UNYT_DNA_HASH: DNA_HASH,
    UNYT_NETWORK_SEED: NETWORK_SEED,
    UNYT_PROGENITOR: PROGENITOR,
    ...over,
  }) as Env;

const messageOf = async (run: () => unknown) => {
  try {
    await run();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return 'did not throw';
};

describe('the dev signer issues the proof the Rust signer issues', () => {
  it('gives the same bytes as ad4m unyt testnet-provision for the same time and nonce', async () => {
    const config = await selfConfig(settings());
    const proof = await provisionSelf(config, PROGENITOR, { now: new Date(RUST_TIME), nonce: hexToBytes(RUST_NONCE)! });
    expect(proof.roles?.alliance?.membrane_proof).toBe(RUST_PROOF);
  });

  it('answers the shape parseProvision reads: the proof under its role and in membrane_proofs', async () => {
    const config = await selfConfig(settings());
    const proof = await provisionSelf(config, PROGENITOR, { now: new Date(RUST_TIME), nonce: hexToBytes(RUST_NONCE)! });
    expect(proof).toEqual({
      membrane_proofs: { alliance: RUST_PROOF },
      roles: {
        alliance: {
          membrane_proof: RUST_PROOF,
          dna_modifiers: {
            network_seed: NETWORK_SEED,
            properties: { progenitor_pubkey: PROGENITOR, joining_server_signer: SIGNER },
          },
        },
      },
    });
  });

  it('signs for the given agent, with a fresh nonce each time', async () => {
    const config = await selfConfig(settings());
    const a = await provisionSelf(config, PROGENITOR);
    const b = await provisionSelf(config, PROGENITOR);
    const other = await provisionSelf(config, SIGNER);
    expect(a.membrane_proofs.alliance).not.toBe(b.membrane_proofs.alliance);
    expect(other.membrane_proofs.alliance).not.toBe(a.membrane_proofs.alliance);
  });

  it('refuses an agent key that is not a Holochain agent key', async () => {
    const config = await selfConfig(settings());
    expect(await messageOf(() => provisionSelf(config, 'not-a-key'))).toMatch(/agent key/);
  });
});

describe('JOINING_MODE', () => {
  it('is the joining service unless it says self', () => {
    expect(joiningMode(settings({ JOINING_MODE: undefined }))).toBe('service');
    expect(joiningMode(settings({ JOINING_MODE: '' }))).toBe('service');
    expect(joiningMode(settings({ JOINING_MODE: 'service', ENVIRONMENT: 'production' }))).toBe('service');
  });

  it('is self in dev, in staging and in local development', () => {
    for (const environment of ['dev', 'staging', 'development']) {
      expect(joiningMode(settings({ ENVIRONMENT: environment }))).toBe('self');
    }
  });

  it.each(['production', '', 'Dev', 'dev ', 'Staging', 'prod', 'staging-2'])('refuses self in the environment %j', (environment) => {
    expect(() => joiningMode(settings({ ENVIRONMENT: environment }))).toThrowError(/dev and staging environments only/);
  });

  it('refuses a mode it does not know', () => {
    expect(() => joiningMode(settings({ JOINING_MODE: 'Self' }))).toThrowError(/"service" or "self"/);
  });
});

describe('selfConfig', () => {
  it('names every missing setting, and none of their values', async () => {
    const message = await messageOf(() =>
      selfConfig(settings({ UNYT_SIGNER_KEY: '', UNYT_DNA_HASH: undefined, UNYT_NETWORK_SEED: ' ' })),
    );
    expect(message).toBe('not configured: UNYT_SIGNER_KEY, UNYT_DNA_HASH, UNYT_NETWORK_SEED');
  });

  it('refuses a key that is not 64 hex characters, without printing it', async () => {
    const message = await messageOf(() => selfConfig(settings({ UNYT_SIGNER_KEY: 'zz'.repeat(32) })));
    expect(message).toMatch(/UNYT_SIGNER_KEY must be 64 hex characters/);
    expect(message).not.toContain('zzzz');
  });

  it('refuses a key that is not the key of UNYT_SIGNER', async () => {
    const message = await messageOf(() => selfConfig(settings({ UNYT_SIGNER_KEY: '08'.repeat(32) })));
    expect(message).toMatch(/not the key of UNYT_SIGNER/);
    expect(message).not.toContain('0808');
  });

  it.each([
    ['UNYT_SIGNER', 'uhCAk6kpsY'],
    ['UNYT_PROGENITOR', PROGENITOR.replace('uhCAk', 'uhC0k')],
    ['UNYT_DNA_HASH', SIGNER],
  ])('refuses a %s that is not the right kind of key', async (name, value) => {
    expect(await messageOf(() => selfConfig(settings({ [name]: value })))).toContain(name);
  });
});
