"""移动端触摸交互 + 操作提示折叠回归探针。

在 390x844、DPR 2、has_touch / is_mobile 的 Chromium 上下文里用 CDP 派发真实
touchStart / touchMove / touchEnd，验证：
  1. 触屏设备默认折叠底部操作提示，点击 #hintToggle 可展开 / 收起并写入 localStorage；
  2. 单指拖拽画布旋转轨道相机（azimuth / polar 变化）；
  3. 双指捏合缩放（distance 变化）；
  4. 窄屏左上「参数面板」按钮打开 / 收起面板；
  5. 切到第一人称漫游后右下触摸键盘显示且可用：按住 KeyW 时相机 eye 移动，画布拖拽改变 yaw；
  6. 全程无 console error / pageerror。
输出 review/screenshots/mobile-regression.png。"""
import functools
import http.server
import json
import socketserver
import threading
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SWIFT = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
         "--ignore-gpu-blocklist", "--enable-webgl", "--disable-dev-shm-usage"]


class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), functools.partial(H, directory=str(ROOT)))
    httpd.daemon_threads = True
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/index.html?capture=1&ui=1&time=0.95&seed=1"
    fails = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=SWIFT)
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  has_touch=True, is_mobile=True)
        page = ctx.new_page()
        errs = []
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(url, wait_until="load")
        page.wait_for_function("() => window.__READY__ === true", timeout=60000)
        page.wait_for_timeout(600)

        # 1. 提示默认折叠，可展开 / 收起并记忆
        before = page.evaluate("() => { const s=document.getElementById('hint'); return {disp:getComputedStyle(s).display, btn:document.getElementById('hintToggle').textContent, bodyTouch:document.body.classList.contains('touch')}; }")
        page.tap("#hintToggle")
        page.wait_for_timeout(200)
        after = page.evaluate("() => { const s=document.getElementById('hint'); return {disp:getComputedStyle(s).display, btn:document.getElementById('hintToggle').textContent, stored:localStorage.getItem('terrain.hintCollapsed')}; }")
        page.tap("#hintToggle")
        page.wait_for_timeout(200)
        again = page.evaluate("() => getComputedStyle(document.getElementById('hint')).display")
        hint = {"before": before, "collapsed": after, "expandedAgain": again}
        print("HINT", json.dumps(hint, ensure_ascii=True))
        if before["disp"] != "none" or after["disp"] == "none" or again != "none":
            fails.append("hint toggle")

        # 2. 单指拖拽旋转轨道相机
        st0 = page.evaluate("() => { const c=window.__APP__.camera; return {az:c.azimuth, pol:c.polar, dist:c.distance}; }")
        cdp = ctx.new_cdp_session(page)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 330, "y": 560, "id": 1}]})
        for i in range(1, 6):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": 330 + i * 12, "y": 560 + i * 4, "id": 1}]})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(400)
        st1 = page.evaluate("() => { const c=window.__APP__.camera; return {az:c.azimuth, pol:c.polar, dist:c.distance}; }")

        # 3. 双指捏合缩放
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 300, "y": 520, "id": 1}, {"x": 370, "y": 520, "id": 2}]})
        for i in range(1, 6):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": 300 - i * 8, "y": 520, "id": 1}, {"x": 370 + i * 8, "y": 520, "id": 2}]})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(400)
        st2 = page.evaluate("() => { const c=window.__APP__.camera; return {az:c.azimuth, pol:c.polar, dist:c.distance}; }")
        orbit = {"st0": st0, "st1": st1, "st2": st2}
        print("ORBIT_DRAG", json.dumps(orbit, ensure_ascii=True))
        if abs(st1["az"] - st0["az"]) < 0.05 or abs(st1["pol"] - st0["pol"]) < 0.03 or st2["dist"] >= st1["dist"] * 0.9:
            fails.append("orbit touch drag / pinch")

        # 4. 窄屏参数面板按钮
        page.tap("#panelToggle")
        page.wait_for_timeout(200)
        panel_open = page.evaluate("() => document.body.classList.contains('panel-open') && getComputedStyle(document.getElementById('panel')).display !== 'none'")
        page.select_option("#camMode", "fly")
        page.wait_for_timeout(300)
        page.tap("#panelToggle")
        page.wait_for_timeout(300)
        panel_closed = page.evaluate("() => !document.body.classList.contains('panel-open') && getComputedStyle(document.getElementById('panel')).display === 'none'")
        if not panel_open or not panel_closed:
            fails.append("panel toggle")

        # 5. 漫游模式触摸键盘
        pad_disp = page.evaluate("() => getComputedStyle(document.getElementById('touchPad')).display")
        eye0 = page.evaluate("() => window.__APP__.camera.eye.slice()")
        box = page.locator('#touchPad .tbtn[data-key="KeyW"]').bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        hit = page.evaluate("(pt) => { const e=document.elementFromPoint(pt[0],pt[1]); return e ? (e.id||e.className) : null; }", [cx, cy])
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": cx, "y": cy, "id": 1}]})
        page.wait_for_timeout(150)
        keys = page.evaluate("() => Object.assign({}, window.__APP__.camera.keys)")
        page.wait_for_timeout(900)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(300)
        eye1 = page.evaluate("() => window.__APP__.camera.eye.slice()")
        moved = sum((eye1[i] - eye0[i]) ** 2 for i in range(3)) ** 0.5
        yaw0 = page.evaluate("() => window.__APP__.camera.yaw")
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 320, "y": 420, "id": 1}]})
        for i in range(1, 6):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": 320 + i * 14, "y": 420, "id": 1}]})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(400)
        yaw1 = page.evaluate("() => window.__APP__.camera.yaw")
        fly = {"padDisplay": pad_disp, "hit": hit, "keys": keys, "moved": round(moved, 4),
               "yawDelta": round(yaw1 - yaw0, 4)}
        print("FLY", json.dumps(fly, ensure_ascii=True))
        if pad_disp != "flex" or hit != "tbtn" or not keys.get("KeyW") or moved < 0.1 or abs(yaw1 - yaw0) < 0.05:
            fails.append("fly touch pad / drag")

        print("ERRORS", errs)
        if errs:
            fails.append("console/page errors")

        out = ROOT / "review" / "screenshots" / "mobile-regression.png"
        out.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out))
        browser.close()

    if fails:
        print("MOBILE REGRESSION FAILED:", ", ".join(fails))
        sys.exit(1)
    print("MOBILE REGRESSION ALL OK")


if __name__ == "__main__":
    main()
