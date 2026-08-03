// Server-backed mode. When the page is served by the desktop app (directly,
// or through the Tsidia hub at http://<name>.local/tracker/), an API answers
// right next to it and data lives in a file on that computer instead of this
// browser. Every device that opens the served page sees the same data.
//
// The server is the source of truth, with the simplest sync that works:
// on load its data replaces the local store; every local change is pushed
// back (whole store, debounced); regaining focus pulls again in case another
// device changed things meanwhile. Pending local changes always win over a
// pull, and last write wins overall, which is fine for one human.
//
// On GitHub Pages the probe 404s and none of this activates: the app stays
// the standalone, browser-storage demo it always was.
import type { BackupData } from './types';
import { exportAll, importAll, subscribeStore } from './store';
import { subscribeSettings } from './settings';

const PUSH_DEBOUNCE_MS = 300;
const PUSH_RETRY_MS = 5000;

export const DOWNLOAD_URL =
  'https://github.com/Tsidia/EverythingTracker/releases/latest/download/EverythingTracker.exe';

interface PingResponse { app?: string }
interface DataResponse { ok?: boolean; data?: BackupData | null; updated?: number | null }
interface OkResponse { ok?: boolean; problems?: string[]; error?: string }

export interface PairInfo {
  ok?: boolean;
  code?: string;
  ttl?: number;
  qr_url?: string | null;
  friendly_url?: string | null;
  problems?: string[];
}

export interface ServerStateInfo {
  app: string;
  port: number;
  port_warning: string | null;
  config: { lan_enabled: boolean; hub_name: string; run_at_login: boolean };
  login_task: { registered: boolean; detail: string };
  network: {
    lan_enabled: boolean;
    direct_urls?: string[];
    hub?: { role: string; port: number | null; warning: string | null; mdns: boolean | null } | null;
    hub_url?: string | null;
    firewall?: string | null;
    paired?: number;
  };
  paths: { data: string; appdata: string };
}

let serverBacked = false;
let lastSynced = '';   // snapshot of the last state agreed upon with the server
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let applying = false;  // applying server data must not push it straight back
const refreshListeners = new Set<() => void>();

// Relative URLs on purpose: they resolve under the hub's /tracker/ prefix and
// at the direct address alike, exactly like the rest of the app's assets.
async function fetchJson<T>(url: string, timeoutMs: number, init?: RequestInit): Promise<T | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json() as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function isServerBacked(): boolean {
  return serverBacked;
}

export function isDemoHost(): boolean {
  return location.hostname.endsWith('github.io');
}

export function subscribeServerRefresh(fn: () => void): () => void {
  refreshListeners.add(fn);
  return () => { refreshListeners.delete(fn); };
}

// exportedAt changes on every call, so compare only the content.
function snapshot(data?: BackupData | null): string {
  const d = data ?? exportAll();
  return JSON.stringify({ days: d.days, mindmap: d.mindmap, settings: d.settings });
}

function apply(data: BackupData): void {
  applying = true;
  try {
    importAll(data);
    lastSynced = snapshot(data);
  } finally {
    applying = false;
  }
}

function schedulePush(): void {
  if (!serverBacked || applying) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { void push(); }, PUSH_DEBOUNCE_MS);
}

async function push(): Promise<void> {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const data = exportAll();
  const snap = snapshot(data);
  if (snap === lastSynced) return;
  // No `keepalive` here: browsers reject keepalive bodies over 64 KiB, and a
  // grown tracker is bigger than that. A push lost to a closing tab is
  // covered by the next pull noticing the difference instead.
  const res = await fetchJson<OkResponse>('api/data', 10000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (res?.ok) {
    lastSynced = snap;
  } else {
    console.warn('EverythingTracker: pushing data to the server failed; retrying.');
    retryTimer = setTimeout(() => { void push(); }, PUSH_RETRY_MS);
  }
}

async function pull(): Promise<void> {
  if (pushTimer || retryTimer) return; // unsynced local changes win
  const res = await fetchJson<DataResponse>('api/data', 10000);
  if (!res?.ok || !res.data) return;
  if (snapshot(res.data) === snapshot()) return;
  apply(res.data);
  refreshListeners.forEach(fn => fn());
}

export async function initServer(): Promise<void> {
  const ping = await fetchJson<PingResponse>('api/ping', 2500);
  if (ping?.app !== 'EverythingTracker') return;
  const res = await fetchJson<DataResponse>('api/data', 8000);
  if (!res?.ok) return; // reachable but not authorized; stay standalone
  serverBacked = true;
  const d = res.data;
  if (d && (d.days || d.mindmap || d.settings)) {
    apply(d);
  } else {
    await push(); // first run: seed the server with whatever this browser has
  }
  subscribeStore(schedulePush);
  subscribeSettings(schedulePush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void push();
    else void pull();
  });
  window.addEventListener('focus', () => { void pull(); });
}

// ---- settings-page API, only meaningful when isServerBacked() ----

export function getServerState(): Promise<ServerStateInfo | null> {
  return fetchJson<ServerStateInfo>('api/state', 8000);
}

export function saveServerConfig(cfg: {
  lan_enabled: boolean;
  hub_name: string;
  run_at_login: boolean;
}): Promise<OkResponse | null> {
  return fetchJson<OkResponse>('api/config', 10000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cfg),
  });
}

export function newPairCode(): Promise<PairInfo | null> {
  return fetchJson<PairInfo>('api/pair/new', 8000, { method: 'POST' });
}

export function forgetDevices(): Promise<OkResponse | null> {
  return fetchJson<OkResponse>('api/network/forget', 8000, { method: 'POST' });
}

export function fixFirewall(): Promise<OkResponse | null> {
  return fetchJson<OkResponse>('api/network/firewall', 8000, { method: 'POST' });
}

export function stopServer(): Promise<OkResponse | null> {
  return fetchJson<OkResponse>('api/quit', 8000, { method: 'POST' });
}
