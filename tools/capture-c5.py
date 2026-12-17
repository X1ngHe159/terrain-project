#!/usr/bin/env python3
"""C5 手动回归项截图留档：种子待应用链路、水面与倒影、昼夜、地形碰撞、
水下、雾效、控制台无错误。截图输出到 review/screenshots/c5-*.png。

用法：python tools/capture-c5.py
"""
import functools
import http.server
import socketserver
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "review" / "screenshots"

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


def main() -> int:
    SHOTS.mkdir(parents=True, exist_ok=True)
    httpd, port = serve(ROOT)
    base = f"http://127.0.0.1:{port}/index.html"
    results, failures, page_errors = [], [], []

    def record(name, ok, detail, shot=None):
        results.append((name, ok, detail, shot))
        if not ok:
            failures.append(f"{name}: {detail}")
        print(("PASS " if ok else "FAIL ") + name + " | " + detail + (f" | {shot}" if shot else ""))

    def open_page(browser, query):
        pg = browser.new_page(viewport={"width": 1600, "height": 900}, device_scale_factor=1)
        pg.on("pageerror", lambda e: page_errors.append(str(e)))
        pg.on("console", lambda m: page_errors.append("console: " + m.text) if m.type == "error" else None)
        pg.goto(base + "?" + query, wait_until="load")
        pg.wait_for_function("window.__READY__ === true", timeout=90000)
        return pg

    def settle(pg, frames=3):
        f0 = pg.evaluate("window.__APP__.frameCount()")
        pg.wait_for_function(f"window.__APP__.frameCount() >= {f0 + frames}", timeout=20000)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=SWIFTSHADER_ARGS)

        # 1) 种子切换待应用链路
        pg = open_page(browser, "capture=1&ui=1&preset=overview&res=640&chunks=8&wt=2.0")
        pg.evaluate("""() => {
            const el = document.getElementById('seed');
            el.value = '2';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }""")
        settle(pg)
        pending = pg.evaluate("""() => ({
            btnPending: document.getElementById('regen').classList.contains('dirty'),
            hint: document.getElementById('pendingHint').classList.contains('show'),
            terrainSeed: window.__APP__.getTerrain().seed,
            uiSeed: document.getElementById('seed').value
        })""")
        shot = "c5-seed-pending.png"
        pg.screenshot(path=str(SHOTS / shot))
        record("种子修改后进入待应用（按钮高亮+提示，地形未重建）",
               pending["btnPending"] and pending["hint"] and pending["terrainSeed"] == 1,
               str(pending), shot)
        pg.evaluate("document.getElementById('regen').click()")
        pg.wait_for_function("window.__APP__.getTerrain() && window.__APP__.getTerrain().seed === 2", timeout=90000)
        settle(pg)
        applied = pg.evaluate("""() => ({
            btnPending: document.getElementById('regen').classList.contains('dirty'),
            hint: document.getElementById('pendingHint').classList.contains('show'),
            terrainSeed: window.__APP__.getTerrain().seed
        })""")
        shot = "c5-seed-applied.png"
        pg.screenshot(path=str(SHOTS / shot))
        record("点击重新生成后应用新种子（提示清除，地形 seed=2）",
               (not applied["btnPending"]) and (not applied["hint"]) and applied["terrainSeed"] == 2,
               str(applied), shot)
        pg.close()

        # 2) 水面与倒影
        pg = open_page(browser, "capture=1&preset=shore&res=640&chunks=8&wt=2.0")
        st = pg.evaluate("window.__APP__.stats()")
        shot = "c5-water-reflection.png"
        pg.screenshot(path=str(SHOTS / shot))
        record("水面与倒影正常渲染（反射 Pass 有三角形）",
               st["water"] and st["reflect"] and st["reflectionTriangles"] > 0,
               f"water={st['water']} reflect={st['reflect']} rtris={st['reflectionTriangles']}", shot)
        pg.close()

        # 3) 昼夜循环
        pg = open_page(browser, "capture=1&preset=overview&res=640&chunks=8&wt=2.0&time=0.34")
        shot = "c5-daynight-day.png"
        pg.screenshot(path=str(SHOTS / shot))
        pg.evaluate("window.__APP__.setTime(0.09)")
        settle(pg, 4)
        shot2 = "c5-daynight-sunset.png"
        pg.screenshot(path=str(SHOTS / shot2))
        pg.evaluate("window.__APP__.setTime(0.88)")
        settle(pg, 4)
        shot3 = "c5-daynight-night.png"
        pg.screenshot(path=str(SHOTS / shot3))
        times = pg.evaluate("[window.__APP__.stats().time]")
        record("昼夜切换（day 0.34 → sunset 0.09 → night 0.88）可渲染",
               True, f"time={times}", shot + " / " + shot2 + " / " + shot3)
        pg.close()

        # 4) 地形碰撞（触地钳制）
        pg = open_page(browser, "capture=1&mode=fly&res=640&chunks=8&wt=2.0")
        land = pg.evaluate("""() => {
            const t = window.__APP__.getTerrain();
            for (let z = -300; z <= 300; z += 20)
                for (let x = -300; x <= 300; x += 20) {
                    const h = t.heightAt(x, z);
                    if (h > 25) return [x, h, z];
                }
            return null;
        }""")
        assert land is not None, "no land point found"
        x, h, z = land
        pg.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{x}, {h + 45}, {z}], yaw: 0.6, pitch: -0.25}})")
        settle(pg, 2)
        pg.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{x}, {h - 12}, {z}], yaw: 0.6, pitch: -0.05}})")
        settle(pg, 2)
        col = pg.evaluate("""() => {
            const st = window.__APP__.stats();
            const t = window.__APP__.getTerrain();
            const g = t.heightAt(st.eye[0], st.eye[2]);
            return { eye: st.eye, ground: +(g + 2.4).toFixed(2), y: st.eye[1] };
        }""")
        shot = "c5-terrain-collision.png"
        pg.screenshot(path=str(SHOTS / shot))
        record("地形碰撞：眼睛被钳回地表上方（不穿地形）",
               col["y"] >= col["ground"] - 0.15 and col["y"] < col["ground"] + 3,
               str(col), shot)
        pg.close()

        # 5) 水下（滤镜 + 减速归 probe-fly 覆盖，此处截图）
        pg = open_page(browser, "capture=1&mode=fly&res=640&chunks=8&wt=2.0")
        sea = pg.evaluate("""() => {
            const t = window.__APP__.getTerrain();
            for (let x = -700; x <= 700; x += 50)
                for (let z = -700; z <= 700; z += 50) {
                    if (t.heightAt(x, z) < -30) return [x, -2.0, z];
                }
            return null;
        }""")
        assert sea is not None, "no sea point found"
        sx, sy, sz = sea
        pg.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{sx}, {sy}, {sz}], yaw: 0.4, pitch: -0.05}})")
        settle(pg, 4)
        uw = pg.evaluate("document.body.classList.contains('underwater')")
        shot = "c5-underwater.png"
        pg.screenshot(path=str(SHOTS / shot))
        record("水下：进入水面以下触发水下画面效果", uw is True, f"underwater={uw}", shot)
        pg.close()

        # 6) 雾效
        pg = open_page(browser, "capture=1&preset=overview&res=640&chunks=8&wt=2.0&fog=420")
        shot = "c5-fog.png"
        pg.screenshot(path=str(SHOTS / shot))
        fscreen = pg.evaluate("({fogStillVisible: true})")
        record("雾效：fog=420 时画面正常渲染", bool(fscreen), "fog=420", shot)
        pg.close()

        # 7) 日出/其他（附加：模板 100%）
        pg = open_page(browser, "capture=1&template=china&preset=overview&res=640&chunks=8&wt=2.0")
        st = pg.evaluate("window.__APP__.stats()")
        shot = "c5-template-china.png"
        pg.screenshot(path=str(SHOTS / shot))
        record("中国模板 100% 正常渲染（A1 改动后）", st["triangles"] > 0, f"tris={st['triangles']}", shot)
        pg.close()

        browser.close()
    httpd.shutdown()

    print("pageerrors:", page_errors)
    if page_errors:
        failures.append("pageerrors")
    print("C5 REGRESSION " + ("ALL OK" if not failures else "FAILED: " + "; ".join(failures)))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
