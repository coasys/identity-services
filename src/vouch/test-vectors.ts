/**
 * Interop vectors for vouching notes, produced by the Rust core
 * (`ad4m-identity-core` at coasys/ad4m `identity/3c-brake`).
 *
 * RUST_NOTES: `ad4m_identity_core::sign_note(did, "email", time, &SigningKey::from_bytes(seed))`,
 * printed by a throwaway crate that depends on the core by path. Ed25519 is
 * deterministic, so the worker signing the same note with the same seed must
 * produce these notes exactly (and then `verify_note` accepts them).
 * Seed `sha256("test vouching key")` is the identity store's test vouching key
 * (`identity-store/tests/common/vouch.rs`).
 *
 * DOMAIN_VECTOR: the `coasys:vouch` case of `ad4m-identity-core/vectors/domains.json`.
 */
import type { JsonValue, VouchNote } from './note';

export interface RustNoteVector {
  label: string;
  seedHex: string;
  multikey: string;
  signingBytes: string;
  note: VouchNote;
}

export const RUST_NOTES: RustNoteVector[] = [
  {
    label: 'test vouching key',
    seedHex: '983db3eb86f708cc0c497c47fefa7e12ff3b0a3cebb63cda9f732884e55ae095',
    multikey: 'z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2',
    signingBytes:
      '{"did":"did:scid:coasys:1:zQmExample","domain":"coasys:vouch","method":"email","time":1800000000,"voucher":"did:key:z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2"}',
    note: {
      did: 'did:scid:coasys:1:zQmExample',
      method: 'email',
      sig: 'zey84tkRiBYsPppXFZsgf1wZAPTHmThSheinx6hMFx5DaJLpitQ5fxPPv9Hud3d72HctYKPnPrcyisrtoPtxPg6n',
      time: 1800000000,
      voucher: 'did:key:z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2',
    },
  },
  {
    label: 'test vouching key',
    seedHex: '983db3eb86f708cc0c497c47fefa7e12ff3b0a3cebb63cda9f732884e55ae095',
    multikey: 'z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2',
    signingBytes:
      '{"did":"did:scid:coasys:1:zQmÜnïcødé","domain":"coasys:vouch","method":"email","time":9007199254740991,"voucher":"did:key:z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2"}',
    note: {
      did: 'did:scid:coasys:1:zQmÜnïcødé',
      method: 'email',
      sig: 'z3SZpp5a3jkFv13KGxY6iHB5CmSpTT5hfYXRxuzL1nNZzexqCKKBhjdMbMG2mmMqucfQSTutuLGBXUYCikkyW3kH2',
      time: 9007199254740991,
      voucher: 'did:key:z6MkkerCtVWDv6pzz5RYY8QW953r8ifCBtQ9m9QxkTcNQ9q2',
    },
  },
  {
    label: '[3; 32]',
    seedHex: '0303030303030303030303030303030303030303030303030303030303030303',
    multikey: 'z6MkvRXNYcE7MMduynWTgeKbDaT1iijDSC8pZqXZc8rHPrf2',
    signingBytes:
      '{"did":"did:scid:coasys:1:zQmExample","domain":"coasys:vouch","method":"email","time":1800000000,"voucher":"did:key:z6MkvRXNYcE7MMduynWTgeKbDaT1iijDSC8pZqXZc8rHPrf2"}',
    note: {
      did: 'did:scid:coasys:1:zQmExample',
      method: 'email',
      sig: 'z5R74ZrTu5XWtG9i2yVED6ZEHkfpPK7PVmz8h3eWUpFbNQxbswuLkE1fogbuNPjTUf9V2KFbY3MFuZQb8ghiKRNAG',
      time: 1800000000,
      voucher: 'did:key:z6MkvRXNYcE7MMduynWTgeKbDaT1iijDSC8pZqXZc8rHPrf2',
    },
  },
  {
    label: '[3; 32]',
    seedHex: '0303030303030303030303030303030303030303030303030303030303030303',
    multikey: 'z6MkvRXNYcE7MMduynWTgeKbDaT1iijDSC8pZqXZc8rHPrf2',
    signingBytes:
      '{"did":"did:scid:coasys:1:zQmÜnïcødé","domain":"coasys:vouch","method":"email","time":9007199254740991,"voucher":"did:key:z6MkvRXNYcE7MMduynWTgeKbDaT1iijDSC8pZqXZc8rHPrf2"}',
    note: {
      did: 'did:scid:coasys:1:zQmÜnïcødé',
      method: 'email',
      sig: 'z4aPs965T8pJ18NcoPo6F2NEuwcstiHhzLcJUN1eVV7Q5AaisQH4u4S8Dtqw5qHFj9Cw3zwHLbuMPkRTJ1rArLtNk',
      time: 9007199254740991,
      voucher: 'did:key:z6MkvRXNYcE7MMduynWTgeKbDaT1iijDSC8pZqXZc8rHPrf2',
    },
  },
];

/** The `coasys:vouch` case of `ad4m-identity-core/vectors/domains.json` (signature in hex). */
export const DOMAIN_VECTOR: {
  domain: string;
  key: string;
  signatureHex: string;
  signingBytes: string;
  value: { [key: string]: JsonValue };
} = {
  domain: 'coasys:vouch',
  key: 'z6MkwUYaRhFCBV8fPNmdZbyPne9p8oX9eD5toHpWSHqnUdTZ',
  signatureHex:
    '9766c641f4480eb0d32fac95479ebacd6e834f689d64d3512b61a6bf5bc4c99605f2c16a868c6a44c0af3b0a24fec8ad5ecd4c3b7d4d79613cd25b84d8f97f00',
  signingBytes:
    '{"domain":"coasys:vouch","nested":{"a":"ü","b":[1,2]},"seq":3,"subject":"coasys:vouch"}',
  value: { nested: { a: 'ü', b: [1, 2] }, seq: 3, subject: 'coasys:vouch' },
};
