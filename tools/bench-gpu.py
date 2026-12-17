#!/usr/bin/env python3
"""C4 真实 GPU 性能基准：Playwright + Chromium(ANGLE/D3D11) 实测。

记录：设备/浏览器/分辨率/质量档、平均帧时间与 FPS、1% low FPS、绘制调用、
三角形数（地形/反射/水面）、构建耗时；含反射开/关对比。

用法：python tools/bench-gpu.py [--frames 180] [--out review/bench-gpu.json]
"""
import argparse
import functools
import http.server
import json
import socketserver
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent

# 真实 GPU：ANGLE + D3D11（--use-angle=d3d11 --enable-gpu），不使用 SwiftShader
GPU_ARGS = [
    "--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu",
    "--enable-webgl", "--disable-dev-shm-usage",
]

CONFIGS = [
    ("默认（1280² 地形 + LOD + 剔除 + 反射 + 水面）· 俯瞰", "capture=1&preset=overview"),
    ("关闭反射 Pass · 俯瞰", "capture=1&preset=overview&reflect=0"),
    ("关闭水面 · 俯瞰", "capture=1&preset=overview&waterOn=0"),
    ("近水视角 shore（默认全开）", "capture=1&preset=shore"),
    ("中国模板 100% · 俯瞰", "capture=1&preset=overview&template=china"),
]

GPU_QUERY = """() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return { webgl2: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
        webgl2: true,
        vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        version: gl.getParameter(gl.VERSION)
    };
}"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # noqa: A003
        pass


def serve(root):
    handler = functools.partial(QuietHandler, directory=str(root))
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, port


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", type=int, default=180)
    ap.add_argument("--width", type=int, default=1600)
    ap.add_argument("--height", type=int, default=900)
    ap.add_argument("--out", default="review/bench-gpu.json")
    ap.add_argument("--query-extra", default="", help="附加到每个 URL 的查询串（如 &seed=2）")
    args = ap.parse_args()

    httpd, port = serve(ROOT)
    base = f"http://127.0.0.1:{port}/index.html"
    out = ROOT / args.out
    out.parent.mkdir(parents=True, exist_ok=True)

    rows = []
    info = {}
    with sync_playwright() as p:
        for name, query in CONFIGS:
            browser = p.chromium.launch(headless=True, args=GPU_ARGS)
            page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
            errors, warnings = [], []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: warnings.append(m.text) if m.type == "error" else None)
            page.goto(base + "?" + query + args.query_extra, wait_until="load")
            page.wait_for_function("window.__READY__ === true", timeout=60000)
            if not info:
                info = {
                    "gpu": page.evaluate(GPU_QUERY),
                    "browser": browser.version,
                    "userAgent": page.evaluate("navigator.userAgent"),
                    "viewport": f"{args.width}x{args.height}",
                    "framesPerConfig": args.frames,
                }
            result = page.evaluate(
                "async (frames) => { const r = await window.__APP__.bench(frames);"
                " r.buildMs = window.__APP__.lastBuildMs; return r; }",
                args.frames,
            )
            st = result["stats"]
            rows.append({
                "配置": name,
                "平均帧时间 ms": result["avgMs"],
                "平均 FPS": result["fps"],
                "1% low 帧时间 ms": result["low1Ms"],
                "1% low FPS": result["low1Fps"],
                "地形三角形": st["triangles"],
                "反射三角形": st["reflectionTriangles"],
                "三角形合计": st["triangles"] + st["reflectionTriangles"],
                "绘制调用": st["drawCalls"],
                "绘制分块": st["drawnChunks"],
                "剔除分块": st["culledChunks"],
                "LOD 分布": st["levels"],
                "构建 ms": result["buildMs"],
                "错误": len(errors),
            })
            print(json.dumps(rows[-1], ensure_ascii=False))
            browser.close()

    httpd.shutdown()
    payload = {"info": info, "rows": rows}
    out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nGPU: {info.get('gpu', {}).get('renderer')}")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
