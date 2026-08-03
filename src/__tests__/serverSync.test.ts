import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BackupData, DayData } from '../types';

// server.ts keeps module state (serverBacked, sync snapshots), so every test
// imports a fresh copy.
async function freshModules() {
  vi.resetModules();
  const server = await import('../server');
  const store = await import('../store');
  return { server, store };
}

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function mockFetch(handler: (url: string, init?: RequestInit) => { status: number; body?: unknown }) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const out = handler(url, init);
    return {
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      json: async () => out.body,
    } as Response;
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const serverDays: Record<string, DayData> = {
  '2026-01-01': {
    date: '2026-01-01',
    tasks: [{ id: 'a', name: 'From server', minutes: 10, completed: false }],
  },
};

const serverData: Partial<BackupData> = { version: 1, days: serverDays };

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('server sync', () => {
  it('adopts server data on init and becomes server-backed', async () => {
    mockFetch(url => {
      if (url.endsWith('api/ping')) return { status: 200, body: { app: 'EverythingTracker' } };
      if (url.endsWith('api/data')) return { status: 200, body: { ok: true, data: serverData } };
      return { status: 404 };
    });
    const { server, store } = await freshModules();
    await server.initServer();
    expect(server.isServerBacked()).toBe(true);
    expect(store.getAllDays()).toEqual(serverDays);
  });

  it('stays standalone when nothing answers the ping', async () => {
    mockFetch(() => ({ status: 404 }));
    const { server, store } = await freshModules();
    store.saveAllDays({ '2026-02-02': { date: '2026-02-02', tasks: [] } });
    await server.initServer();
    expect(server.isServerBacked()).toBe(false);
    expect(Object.keys(store.getAllDays())).toEqual(['2026-02-02']);
  });

  it('pushes local changes without keepalive, even past the 64 KiB keepalive limit', async () => {
    const calls = mockFetch(url => {
      if (url.endsWith('api/ping')) return { status: 200, body: { app: 'EverythingTracker' } };
      return { status: 200, body: { ok: true, data: serverData } };
    });
    const { server, store } = await freshModules();
    await server.initServer();

    // A change big enough that a keepalive fetch would be rejected outright
    // by the browser (this exact failure once broke sync silently).
    const big = store.getAllDays();
    big['2026-03-03'] = {
      date: '2026-03-03',
      tasks: [{ id: 'b', name: 'x'.repeat(70 * 1024), minutes: 5, completed: true }],
    };
    store.saveAllDays(big);
    await vi.advanceTimersByTimeAsync(1000);

    const post = calls.find(c => c.init?.method === 'POST');
    expect(post).toBeTruthy();
    expect(String(post!.init!.body).length).toBeGreaterThan(64 * 1024);
    expect(post!.init!.keepalive).toBeUndefined();
    expect(String(post!.init!.body)).toContain('2026-03-03');
  });

  it('retries a failed push until it lands', async () => {
    let failPosts = true;
    const calls = mockFetch((url, init) => {
      if (url.endsWith('api/ping')) return { status: 200, body: { app: 'EverythingTracker' } };
      if (init?.method === 'POST') {
        return failPosts ? { status: 500 } : { status: 200, body: { ok: true } };
      }
      return { status: 200, body: { ok: true, data: serverData } };
    });
    const { server, store } = await freshModules();
    await server.initServer();

    store.saveAllDays({ ...store.getAllDays(), '2026-04-04': { date: '2026-04-04', tasks: [] } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.filter(c => c.init?.method === 'POST')).toHaveLength(1);

    failPosts = false;
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls.filter(c => c.init?.method === 'POST')).toHaveLength(2);
  });
});
