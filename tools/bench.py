#!/usr/bin/env python3
"""性能基准：用 Playwright + SwiftShader 在无头 Chromium 里跑各配置的帧时间，
输出 JSON 表格（README / PPT 用）。

用法：
  python tools/bench.py                # 全部配置
  python tools/bench.py --frames 60    # 指定每档帧数
"""
import argparse
import functools
import http.server
import json
import socket
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent

CONFIGS = [
    ("默认（LOD+剔除+反射+水面）", "capture=1&preset=overview"),
    ("关闭反射 Pass", "capture=1&preset=overview&reflect=0"),
    ("关闭水面", "capture=1&preset=overview&waterOn=0"),
    ("关闭视锥剔除", "capture=1&preset=overview&cull=0"),
    ("LOD 全部细则 (bias=3)", "capture=1&preset=overview&lodBias=3"),
    ("LOD 全部粗级 (bias=0.15)", "capture=1&preset=overview&lodBias=0.15"),
    ("近水视角 shore", "capture=1&preset=shore"),
]


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", type=int, default=90)
    ap.add_argument("--out", default="shots/bench.json")
    args = ap.parse_args()

    port = free_port()
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    rows = []
    with sync_playwright() as p:
        for name, query in CONFIGS:
            browser = p.chromium.launch(headless=True, args=[
                "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
                "--ignore-gpu-blocklist", "--enable-webgl", "--disable-dev-shm-usage",
            ])
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"http://127.0.0.1:{port}/index.html?{query}", wait_until="load")
            page.wait_for_function("window.__READY__ === true", timeout=60000)
            result = page.evaluate(
                "async (frames) => { const r = await window.__APP__.bench(frames);"
                " r.buildMs = window.__APP__.lastBuildMs; return r; }",
                args.frames,
            )
            stats = result["stats"]
            rows.append({
                "配置": name,
                "平均帧时间 ms": result["avgMs"],
                "FPS": result["fps"],
                "地形三角形": stats["triangles"],
                "反射三角形": stats["reflectionTriangles"],
                "绘制分块": stats["drawnChunks"],
                "剔除分块": stats["culledChunks"],
                "LOD 分布": stats["levels"],
                "构建 ms": result["buildMs"],
                "错误": len(errors),
            })
            print(json.dumps(rows[-1], ensure_ascii=False))
            browser.close()

    httpd.shutdown()
    out = ROOT / args.out
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nwrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
