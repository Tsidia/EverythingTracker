"""Entry point.

    EverythingTracker.exe            opens the tracker in your browser
    EverythingTracker.exe --serve    starts the server without opening a browser

The optional log-in scheduled task uses the latter, so the tracker is already
reachable from other devices when you sit down at them. From source the
equivalents are `python server/tracker.py` and `--serve`.

Startup is wrapped so an unexpected failure produces a dialog rather than
nothing at all: a windowed build has no console, so without this an early crash
would look exactly like the program refusing to open.
"""
import sys

import dialogs


def _fatal(exc):
    import traceback

    detail = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    dialogs.error("EverythingTracker failed to start", f"{exc}\n\n{detail[-1200:]}")
    sys.exit(1)


def main():
    try:
        from common import sweep_stale_runtimes

        sweep_stale_runtimes()

        import webapp

        webapp.main(open_browser="--serve" not in sys.argv[1:])
    except SystemExit:
        raise
    except BaseException as e:  # noqa: BLE001 - last resort, must not fail silently
        _fatal(e)


if __name__ == "__main__":
    main()
