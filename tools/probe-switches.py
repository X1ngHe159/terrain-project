#!/usr/bin/env python3
"""C3 接口级回归：水面 / 倒影开关互不干扰。

验证：
  - APP.setReflection(false) 只关反射通道：水面仍在、倒影消失、反射三角形=0；
  - APP.setReflection(true) 倒影恢复；
  - APP.setWater(false) 只关水面（反射 Pass 随之跳过）；
  - 反射关闭时水面仍在动画（非 capture 模式两帧对比）；
  - 面板复选框点击与 APP 状态、点击后同步一致；
  - URL 参数 reflect=0 / waterOn=0 初始状态正确。

用法：python tools/probe-switches.py
"""
import functools
import http.server
import io
import socketserver
import sys
import threading

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = __import__("pathlib").Path(__file__).resolve().parent.parent

SWIFTSHADER_ARGS = [
    "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist", "--enable-webgl", "--disable-dev-shm-usage",
]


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


def png(page):
    return np.asarray(Image.open(io.BytesIO(page.screenshot())).convert("RGB"), dtype=np.int16)


def diff_frac(a, b, thresh=20):
    d = np.abs(a - b).max(axis=2)
    return float((d > thresh).mean())


def main() -> int:
    httpd, port = serve(ROOT)
    base = f"http://127.0.0.1:{port}/index.html"
    failures, checks = [], []

    def check(name, cond, info=""):
        checks.append((name, bool(cond), info))
        if not cond:
            failures.append(f"{name} {info}")

    def state(page):
        return page.evaluate("""() => {
            const s = window.__APP__.stats();
            return { water: s.water, reflect: s.reflect, rtris: s.reflectionTriangles,
                     tris: s.triangles, draws: s.drawCalls,
                     reflectChk: document.getElementById('reflect').checked,
                     waterChk: document.getElementById('waterOn').checked };
        }""")

    def settle(page, frames=3):
        """等到渲染循环至少前进 frames 帧（软件渲染帧时间可能 100ms+，不能靠固定 sleep）。"""
        f0 = page.evaluate("window.__APP__.frameCount()")
        page.wait_for_function(f"window.__APP__.frameCount() >= {f0 + frames}", timeout=15000)

    page_errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=SWIFTSHADER_ARGS)
        page = browser.new_page(viewport={"width": 1280, "height": 720})
        page.on("pageerror", lambda e: page_errors.append(str(e)))

        # ---------- capture 模式：开关与像素级差异 ----------
        page.goto(base + "?capture=1&preset=shore&wt=2.0&res=640&chunks=8", wait_until="load")
        page.wait_for_function("window.__READY__ === true", timeout=60000)
        s0 = state(page)
        check("初始：水面开", s0["water"] is True, s0)
        check("初始：倒影开", s0["reflect"] is True, s0)
        check("初始：反射 Pass 在工作", s0["rtris"] > 0, f"rtris={s0['rtris']}")
        check("初始：勾选框 reflect=on", s0["reflectChk"] is True, s0)
        img0 = png(page)

        # 关反射：水面保留、倒影消失
        page.evaluate("window.__APP__.setReflection(false)")
        settle(page)
        s1 = state(page)
        check("关反射：water 仍为 true", s1["water"] is True, s1)
        check("关反射：reflect=false", s1["reflect"] is False, s1)
        check("关反射：反射三角形=0", s1["rtris"] == 0, f"rtris={s1['rtris']}")
        check("关反射：勾选框同步取消", s1["reflectChk"] is False, s1)
        check("关反射：绘制调用减少", s1["draws"] < s0["draws"], f"{s0['draws']} -> {s1['draws']}")
        img1 = png(page)
        change_reflect = diff_frac(img0, img1)
        check("关反射：画面发生变化（倒影去除）", change_reflect > 0.02, f"changed={change_reflect:.3f}")

        # 关水面：水面确实消失（与关反射画面不同）
        page.evaluate("window.__APP__.setWater(false)")
        settle(page)
        s2 = state(page)
        check("关水面：water=false", s2["water"] is False, s2)
        check("关水面：勾选框同步取消", s2["waterChk"] is False, s2)
        check("关水面：反射三角形=0", s2["rtris"] == 0, f"rtris={s2['rtris']}")
        img2 = png(page)
        change_water = diff_frac(img1, img2)
        check("关水面：与「仅关反射」画面不同（水面确实还在过）", change_water > 0.02, f"changed={change_water:.3f}")

        # 开水面 + 关反射：水面应回来（与 img1 相同量级），倒影仍关
        page.evaluate("window.__APP__.setWater(true)")
        settle(page)
        s3 = state(page)
        check("开水面(反射仍关)：water=true reflect=false", s3["water"] is True and s3["reflect"] is False, s3)
        check("开水面(反射仍关)：反射三角形仍=0", s3["rtris"] == 0, f"rtris={s3['rtris']}")
        img3 = png(page)
        check("开水面(反射仍关)：画面回到无倒影的水面（与 img1 接近）", diff_frac(img1, img3) < 0.02, f"diff={diff_frac(img1, img3):.3f}")
        check("开水面(反射仍关)：与关水面画面不同", diff_frac(img2, img3) > 0.02, f"diff={diff_frac(img2, img3):.3f}")

        # 重新打开反射：倒影恢复
        page.evaluate("window.__APP__.setReflection(true)")
        settle(page)
        s4 = state(page)
        check("开反射：reflect=true", s4["reflect"] is True, s4)
        check("开反射：反射 Pass 恢复", s4["rtris"] > 0, f"rtris={s4['rtris']}")
        check("开反射：勾选框同步勾选", s4["reflectChk"] is True, s4)
        img4 = png(page)
        check("开反射：画面恢复为带倒影（与 img0 接近）", diff_frac(img0, img4) < 0.02, f"diff={diff_frac(img0, img4):.3f}")

        # 复选框点击
        page.evaluate("document.getElementById('reflect').click()")
        settle(page)
        s5 = state(page)
        check("点击 reflect 复选框 → 仅倒影关", s5["reflect"] is False and s5["water"] is True, s5)
        check("点击 reflect 复选框 → 反射三角形=0", s5["rtris"] == 0, f"rtris={s5['rtris']}")
        page.evaluate("document.getElementById('reflect').click()")
        settle(page)
        page.evaluate("document.getElementById('waterOn').click()")
        settle(page)
        s6 = state(page)
        check("点击 waterOn 复选框 → 仅水面关", s6["water"] is False and s6["reflect"] is True, s6)
        check("点击 waterOn 后反射三角形=0", s6["rtris"] == 0, f"rtris={s6['rtris']}")
        check("点击 waterOn 后绘制调用减少", s6["draws"] < s4["draws"], f"{s4['draws']} -> {s6['draws']}")
        page.close()

        # ---------- URL 参数初始状态 ----------
        for query, exp_water, exp_reflect in [
            ("capture=1&res=640&chunks=8&reflect=0", True, False),
            ("capture=1&res=640&chunks=8&waterOn=0", False, True),
        ]:
            pg = browser.new_page(viewport={"width": 1280, "height": 720})
            pg.on("pageerror", lambda e: page_errors.append(str(e)))
            pg.goto(base + "?" + query, wait_until="load")
            pg.wait_for_function("window.__READY__ === true", timeout=60000)
            st = state(pg)
            check(f"URL {query}: water={exp_water} reflect={exp_reflect}",
                  st["water"] is exp_water and st["reflect"] is exp_reflect, st)
            pg.close()

        # ---------- 非 capture：关反射时水面仍在动画 ----------
        pg = browser.new_page(viewport={"width": 1280, "height": 720})
        pg.on("pageerror", lambda e: page_errors.append(str(e)))
        pg.goto(base + "?preset=shore&wt=2.0&res=640&chunks=8", wait_until="load")
        pg.wait_for_function("window.__APP__ && window.__APP__.stats().drawnChunks > 0", timeout=60000)
        pg.evaluate("window.__APP__.setReflection(false)")
        pg.wait_for_timeout(300)
        sa = png(pg)
        pg.wait_for_timeout(450)
        sb = png(pg)
        st = state(pg)
        check("非 capture 关反射：water=true reflect=false", st["water"] is True and st["reflect"] is False, st)
        check("非 capture 关反射：水面仍在动画（两帧有变化）", diff_frac(sa, sb) > 0.002, f"changed={diff_frac(sa, sb):.4f}")
        pg.close()
        browser.close()

    httpd.shutdown()
    for name, ok, info in checks:
        print(("PASS " if ok else "FAIL ") + name + (f"  | {info}" if info != "" else ""))
    print("pageerrors:", page_errors)
    if page_errors:
        failures.append("pageerrors")
    print("SWITCHES REGRESSION " + ("ALL OK" if not failures else "FAILED: " + "; ".join(failures)))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
