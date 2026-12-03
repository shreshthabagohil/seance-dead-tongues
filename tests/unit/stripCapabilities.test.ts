/**
 * stripCapabilities() — the interpreter workers hide fetch/caches/indexedDB etc.
 * In a real module worker, plain assignment to `caches` and `indexedDB` throws
 * (they are getter-only), which crashed every spell before this helper existed.
 */
import { describe, it, expect } from 'vitest';
import { stripCapabilities } from '../../src/workers/stripCapabilities';

// A global like a worker's `self`: methods are writable, caches/indexedDB are getter-only.
function fakeWorkerGlobal() {
  const proto = {};
  Object.defineProperty(proto, 'caches', { get: () => ({}), configurable: true });
  Object.defineProperty(proto, 'indexedDB', { get: () => ({}), configurable: true });
  const self = Object.create(proto) as Record<string, unknown>;
  self.fetch = () => 'net';
  self.WebSocket = class {};
  return self;
}

describe('stripCapabilities', () => {
  it('plain assignment throws on getter-only globals (the original bug)', () => {
    const self = fakeWorkerGlobal();
    expect(() => { self.caches = undefined; }).toThrow(TypeError);
  });

  it('hides getter-only and writable globals, including ones that do not exist', () => {
    const self = fakeWorkerGlobal();
    expect(() =>
      stripCapabilities(self, ['fetch', 'WebSocket', 'XMLHttpRequest', 'indexedDB', 'caches'])
    ).not.toThrow();
    for (const name of ['fetch', 'WebSocket', 'XMLHttpRequest', 'indexedDB', 'caches']) {
      expect(self[name]).toBeUndefined();
    }
  });

  it('throws when a global cannot be hidden, so the worker never runs unstripped', () => {
    const self = {};
    Object.defineProperty(self, 'caches', { get: () => ({}), configurable: false });
    expect(() => stripCapabilities(self, ['caches'])).toThrow(TypeError);
  });
});
