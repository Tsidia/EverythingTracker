"""Local server for EverythingTracker: the built web app plus a data API.

Runs an HTTP server that serves the same bundle GitHub Pages does, and keeps
the tracker's data (days, mind map, settings) in a single JSON file in
%APPDATA%. The web app detects the API and switches from browser storage to
this file, so every device on the network sees the same data. The server is
the source of truth; devices push the whole store after each change and pull
it again when their tab regains focus.

The process stays up after the tab closes: other devices may still need it,
and the optional log-in task (scheduler.py) starts it before anyone asks.
Settings has a "Stop the server" button for when it should actually go away.

Security model, shared with FurScraper:

  * Bound to 127.0.0.1 unless the user turns on network access, which widens
    the bind to the LAN but never changes who is allowed in.
  * The static bundle is served unauthenticated: it is the same public code
    anyone can fetch from GitHub Pages, and asset requests (manifest, service
    worker installs) cannot always carry credentials. Everything personal
    lives behind /api/*, which requires the access key (lives in %APPDATA%,
    passed in the launch URL) or a paired device's session cookie.
  * Host/Origin are validated against an allowlist to blunt DNS-rebinding.
    With LAN access on, the list grows to this machine's names and addresses,
    never wildcards.
  * New devices join through short-lived 6-digit pairing codes (pairing.py).
    The host machine is exempt: a request whose true client address is one of
    this machine's own addresses gets a session directly, because
    "authenticate to yourself" is a wall with no door on either side of it.

When network access is on, the Tsidia hub (tsidia_hub.py) may also run in this
process, giving the app its friendly address: http://<name>.local/tracker/.
The hub strips the /tracker prefix before proxying, so this server sees normal
rooted paths either way; the app uses relative URLs so the page works at both
addresses.
"""
import io
import json
import mimetypes
import os
import re
import secrets
import socket
import sys
import threading
import time
import webbrowser
from http.cookies import SimpleCookie
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs, unquote
from urllib.request import urlopen

import netutil
import pairing
import scheduler
import tsidia_hub
from common import APPDATA, DATA_PATH, UI_KEY_PATH, load_config, save_config

APP_ID = "tracker"          # the path segment under the Tsidia hub
APP_TITLE = "EverythingTracker"
DEFAULT_PORT = 47822
MAX_DATA_BYTES = 64 * 1024 * 1024   # mind-map images ride the blob as data URIs

# Windows' registry occasionally maps .js to text/plain, which browsers then
# refuse to run as a module script; pin the types that matter.
_CTYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


def load_or_create_key():
    """The UI access key, stable across launches so the URL can be bookmarked."""
    try:
        key = UI_KEY_PATH.read_text(encoding="utf-8").strip()
        if key:
            return key
    except OSError:
        pass
    key = secrets.token_urlsafe(24)
    UI_KEY_PATH.write_text(key, encoding="utf-8")
    return key


def _resource_dir():
    """pair.html lives beside this file, or in PyInstaller's extraction dir."""
    base = getattr(sys, "_MEIPASS", None)
    return Path(base) if base else Path(__file__).resolve().parent


def _webui_dir():
    """The built web app: bundled as `webui` in a frozen build, or the Vite
    `dist` folder next to this directory when running from source."""
    base = getattr(sys, "_MEIPASS", None)
    if base:
        return Path(base) / "webui"
    return Path(__file__).resolve().parent.parent / "dist"


# ---------- the data file ----------

_data_lock = threading.Lock()


def load_data():
    """The stored blob, or None before the first save. Malformed on-disk data
    also reads as None rather than crashing every request that touches it."""
    with _data_lock:
        try:
            return json.loads(DATA_PATH.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except Exception:
            return None


def save_data(blob):
    """Atomic replace, so a crash mid-write can never leave half a tracker."""
    with _data_lock:
        tmp = DATA_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(blob), encoding="utf-8")
        os.replace(tmp, DATA_PATH)


def data_updated_at():
    try:
        return DATA_PATH.stat().st_mtime
    except OSError:
        return None


class App:
    def __init__(self):
        self.token = load_or_create_key()
        self.httpd = None
        self.port = None
        self.wanted_port = None   # the bookmarkable one, if we got it
        self.port_warning = None  # set when we had to fall back
        self.lan_enabled = False
        self.hub_name = "tsidia"
        self.hub = None           # tsidia_hub.Hub when LAN access is on
        self.firewall = None      # None | ok | missing | pending | declined | failed | unknown
        self.rebind = None        # set by a save that changes network settings
        self._shutdown = threading.Event()

    def url(self):
        return f"http://127.0.0.1:{self.port}/?k={self.token}"

    def network(self):
        """The network block of /api/state. Everything here is cached or
        in-memory; the UI polls while the settings page is open."""
        if not self.lan_enabled:
            return {"lan_enabled": False}
        ips = netutil.lan_ips()
        hub = self.hub.status() if self.hub else None
        hub_url = None
        if hub and hub["port"] and hub["role"] in ("leader", "client"):
            suffix = "" if hub["port"] == 80 else f":{hub['port']}"
            hub_url = f"http://{self.hub_name}.local{suffix}/{APP_ID}/"
        return {
            "lan_enabled": True,
            "direct_urls": [f"http://{ip}:{self.port}/" for ip in ips],
            "hub": hub,
            "hub_url": hub_url,
            "firewall": self.firewall,
            "paired": pairing.count(),
        }

    def pair_target(self):
        """The URL a new device should open, numeric so it resolves even where
        .local names do not (older Android, mainly)."""
        ip = netutil.primary_ip()
        if not ip:
            return None
        hub = self.hub.status() if self.hub else None
        if hub and hub["port"] and hub["role"] in ("leader", "client"):
            suffix = "" if hub["port"] == 80 else f":{hub['port']}"
            return f"http://{ip}{suffix}/{APP_ID}/"
        return f"http://{ip}:{self.port}/"


APP = App()


# ---------- HTTP ----------

def _split_host(value):
    """Hostname out of a Host header, lowercased, brackets and port dropped."""
    value = (value or "").strip().lower()
    if value.startswith("["):
        return value[1:].partition("]")[0]
    return value.partition(":")[0]


def _allowed_hosts():
    """Names this server may be legitimately addressed by. Loopback always;
    with LAN access on, also this machine's own names and addresses."""
    allowed = {"127.0.0.1", "localhost", "::1"}
    if APP.lan_enabled:
        allowed.add(f"{APP.hub_name}.local")
        hostname = socket.gethostname().lower()
        allowed.update({hostname, f"{hostname}.local"})
        allowed.update(netutil.lan_ips())
    return allowed


class Handler(BaseHTTPRequestHandler):
    server_version = APP_TITLE

    def log_message(self, fmt, *args):
        pass  # no console to log to

    # -- helpers --

    def _json(self, obj, status=200, set_cookie=None):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if set_cookie:
            self.send_header("Set-Cookie", pairing.cookie_header(set_cookie))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit=1024 * 1024):
        length = int(self.headers.get("Content-Length") or 0)
        if not length or length > limit:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            return {}

    def _host_ok(self):
        """Reject anything not addressed to a name this machine answers to,
        and any cross-origin caller. Blunts DNS rebinding, which matters more
        once the server is reachable at a LAN address."""
        if _split_host(self.headers.get("Host")) not in _allowed_hosts():
            return False
        origin = self.headers.get("Origin")
        if origin:
            try:
                oh = (urlparse(origin).hostname or "").lower()
            except ValueError:
                return False
            if oh not in _allowed_hosts():
                return False
        return True

    def _token_ok(self, query):
        supplied = self.headers.get("X-Tracker-Token") or query.get("k", [""])[0]
        return secrets.compare_digest(supplied or "", APP.token)

    def _cookie_token(self):
        raw = self.headers.get("Cookie")
        if not raw:
            return ""
        try:
            jar = SimpleCookie(raw)
        except Exception:
            return ""
        morsel = jar.get(pairing.COOKIE_NAME)
        return morsel.value if morsel else ""

    def _authed(self, query):
        """The master key (header or URL) or a paired device's cookie."""
        return self._token_ok(query) or pairing.valid(self._cookie_token())

    def _client_ip(self):
        """The real client address. That is the socket peer, except when the
        Tsidia hub on this machine is relaying: then its X-Forwarded-For is
        authoritative. Only a loopback peer may speak for someone else, and
        the hub strips the header from incoming requests, so a remote caller
        cannot forge it."""
        peer = self.client_address[0]
        if peer.startswith("127.") or peer == "::1":
            forwarded = self.headers.get("X-Forwarded-For")
            if forwarded:
                return forwarded.split(",")[0].strip()
        return peer

    def _is_host_machine(self):
        """True when the request comes from the machine the tracker runs on,
        whichever of its own addresses it arrived through: loopback, a LAN
        address, or the friendly name.

        That name resolves to this machine's link-local IPv6 addresses before
        its IPv4 one, so the host's own browser commonly arrives from an
        fe80:: address; own_ips() covers both families for exactly that
        reason.
        """
        ip = netutil.strip_zone(self._client_ip())
        return ip.startswith("127.") or ip == "::1" or ip in netutil.own_ips()

    # -- routing --

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        path = parsed.path

        if not self._host_ok():
            self.send_error(403, "Forbidden")
            return

        if path == "/api/ping":
            # Unauthenticated on purpose: a second launch uses it to tell "our
            # server" from "some other program squatting on the port", the web
            # app uses it to detect server mode, and the Tsidia hub uses it
            # for liveness. It reveals only the app's name.
            self._json({"app": APP_TITLE})
            return

        if path in ("/", "/index.html"):
            self._serve_root(query)
            return

        if path.startswith("/api/"):
            if not self._authed(query):
                self.send_error(403, "Not authorized")
                return
            if path == "/api/data":
                self._json({"ok": True, "data": load_data(), "updated": data_updated_at()})
            elif path == "/api/state":
                self._api_state()
            elif path == "/api/pair/qr.svg":
                self._api_pair_qr()
            else:
                self.send_error(404, "Not found")
            return

        # Everything else is the public app bundle; see the module docstring
        # for why it is unauthenticated.
        self._serve_static(path)

    def do_POST(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        if not self._host_ok():
            self.send_error(403, "Forbidden")
            return

        path = parsed.path
        if path == "/api/pair":
            # The one unauthenticated POST: an unpaired device redeeming a
            # code. pairing.redeem burns attempts, so it rate-limits itself.
            self._api_pair()
            return

        if not self._authed(query):
            self.send_error(403, "Forbidden")
            return

        if path == "/api/data":
            self._api_save_data()
        elif path == "/api/config":
            self._api_save_config()
        elif path == "/api/pair/new":
            self._api_pair_new()
        elif path == "/api/network/forget":
            self._json({"ok": True, "forgotten": pairing.forget_all()})
        elif path == "/api/network/firewall":
            _fix_firewall_async()
            self._json({"ok": True})
        elif path == "/api/quit":
            self._json({"ok": True})
            threading.Thread(target=_shutdown, daemon=True).start()
        else:
            self.send_error(404, "Not found")

    # -- pages --

    def _serve_root(self, query):
        """The address bar stays clean: a visit that proves itself (master key
        or pairing code) gets the app plus a session cookie, and the cookie
        keeps working from then on. Anything else gets the pairing page, never
        a bare 403, because a person is looking at this response."""
        code = query.get("pair", [""])[0]
        if code:
            token, error = pairing.redeem(code, self.headers.get("User-Agent", ""))
            if token:
                self._serve_index(set_cookie=token)
            else:
                self._serve_pair(error)
            return
        if self._token_ok(query):
            # A key bookmark keeps working, and quietly upgrades this browser
            # to a cookie so the clean URL can be bookmarked instead.
            cookie = None
            if not pairing.valid(self._cookie_token()):
                cookie = pairing.create(self.headers.get("User-Agent", ""))
            self._serve_index(set_cookie=cookie)
            return
        if pairing.valid(self._cookie_token()):
            self._serve_index()
            return
        if self._is_host_machine():
            # The device hosting the server never pairs with itself: typing
            # the friendly address into the host's own browser just works.
            cookie = pairing.create(
                (self.headers.get("User-Agent", "")[:90] + " (this computer)")
            )
            self._serve_index(set_cookie=cookie)
            return
        self._serve_pair()

    def _serve_html(self, body, set_cookie=None, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        if set_cookie:
            self.send_header("Set-Cookie", pairing.cookie_header(set_cookie))
        self.end_headers()
        self.wfile.write(body)

    def _serve_index(self, set_cookie=None):
        index = _webui_dir() / "index.html"
        if not index.is_file():
            self._serve_html(_NO_BUILD_HTML.encode("utf-8"), status=503)
            return
        self._serve_html(index.read_bytes(), set_cookie=set_cookie)

    def _serve_pair(self, error=None):
        html = (_resource_dir() / "pair.html").read_text(encoding="utf-8")
        html = html.replace("__ERROR__", error or "")
        self._serve_html(html.encode("utf-8"))

    def _serve_static(self, path):
        rel = unquote(path).lstrip("/")
        if not rel or ".." in rel or "\\" in rel or rel.startswith("api/"):
            self.send_error(404, "Not found")
            return
        file = _webui_dir() / rel
        if not file.is_file():
            self.send_error(404, "Not found")
            return
        ctype = _CTYPES.get(file.suffix.lower()) or (
            mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        )
        data = file.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        # Vite content-hashes everything under assets/, so those may be cached
        # forever; the rest (sw.js especially) must always be revalidated.
        if rel.startswith("assets/"):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # -- api --

    def _api_state(self):
        cfg = load_config()
        registered, detail = scheduler.status()
        self._json(
            {
                "app": APP_TITLE,
                "port": APP.port,
                "port_warning": APP.port_warning,
                "config": {
                    "lan_enabled": bool(cfg.get("lan_enabled")),
                    "hub_name": cfg.get("hub_name") or "tsidia",
                    "run_at_login": bool(cfg.get("run_at_login")),
                },
                "login_task": {"registered": registered, "detail": detail},
                "network": APP.network(),
                "updated": data_updated_at(),
                "paths": {"data": str(DATA_PATH), "appdata": str(APPDATA)},
            }
        )

    def _api_save_data(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_DATA_BYTES:
            self._json({"ok": False, "error": "Bad size"}, 413)
            return
        try:
            blob = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._json({"ok": False, "error": "Not JSON"}, 400)
            return
        if not isinstance(blob, dict):
            self._json({"ok": False, "error": "Not a data object"}, 400)
            return
        save_data(blob)
        self._json({"ok": True, "updated": data_updated_at()})

    def _api_save_config(self):
        body = self._body()
        cfg = load_config()
        problems = []

        lan = bool(body.get("lan_enabled"))
        name = str(body.get("hub_name") or cfg.get("hub_name") or "tsidia").strip().lower()
        run_at_login = bool(body.get("run_at_login"))
        if lan and not re.fullmatch(r"[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?", name):
            self._json(
                {
                    "ok": False,
                    "problems": [
                        "Network name must be letters, digits and hyphens; it "
                        "becomes the <name>.local address."
                    ],
                },
                400,
            )
            return

        cfg.update({"lan_enabled": lan, "hub_name": name, "run_at_login": run_at_login})
        save_config(cfg)

        if run_at_login:
            try:
                scheduler.register()
            except Exception as e:
                problems.append(f"Saved, but the log-in task failed: {e}")
        else:
            scheduler.unregister()

        _apply_network_settings(cfg)
        self._json({"ok": True, "problems": problems})

    # -- pairing --

    def _api_pair(self):
        token, error = pairing.redeem(
            self._body().get("code", ""), self.headers.get("User-Agent", "")
        )
        if not token:
            self._json({"ok": False, "error": error}, 403)
            return
        self._json({"ok": True}, set_cookie=token)

    def _api_pair_new(self):
        if not APP.lan_enabled:
            self._json(
                {"ok": False, "problems": ["Enable network access first."]}, 400
            )
            return
        code = pairing.new_code()
        target = APP.pair_target()
        net = APP.network()
        self._json(
            {
                "ok": True,
                "code": code,
                "ttl": pairing.CODE_TTL,
                # The QR carries the numeric address; the friendly name is for
                # humans, and falls back to numeric when the hub is not up.
                "qr_url": f"{target}?pair={code}" if target else None,
                "friendly_url": net.get("hub_url") or target,
            }
        )

    def _api_pair_qr(self):
        code = pairing.current_code()
        target = APP.pair_target()
        if not code or not target:
            self.send_error(404, "No pairing in progress")
            return
        svg = _qr_svg(f"{target}?pair={code}")
        if svg is None:
            self.send_error(503, "QR generation unavailable")
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml")
        self.send_header("Content-Length", str(len(svg)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(svg)


_NO_BUILD_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><title>EverythingTracker</title></head>
<body style="background:#0f0f13;color:#eceaf6;font-family:sans-serif;
display:grid;place-items:center;min-height:100vh;margin:0">
<main style="text-align:center"><h1>No web build found</h1>
<p>Run <code>npm run build</code> in the project root first, then reload.</p>
</main></body></html>
"""


# ---------- network plumbing ----------

def _qr_svg(data):
    """A QR as SVG text, or None when the qrcode package is missing (the UI
    then shows the URL and code as text, which still works)."""
    try:
        import qrcode
        import qrcode.image.svg
    except ImportError:
        return None
    img = qrcode.make(data, image_factory=qrcode.image.svg.SvgPathImage, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue()


def _fix_firewall_async():
    """Elevated rule add in the background: the UAC prompt can sit unanswered
    for minutes and must not hang a request thread. The UI watches
    state.network.firewall to report how it went."""
    APP.firewall = "pending"

    def worker():
        APP.firewall = netutil.add_rules()

    threading.Thread(target=worker, daemon=True).start()


def _apply_network_settings(cfg):
    """Called after a successful save. Network changes take effect without a
    relaunch: the serve loop in main() rebinds when asked to."""
    lan = bool(cfg.get("lan_enabled"))
    name = str(cfg.get("hub_name") or "tsidia").strip().lower()
    port = int(cfg.get("ui_port") or DEFAULT_PORT)

    # One UAC prompt at the moment the user turns LAN access on; never nag on
    # unrelated saves. The settings screen has a button for retries.
    if lan and not APP.lan_enabled:
        _fix_firewall_async()

    if lan != APP.lan_enabled or port != APP.wanted_port or name != APP.hub_name:
        APP.rebind = {"lan": lan, "port": port, "name": name}

        def trigger():
            time.sleep(0.5)  # let the save response reach the browser first
            httpd = APP.httpd
            if httpd:
                httpd.shutdown()

        threading.Thread(target=trigger, daemon=True).start()


# ---------- lifecycle ----------

def _shutdown():
    APP._shutdown.set()
    if APP.hub:
        APP.hub.stop()
    if APP.httpd:
        APP.httpd.shutdown()


class _Server(ThreadingHTTPServer):
    # Default is 1, which on Windows lets a second process bind a port another
    # process already holds instead of failing. That would silently produce two
    # servers fighting over the same port, so insist on exclusive use.
    allow_reuse_address = False


def _ours(port):
    """True if the thing already listening on `port` is another copy of us."""
    try:
        with urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=2) as r:
            return json.loads(r.read().decode("utf-8")).get("app") == APP_TITLE
    except Exception:
        return False


def _bind(port):
    # 0.0.0.0 includes loopback, so the local bookmark works in both modes.
    host = "0.0.0.0" if APP.lan_enabled else "127.0.0.1"
    try:
        return _Server((host, port), Handler)
    except OSError:
        return None


def _bind_with_fallback(wanted):
    httpd = _bind(wanted)
    if httpd is not None:
        APP.port_warning = None
        return httpd
    httpd = _bind(0)  # something else holds it; still work this session
    if httpd is not None:
        APP.port_warning = (
            f"Port {wanted} is being used by another program, so this session is "
            f"on a different one. Your bookmark will not work until that program "
            f"stops."
        )
    return httpd


def _after_bind():
    """Everything that depends on the bound port: the Tsidia manifest, the hub,
    and the firewall status. Runs at startup and again after every rebind."""
    exe = str(Path(sys.executable).resolve()) if getattr(sys, "frozen", False) else ""
    try:
        tsidia_hub.write_manifest(APP_ID, APP_TITLE, APP.port, exe)
    except Exception:
        pass  # the hub is a convenience; the app must not die for it

    if APP.lan_enabled:
        APP.hub = tsidia_hub.Hub(APP.hub_name)
        APP.hub.start()
        if APP.firewall is None:
            # Status check only. The elevated add is reserved for the moment
            # the user enables LAN access, or for the settings button.
            APP.firewall = "pending"
            threading.Thread(
                target=lambda: setattr(APP, "firewall", netutil.rule_status()),
                daemon=True,
            ).start()
    else:
        APP.firewall = None


def main(open_browser=True):
    cfg = load_config()
    wanted = int(cfg.get("ui_port") or DEFAULT_PORT)
    APP.wanted_port = wanted
    APP.lan_enabled = bool(cfg.get("lan_enabled", False))
    APP.hub_name = str(cfg.get("hub_name") or "tsidia").strip().lower()

    # Ask before binding: on a refused connection this returns immediately, and
    # it avoids ever racing another instance for the socket.
    if _ours(wanted):
        if open_browser:
            webbrowser.open(f"http://127.0.0.1:{wanted}/?k={APP.token}")
        return

    httpd = _bind_with_fallback(wanted)
    if httpd is None:
        if open_browser:
            dialogs_error(
                "EverythingTracker could not start",
                "No local port could be opened for the interface.",
            )
        return

    APP.httpd = httpd
    APP.port = httpd.server_address[1]
    _after_bind()

    if open_browser:
        webbrowser.open(APP.url())

    # Saving a network change asks for a rebind by setting APP.rebind and
    # shutting the server down; anything else that stops it ends the process.
    while True:
        APP.httpd.serve_forever()
        request, APP.rebind = APP.rebind, None
        if APP._shutdown.is_set() or not request:
            break
        APP.lan_enabled = request["lan"]
        APP.hub_name = request["name"]
        APP.wanted_port = request["port"]
        if APP.hub:
            APP.hub.stop()
            APP.hub = None
        if not APP.lan_enabled:
            APP.firewall = None
        APP.httpd = None
        httpd = _bind_with_fallback(request["port"])
        if httpd is None:
            break  # nowhere left to serve from; exit like a failed start
        APP.httpd = httpd
        APP.port = httpd.server_address[1]
        _after_bind()


def dialogs_error(title, message):
    import dialogs

    dialogs.error(title, message)
