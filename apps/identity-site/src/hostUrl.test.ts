import { describe, expect, it } from 'vitest';

import { isPrivateAddress } from './hostUrl.ts';

describe('isPrivateAddress', () => {
  it.each([
    'localhost',
    'http://127.0.0.1:4410',
    '127.8.8.8',
    'http://[::1]:4410',
    'dev.localhost',
    '10.0.0.5',
    '10.255.255.255:8443',
    '172.16.0.1',
    '172.31.255.1',
    '192.168.1.20',
    'https://192.168.1.20:8443',
    'printer.local',
    'host.local:8443',
    '100.64.0.1',
    '100.127.255.254',
    'my-box.tail1234.ts.net',
    'https://Garden.TS.NET',
  ])('knows %s as private', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    'garden.example',
    'https://garden.example:8443',
    '8.8.8.8',
    '172.15.0.1',
    '172.32.0.1',
    '192.169.1.1',
    '100.63.0.1',
    '100.128.0.1',
    '11.0.0.1',
    '300.1.1.1',
    'notlocal.example',
    'local.example',
    'ts.net.example',
    '',
  ])('knows %s as public', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});
