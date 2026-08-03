import { useEffect, useRef, useState } from 'react';
import type { PairInfo, ServerStateInfo } from '../server';
import {
  getServerState,
  saveServerConfig,
  newPairCode,
  forgetDevices,
  fixFirewall,
  stopServer,
} from '../server';

const FIREWALL_TEXT: Record<string, string> = {
  ok: 'Firewall rule in place.',
  pending: 'Checking the firewall rule...',
  missing: 'Windows Firewall is blocking other devices.',
  declined: 'The firewall prompt was declined; other devices stay blocked.',
  failed: 'Adding the firewall rule failed.',
  unknown: 'Could not check the firewall rule.',
};

// Rendered inside SettingsPage, only when the page is served by the desktop
// app. Talks to the /api endpoints the standalone (GitHub Pages) build never
// has. Polls while visible: firewall status, hub role and pairing counts all
// change behind the scenes.
export function NetworkSettings() {
  const [state, setState] = useState<ServerStateInfo | null>(null);
  const [lanEnabled, setLanEnabled] = useState(false);
  const [hubName, setHubName] = useState('tsidia');
  const [runAtLogin, setRunAtLogin] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pair, setPair] = useState<PairInfo | null>(null);
  const [pairLeft, setPairLeft] = useState(0);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [stopped, setStopped] = useState(false);
  const seededDraft = useRef(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const s = await getServerState();
      if (!alive || !s) return;
      setState(s);
      // The editable fields are a draft: fill them from the server once, then
      // let the user type without the poll stomping on the input.
      if (!seededDraft.current) {
        seededDraft.current = true;
        setLanEnabled(s.config.lan_enabled);
        setHubName(s.config.hub_name);
        setRunAtLogin(s.config.run_at_login);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // Pairing codes expire; count down so the screen never shows a dead code.
  useEffect(() => {
    if (!pair) return;
    const timer = setInterval(() => {
      setPairLeft(left => {
        if (left <= 1) {
          setPair(null);
          return 0;
        }
        return left - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [pair]);

  const flash = (kind: 'ok' | 'err', text: string) => {
    setMessage({ kind, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const apply = async () => {
    setApplying(true);
    try {
      const res = await saveServerConfig({
        lan_enabled: lanEnabled,
        hub_name: hubName.trim().toLowerCase(),
        run_at_login: runAtLogin,
      });
      if (res?.ok) {
        flash('ok', res.problems?.length ? res.problems.join(' ') : 'Network settings applied.');
      } else {
        flash('err', res?.problems?.join(' ') || 'Could not save network settings.');
      }
    } finally {
      // A network change makes the server rebind about half a second later;
      // the poll above picks the new state up when it comes back.
      setTimeout(() => setApplying(false), 1500);
    }
  };

  const startPairing = async () => {
    const res = await newPairCode();
    if (res?.ok) {
      setPair(res);
      setPairLeft(res.ttl ?? 600);
    } else {
      flash('err', res?.problems?.join(' ') || 'Could not start pairing.');
    }
  };

  const forget = async () => {
    if (!confirm('Forget all paired devices? They will need a new code to reconnect.')) return;
    const res = await forgetDevices();
    if (res?.ok) flash('ok', 'All paired devices forgotten.');
  };

  const stop = async () => {
    if (!confirm(
      'Stop the EverythingTracker server? This page and every connected device '
      + 'lose access until you launch it again on the computer.'
    )) return;
    await stopServer();
    setStopped(true);
  };

  if (stopped) {
    return (
      <div className="settings-section">
        <h3>Network</h3>
        <p className="settings-hint">
          The server has been stopped. Launch EverythingTracker on the computer
          to bring it back.
        </p>
      </div>
    );
  }

  const net = state?.network;
  const firewall = net?.firewall ?? null;
  const showFirewallFix =
    firewall !== null && ['missing', 'declined', 'failed', 'unknown'].includes(firewall);

  return (
    <div className="settings-section">
      <h3>Network</h3>
      <p className="settings-hint">
        Serve the tracker to phones and other computers on your home network.
        New devices connect once with a pairing code; nothing is reachable from
        the internet.
      </p>

      <div className="settings-row">
        <label htmlFor="lanEnabled">Allow access from my home network</label>
        <input
          id="lanEnabled"
          type="checkbox"
          checked={lanEnabled}
          onChange={e => setLanEnabled(e.target.checked)}
        />
      </div>
      <div className="settings-row">
        <label htmlFor="hubName">Network name</label>
        <input
          id="hubName"
          type="text"
          value={hubName}
          maxLength={32}
          onChange={e => setHubName(e.target.value)}
        />
      </div>
      <p className="settings-hint">
        Becomes the friendly address: http://{hubName.trim() || 'tsidia'}.local/tracker/
        (shared by every Tsidia app on this computer).
      </p>
      <div className="settings-row">
        <label htmlFor="runAtLogin">Start the server when I log in to Windows</label>
        <input
          id="runAtLogin"
          type="checkbox"
          checked={runAtLogin}
          onChange={e => setRunAtLogin(e.target.checked)}
        />
      </div>
      <div className="settings-actions">
        <button className="btn btn-primary" onClick={() => void apply()} disabled={applying}>
          {applying ? 'Applying...' : 'Apply network settings'}
        </button>
      </div>

      {state?.port_warning && <p className="settings-hint net-warning">{state.port_warning}</p>}

      {net?.lan_enabled && (
        <>
          <div className="net-block">
            <h4>Addresses</h4>
            {net.hub_url && (
              <div className="net-address"><a href={net.hub_url}>{net.hub_url}</a></div>
            )}
            {(net.direct_urls ?? []).map(u => (
              <div key={u} className="net-address"><a href={u}>{u}</a></div>
            ))}
            {net.hub?.warning && <p className="settings-hint net-warning">{net.hub.warning}</p>}
          </div>

          {firewall && (
            <div className="net-block">
              <p className="settings-hint">
                {FIREWALL_TEXT[firewall] ?? firewall}
                {' '}
                {showFirewallFix && (
                  <button
                    className="btn btn-secondary btn-small"
                    onClick={() => void fixFirewall()}
                  >
                    Fix firewall rule
                  </button>
                )}
              </p>
            </div>
          )}

          <div className="net-block">
            <h4>Devices</h4>
            <p className="settings-hint">
              {net.paired === 1 ? '1 paired device.' : `${net.paired ?? 0} paired devices.`}
            </p>
            <div className="settings-actions">
              <button className="btn btn-secondary" onClick={() => void startPairing()}>
                Pair a device
              </button>
              {(net.paired ?? 0) > 0 && (
                <button className="btn btn-danger" onClick={() => void forget()}>
                  Forget all devices
                </button>
              )}
            </div>
            {pair && (
              <div className="pair-panel">
                <p className="settings-hint">
                  On the new device, open{' '}
                  <strong>{pair.friendly_url || pair.qr_url}</strong> and enter
                  this code, or scan the QR:
                </p>
                <div className="pair-code">{pair.code}</div>
                <div className="pair-qr">
                  <img src={`api/pair/qr.svg?t=${pair.code}`} alt="Pairing QR code" />
                </div>
                <p className="settings-hint">
                  Expires in {Math.floor(pairLeft / 60)}:{String(pairLeft % 60).padStart(2, '0')}
                </p>
              </div>
            )}
          </div>
        </>
      )}

      <div className="net-block">
        <h4>This computer</h4>
        <p className="settings-hint">
          Data file: {state?.paths.data ?? '...'}
          {state?.login_task.registered ? ` · ${state.login_task.detail}` : ''}
        </p>
        <div className="settings-actions">
          <button className="btn btn-danger" onClick={() => void stop()}>Stop the server</button>
        </div>
      </div>

      {message && <div className={`settings-message ${message.kind}`}>{message.text}</div>}
    </div>
  );
}
