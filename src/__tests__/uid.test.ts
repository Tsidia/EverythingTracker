import { describe, it, expect, vi, afterEach } from 'vitest';
import { uid } from '../uid';

const V4_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('uid', () => {
  it('produces v4-shaped ids', () => {
    expect(uid()).toMatch(V4_SHAPE);
    expect(uid()).not.toBe(uid());
  });

  it('works without crypto.randomUUID, like on a plain-http LAN origin', () => {
    // Insecure contexts (http://tsidia.local, http://192.168.x.x) have crypto
    // but not crypto.randomUUID; adding tasks and mind map nodes must still work.
    vi.stubGlobal('crypto', {
      getRandomValues: (arr: Uint8Array) => {
        for (let i = 0; i < arr.length; i++) arr[i] = i * 17 % 256;
        return arr;
      },
    });
    expect(uid()).toMatch(V4_SHAPE);
  });

  it('works without crypto at all', () => {
    vi.stubGlobal('crypto', undefined);
    expect(uid()).toMatch(V4_SHAPE);
  });
});
