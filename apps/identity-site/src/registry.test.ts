import { describe, expect, it } from 'vitest';

import { openRegistry, staticRegistry } from './registry.ts';

describe('staticRegistry', () => {
  const registry = staticRegistry({ 'https://dev.coasys.app': 'Coasys' });

  it("knows an app by its exact origin and says the build's name for it", () => {
    expect(registry('https://dev.coasys.app')).toEqual({
      origin: 'https://dev.coasys.app',
      name: 'Coasys',
      callbacks: ['https://dev.coasys.app/'],
    });
  });

  it('makes whole addresses on the app’s own origin of the paths an answer may go to', () => {
    const listed = staticRegistry({ 'https://a.test': { name: 'A', callbacks: ['/signed-in', '/'] } });
    expect(listed('https://a.test')?.callbacks).toEqual(['https://a.test/signed-in', 'https://a.test/']);
  });

  it('knows no other origin: not a sibling host, a port, a scheme or a lookalike suffix', () => {
    for (const origin of [
      'https://evil.coasys.app',
      'https://dev.coasys.app:8443',
      'http://dev.coasys.app',
      'https://dev.coasys.app.evil.test',
      '',
      'null',
    ]) {
      expect(registry(origin), origin).toBeUndefined();
    }
  });

  it('does not take Object.prototype names for apps', () => {
    expect(registry('constructor')).toBeUndefined();
    expect(registry('__proto__')).toBeUndefined();
  });
});

describe('openRegistry', () => {
  const registry = openRegistry(staticRegistry({ 'https://dev.coasys.app': 'Coasys' }), 'https://dev.coasys.id');

  it('leaves a listed app as the list has it', () => {
    expect(registry('https://dev.coasys.app')).toMatchObject({ name: 'Coasys', callbacks: ['https://dev.coasys.app/'] });
    expect(registry('https://dev.coasys.app')?.unlisted).toBeUndefined();
  });

  it('knows any other page by its address, marked, with nowhere to send an answer', () => {
    for (const [origin, name] of [
      ['https://notes.example', 'notes.example'],
      ['http://127.0.0.1:4177', '127.0.0.1:4177'],
      ['http://localhost:5173', 'localhost:5173'],
      ['http://[::1]:5173', '[::1]:5173'],
      ['https://xn--csys-5qa.example', 'xn--csys-5qa.example'],
    ]) {
      expect(registry(origin), origin).toEqual({ origin, name, callbacks: [], unlisted: true });
    }
  });

  it('knows no page without TLS from elsewhere, no opaque origin, no address that is more than an origin, and not itself', () => {
    for (const origin of [
      'http://notes.example',
      'http://127.0.0.1.evil.test',
      'http://localhost.evil.test',
      'null',
      '',
      'file://',
      'https://notes.example/path',
      'https://notes.example/',
      'https://user@notes.example',
      'https://dev.coasys.id',
      'constructor',
    ]) {
      expect(registry(origin), origin).toBeUndefined();
    }
  });
});
