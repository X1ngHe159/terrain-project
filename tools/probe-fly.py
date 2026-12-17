# 漫游专项回归（19 项，定步长确定性模拟）：python3 tools/probe-fly.py
# 移动语义（v1.4.4 起）：局部坐标轴 x=当前视线方向（含俯仰），y=视角左方，z=世界上方
#   W=x+  S=x-  A=y+  D=y-  Space=z+  Ctrl(或 C)=z-
# 依赖：pip install playwright && python3 -m playwright install chromium
import functools, http.server, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 8985
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
httpd = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()

errs = []
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, args=[
        '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist', '--enable-webgl', '--disable-dev-shm-usage'])
    page = browser.new_page(viewport={'width': 960, 'height': 600})
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto(f'http://127.0.0.1:{PORT}/index.html?res=320&chunks=8&size=1200', wait_until='load')
    page.wait_for_function('window.__APP__.terrainInfo()', timeout=180000)

    def eye():
        return page.evaluate('window.__APP__.stats().eye')

    def keys_on(*codes):
        page.evaluate(f"() => {{ for (const c of {list(codes)}) window.__APP__.camera.keys[c] = true; }}")

    def keys_off(*codes):
        page.evaluate(f"() => {{ for (const c of {list(codes)}) window.__APP__.camera.keys[c] = false; }}")

    def step(frames=60, dt=1/60):
        page.evaluate(f'window.__APP__.camStep({frames}, {dt})')

    def find_point(pred):
        return page.evaluate(f"""() => {{
          const t = window.__APP__.getTerrain();
          for (let x = -450; x <= 450; x += 15)
            for (let z = -450; z <= 450; z += 15) {{
              const h = t.heightAt(x, z);
              if ({pred}) return [x, h, z];
            }}
          return null;
        }}""")
    land = find_point('h > 8')
    sea = find_point('h < -8')
    assert land and sea, '未找到陆地/海面测试点'

    # T1 W 前进（yaw=0,pitch=0 → x 轴 = +z）：陆地出生贴地走
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('KeyW'); step(60); keys_off('KeyW'); e1 = eye()
    print(f"[T1] W 前进: dz={e1[2]-e0[2]:+.1f} dx={e1[0]-e0[0]:+.1f}（15~22 / ≈0）")
    assert 14 < e1[2] - e0[2] < 23 and abs(e1[0] - e0[0]) < 1

    # T1b W 沿视线方向（含俯仰）：pitch=+0.5 抬升前进，pitch=-0.5 俯冲前进
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 120}, {land[2]}], yaw: 0, pitch: 0.5}})")
    e0 = eye(); keys_on('KeyW'); step(60); keys_off('KeyW'); e1 = eye()
    dy, dz = e1[1] - e0[1], e1[2] - e0[2]
    print(f"[T1b] W 仰视上升: dy={dy:+.1f} dz={dz:+.1f} ratio={dy/dz:.2f}（≈tan0.5=0.55）")
    assert dy > 5 and dz > 8 and abs(dy / dz - 0.5463) < 0.08
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 120}, {land[2]}], yaw: 0, pitch: -0.5}})")
    e0 = eye(); keys_on('KeyW'); step(60); keys_off('KeyW'); e1 = eye()
    dy, dz = e1[1] - e0[1], e1[2] - e0[2]
    print(f"[T1c] W 俯视下降: dy={dy:+.1f} dz={dz:+.1f} ratio={dy/dz:.2f}（≈-0.55）")
    assert dy < -5 and dz > 8 and abs(dy / dz + 0.5463) < 0.08

    # T2 A 左移（y 轴 = 视角左方；yaw=0 时左方 = +x）；T2b D 右移 = -x
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('KeyA'); step(60); keys_off('KeyA'); e1 = eye()
    print(f"[T2] A 左移: dx={e1[0]-e0[0]:+.1f}（+14~+23） dz={e1[2]-e0[2]:+.1f}")
    assert 14 < e1[0] - e0[0] < 23 and abs(e1[2] - e0[2]) < 1
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('KeyD'); step(60); keys_off('KeyD'); e1 = eye()
    print(f"[T2b] D 右移: dx={e1[0]-e0[0]:+.1f}（-23~-14）")
    assert -23 < e1[0] - e0[0] < -14

    # T3 Ctrl 下降（z 轴负向）；T3b C 别名下降；起点抬到地表+40 避免贴地钳制
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 40}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('ControlLeft'); step(60); keys_off('ControlLeft'); e1 = eye()
    print(f"[T3] Ctrl 下降: dy={e1[1]-e0[1]:+.1f}（-20~-14）")
    assert -20 < e1[1] - e0[1] < -14
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 40}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('KeyC'); step(60); keys_off('KeyC'); e1 = eye()
    print(f"[T3b] C 别名下降: dy={e1[1]-e0[1]:+.1f}（-20~-14）")
    assert -20 < e1[1] - e0[1] < -14

    # T3c Shift 疾跑
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('KeyW', 'ShiftLeft'); step(60); keys_off('KeyW', 'ShiftLeft'); e1 = eye()
    print(f"[T3c] Shift 疾跑: dz={e1[2]-e0[2]:+.1f}（40~58）")
    assert 35 < e1[2] - e0[2] < 58

    # T3d Space 上升（z 轴正向）
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 40}, {land[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('Space'); step(60); keys_off('Space'); e1 = eye()
    print(f"[T3d] Space 上升: dy={e1[1]-e0[1]:+.1f}（+14~+20）")
    assert 14 < e1[1] - e0[1] < 21

    # T4 焦点在滑条：按键不进相机、不改值
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    page.evaluate("() => { window.__APP__.camera.vel = [0,0,0]; }")
    page.focus('#fogFar')
    e0 = eye(); fog0 = page.evaluate("document.getElementById('fogFar').value")
    page.keyboard.down('KeyW'); page.wait_for_timeout(300); page.keyboard.up('KeyW')
    keyset = page.evaluate("window.__APP__.camera.keys['KeyW'] || false")
    step(30); e1 = eye(); fog1 = page.evaluate("document.getElementById('fogFar').value")
    print(f"[T4] 焦点隔离: keys.KeyW={keyset} dz={e1[2]-e0[2]:+.2f} fog 不变={fog0 == fog1}")
    assert not keyset and abs(e1[2] - e0[2]) < 0.5 and fog0 == fog1

    # T5 海拔上限 600
    page.evaluate("window.__APP__.setCamera({mode:'fly', eye:[0, 590, 0], yaw: 0, pitch: 0})")
    keys_on('Space'); step(600); e1 = eye(); keys_off('Space')
    print(f"[T5] 海拔上限: y={e1[1]:.1f}（≤ 600.1）")
    assert e1[1] <= 600.1

    # T5b 自由飞行悬停：高空松手不自动下落；T5c 触地表即停（不穿地形）
    page.evaluate("window.__APP__.setCamera({mode:'fly', eye:[0, 300, 0], yaw: 0, pitch: 0})")
    step(400)
    hov = page.evaluate('window.__APP__.camera.eye[1]')
    print(f"[T5b] 悬停: eye.y={hov:.2f}（≈300，不自动落回）")
    assert abs(hov - 300) < 0.5
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] - 12}, {land[2]}], yaw: 0, pitch: 0}})")
    step(2)
    g = page.evaluate('window.__APP__.camera.eye[1]')
    ground = page.evaluate("window.__APP__.getTerrain().heightAt(%f,%f) + window.__APP__.camera.eyeHeight" % (land[0], land[2]))
    print(f"[T5c] 触地钳制: eye.y={g:.2f} 地表+2.4={ground:.2f}")
    assert abs(g - ground) < 0.5

    # T6 未锁定拖拽转视角（回退路径）
    page.evaluate("window.__APP__.setCamera({mode:'fly', eye:[0, 120, 0], yaw: 0, pitch: 0})")
    page.mouse.move(480, 300)
    page.mouse.down(); page.mouse.move(560, 300, steps=5); page.mouse.up()
    step(10)
    yaw1 = page.evaluate('window.__APP__.camera.yaw')
    lock1 = page.evaluate('document.pointerLockElement !== null')
    print(f"[T6] 拖拽转视角: yaw={yaw1:.2f} lock={lock1}")
    assert yaw1 < -0.2 and not lock1

    # T7 点击锁定 / 锁定转视角 / 退出清键 / 提示条
    page.mouse.click(480, 300)
    page.wait_for_timeout(400)
    lock2 = page.evaluate('document.pointerLockElement !== null')
    print(f"[T7] 点击锁定: {lock2}")
    if lock2:
        yawA = page.evaluate('window.__APP__.camera._yawT')
        page.mouse.move(500, 300); page.mouse.move(560, 300)
        yawB = page.evaluate('window.__APP__.camera._yawT')
        assert yawB < yawA
        print('[T7b] 锁定转视角 ok')
        page.keyboard.down('KeyW')
        page.keyboard.press('Escape')
        page.wait_for_timeout(300)
        page.evaluate('document.exitPointerLock()')   # 无头合成 ESC 不触发浏览器层退出
        page.wait_for_timeout(300)
        lock3 = page.evaluate('document.pointerLockElement !== null')
        wk = page.evaluate("window.__APP__.camera.keys['KeyW'] || false")
        pl = page.evaluate("document.body.classList.contains('pointer-locked')")
        print(f"[T7c] 退出清键: lock={lock3} KeyW={wk} 提示条清除={not pl}")
        assert not lock3 and not wk and not pl
    else:
        print('[T7] 无头不支持指针锁定 —— 拖拽回退已验证')

    # T8 orbit 残留清理（applyPose 走 setMode）
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    keys_on('KeyW', 'ShiftLeft'); step(60); keys_off('KeyW', 'ShiftLeft')
    page.evaluate("window.__APP__.setCamera({mode:'orbit', target:[0,40,0], dist: 800, pol: 0.6, az: 0.3})")
    st = page.evaluate("() => { const c = window.__APP__.camera; return {fov: c.fov, vx: c.vel[0], vy: c.vel[1], vz: c.vel[2]}; }")
    print(f"[T8] orbit 残留: fov={st['fov']:.3f}（=1.047） vel=({st['vx']:.2f},{st['vy']:.2f},{st['vz']:.2f})")
    assert abs(st['fov'] - 1.0472) < 0.01 and abs(st['vx']) < 0.01 and abs(st['vy']) < 0.01 and abs(st['vz']) < 0.01

    # T9 水下减速
    page.evaluate("() => { window.__APP__.camera.waterLevel = 0; }")
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{sea[0]}, {sea[1] + 2.4}, {sea[2]}], yaw: 0, pitch: 0}})")
    e0 = eye(); keys_on('KeyW'); step(60); keys_off('KeyW'); e1 = eye()
    page.evaluate(f"window.__APP__.setCamera({{mode:'fly', eye:[{land[0]}, {land[1] + 2.4}, {land[2]}], yaw: 0, pitch: 0}})")
    ea = eye(); keys_on('KeyW'); step(60); keys_off('KeyW'); eb = eye()
    du, da = e1[2] - e0[2], eb[2] - ea[2]
    print(f"[T9] 水下减速: 水下={du:.1f} 水上={da:.1f}（水下 ≈55%）")
    assert du < da * 0.75

    # T10 fly 出生自动寻陆
    page.evaluate("window.__APP__.camera.setMode('orbit', window.__APP__.getTerrain())")
    page.evaluate("window.__APP__.camera.setMode('fly', window.__APP__.getTerrain())")
    st = page.evaluate("() => { const c = window.__APP__.camera; const t = window.__APP__.getTerrain(); return {eye: c.eye, ground: t.heightAt(c.eye[0], c.eye[2])}; }")
    print(f"[T10] 出生寻陆: eye={st['eye']} 地面={st['ground']:.1f}（eye.y>3 且近地表）")
    assert st['eye'][1] > 3 and abs(st['eye'][1] - (st['ground'] + 3.4)) < 6

    browser.close()
httpd.shutdown()
print('pageerrors:', errs[:5])
print('FLY REGRESSION ALL OK')
