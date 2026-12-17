#!/usr/bin/env python3
"""Headless screenshot + console-error check for the terrain project.

Serves the project directory over HTTP, opens it in headless Chromium with
SwiftShader (software WebGL2), waits for window.__READY__, screenshots, and
prints a JSON summary of console errors / page errors.

Usage:
  python tools/shot.py shots/baseline.png
  python tools/shot.py shots/gallery/01-alpine.png --query "capture=1&seed=7&time=0.5&az=0.9&pol=0.85&dist=110"
  python tools/shot.py out.png --query "capture=1" --wait 3000
"""
import argparse
import functools
import http.server
import json
import socketserver
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent

SWIFTSHADER_ARGS = [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--enable-webgl",
    "--disable-dev-shm-usage",
]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: A003
        pass


def serve(root: Path):
    handler = functools.partial(QuietHandler, directory=str(root))
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, port


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--query", default="")
    ap.add_argument("--width", type=int, default=1600)
    ap.add_argument("--height", type=int, default=900)
    ap.add_argument("--wait", type=int, default=2500, help="ms after READY before shot")
    ap.add_argument("--timeout", type=int, default=45000, help="ms to wait for __READY__")
    ap.add_argument("--eval", default="", help="JS to run after READY, before shot")
    args = ap.parse_args()

    out = Path(args.out)
    if not out.is_absolute():
        out = ROOT / out
    out.parent.mkdir(parents=True, exist_ok=True)

    httpd, port = serve(ROOT)
    url = f"http://127.0.0.1:{port}/index.html"
    if args.query:
        url += "?" + args.query

    console_errors, page_errors = [], []
    t0 = time.time()
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=SWIFTSHADER_ARGS)
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        page.on("console", lambda m: console_errors.append(m.text) if m.type in ("error",) else None)
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.goto(url, wait_until="load")

        ready = False
        deadline = time.time() + args.timeout / 1000.0
        while time.time() < deadline:
            state = page.evaluate(
                "() => ({ready: window.__READY__ === true,"
                "  err: (window.__APP__ && window.__APP__.error) || null,"
                "  gl: !!(window.__APP__ && window.__APP__.gl)})"
            )
            if state.get("err"):
                page_errors.append("APP error: " + str(state["err"]))
                break
            if state.get("ready"):
                ready = True
                break
            time.sleep(0.15)

        if args.eval:
            page.evaluate(args.eval)
            page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")

        if ready and args.wait:
            time.sleep(args.wait / 1000.0)

        stats = page.evaluate(
            "() => (window.__APP__ && window.__APP__.stats) ? window.__APP__.stats() : null"
        ) if ready else None
        diag = page.evaluate(
            "() => ({ready: window.__READY__ === true,"
            " err: (window.__APP__ && window.__APP__.error) || null,"
            " buildMs: (window.__APP__ && window.__APP__.lastBuildMs) || null,"
            " keys: window.__APP__ ? Object.keys(window.__APP__) : null})"
        )
        # SwiftShader 软渲染下页面合成可能明显慢于默认 30s，这里放宽
        page.screenshot(path=str(out), timeout=120000)
        browser.close()

    httpd.shutdown()
    print(json.dumps({
        "ok": ready and not console_errors and not page_errors,
        "ready": ready,
        "secs": round(time.time() - t0, 2),
        "consoleErrors": console_errors[:10],
        "pageErrors": page_errors[:10],
        "stats": stats,
        "diag": diag,
        "out": str(out),
    }, ensure_ascii=False, indent=2))
    return 0 if (ready and not console_errors and not page_errors) else 1


if __name__ == "__main__":
    sys.exit(main())
