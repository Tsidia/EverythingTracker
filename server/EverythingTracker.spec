# PyInstaller build definition for EverythingTracker's desktop server.
#
# Produces a single windowed EverythingTracker.exe with the Python runtime and
# the built web app (../dist) bundled in, so the user installs nothing.
#
# Build with:  npm run build:exe
# (or by hand: npm run build, then
#  pyinstaller --clean --noconfirm --distpath server/release --workpath server/build server/EverythingTracker.spec)

block_cipher = None

a = Analysis(
    ['tracker.py'],
    pathex=[],
    binaries=[],
    # The web app as built by Vite, resolved at runtime via sys._MEIPASS. The
    # pairing page rides along separately: it must not depend on the bundle.
    datas=[('../dist', 'webui'), ('pair.html', '.')],
    # Modules reached only through the dispatcher or by name, which the static
    # analyser can miss.
    hiddenimports=[
        'webapp',
        'common',
        'dialogs',
        'netutil',
        'pairing',
        'scheduler',
        'tsidia_hub',
        # Imported inside functions (optional at runtime), which the static
        # analyser can miss; zeroconf needs ifaddr at runtime.
        'zeroconf',
        'ifaddr',
        'qrcode',
        'qrcode.image.svg',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    # Nothing here is used at runtime; dropping them keeps the binary smaller.
    excludes=['pytest', 'setuptools', 'pip', 'tkinter', '_tkinter'],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    [],
    name='EverythingTracker',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    # Unpack under LOCALAPPDATA, not %TEMP%. The server runs from log-in to
    # shutdown, and Storage Sense / Disk Cleanup delete unlocked files that
    # have sat in %TEMP% for a while, which took the web build and pair.html
    # out from under a running server. The bootloader expands %LOCALAPPDATA%
    # at launch, so this is the local app data of whichever machine and user
    # runs the exe. Must match common.RUNTIME_DIR, whose sweep clears the
    # folders of copies that were killed instead of exiting.
    runtime_tmpdir=r'%LOCALAPPDATA%\EverythingTracker\runtime',
    # Windowed: no console flashes when the log-in task fires. Startup errors
    # still surface, via the handler in tracker.py.
    console=False,
    icon='EverythingTracker.ico',
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
