#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fetch-dem.py — 构建真实高程模板数据（可复现）

从 Mapzen / Amazon Web Services Open Data 的 Terrain Tiles（Terrarium 编码，
https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png）下载
中国 / 日本 / 阿尔卑斯 / 落基山四个区域的 z=6 瓦片，拼成高程拼图，按模板网格
重采样，归一化到世界高度（海洋 -0.30..≈0，陆地 0..1），并派生 detail 遮罩，
量化后写入 src/templates-data.js，最后调用 tools/template-preview.mjs 渲染预览。

用法：
    python tools/fetch-dem.py                 # 全量：下载/缓存 → 生成数据 → 渲染预览
    python tools/fetch-dem.py --only china    # 只重建/重渲染一个模板（其余数据保留）
    python tools/fetch-dem.py --no-preview    # 只生成 src/templates-data.js
    python tools/fetch-dem.py --no-download   # 不联网：仅用已有瓦片/网格缓存重算
    python tools/fetch-dem.py --force         # 忽略网格缓存，重新拼接瓦片

参数（bbox / gamma / falloff / detail 权重）集中在 TEMPLATES 里，可复现调参。
投影：经度线性（u = 0 西 → 1 东），纬度按 Web Mercator 线性（v = 0 北 → 1 南，
与瓦片投影一致，保形、形变≈真实）。世界 2000m 见方，模板坐标 (u,v) 直接对应
世界归一化坐标。

数据来源与许可（写入 templates-data.js 元数据，供 README 引用）：
  - Mapzen / Tilezen Terrain Tiles（Tilezen/Joerd 管线），托管于 AWS Open Data
    （elevation-tiles-prod），Terrarium 编码；合成自 SRTM (NASA)、ETOPO1 (NOAA)、
    USGS NED/3DEP、GMTED2010、GEBCO 等公开数据集。
  - 仅取高程数值，不使用瓦片底图样式；本文件与生成数据仅用于课程演示。
"""
from __future__ import annotations

import argparse
import base64
import glob
import json
import math
import os
import sys
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TILE_SIZE = 256
WORLD_SIZE = 2000.0                       # 世界边长（米），仅用于说明；模板只输出归一化 h
H_MIN, H_MAX = -0.30, 1.00                # 世界高度范围：海洋 -0.30，陆地峰值 1.0
SEA_SURFACE = -0.012                      # 海面浅水上限（紧贴海岸，略低于 0）

# ---------------------------------------------------------------------------
# 模板配置
#   bbox  : (lonW, latS, lonE, latN)，单位度
#   gamma : 陆地归一化指数 h = (e/Emax)^gamma（<1 抬升低地，让平原/盆地在 130m 垂直尺度下可见）
#   edge  : 盒式 falloff (d0, d1)：d<d0 严格 -0.30，d>d1 完整真实高程
#   detail: (base, w_grad, w_range)：detail = base + w_grad*|∇h| + w_range*range5x5
# ---------------------------------------------------------------------------
TEMPLATES = [
    dict(
        id="china", name="中国大陆（东亚大陆）",
        bbox=(69.0, 12.0, 139.0, 59.0), zoom=6, grid=320, gamma=0.80,
        edge=(0.045, 0.11), detail=(0.06, 2.4, 1.3),
        note="含台湾、海南、渤海/黄海/东海/南海及东北（鸡头/漠河）；西/北/西南为邻国陆地（蒙古/西伯利亚/印度/中南半岛/朝鲜/日本西半），以边缘 falloff 平滑入海",
    ),
    dict(
        id="japan", name="日本列岛",
        bbox=(127.0, 29.0, 148.0, 47.0), zoom=6, grid=320, gamma=0.72,
        edge=(0.045, 0.11), detail=(0.06, 2.4, 1.3),
        note="北海道—本州—四国—九州弧；含日本海、太平洋；左缘含朝鲜半岛东岸（渐隐）",
    ),
    dict(
        id="alps", name="阿尔卑斯山区（欧洲）",
        bbox=(3.0, 42.5, 19.0, 49.5), zoom=6, grid=320, gamma=0.90,
        edge=(0.045, 0.11), detail=(0.06, 2.4, 1.3),
        note="阿尔卑斯弧、波河平原、亚平宁北部、亚得里亚海、法国东部（里昂/罗讷）/德国南部前陆/奥地利/斯洛文尼亚/克罗地亚/匈牙利西",
    ),
    dict(
        id="rockies", name="北美西部（落基山与大平原）",
        bbox=(-128.0, 29.0, -97.0, 51.0), zoom=6, grid=320, gamma=1.30,
        edge=(0.045, 0.11), detail=(0.06, 2.4, 1.3),
        note="太平洋海岸、喀斯喀特/内华达/盆岭、落基山、科罗拉多高原、大平原（向东缓降）；-128..-97°W 含两岸；gamma=1.30 压低中海拔，使大盆地/科罗拉多高原/高平原保持绿地、仅高山出雪",
    ),
]

DATA_HEADER = """/* 自动生成：python tools/fetch-dem.py —— 请勿手改。
 * 真实高程模板数据（Mapzen / AWS Open Data Terrain Tiles，Terrarium 编码，z=6）。
 *
 * 数据来源：
 *   Mapzen / Tilezen Terrain Tiles（Tilezen/Joerd 管线），托管于 AWS Open Data
 *   （s3://elevation-tiles-prod），Terrarium 编码：elev(m) = R*256 + G + B/256 - 32768。
 *   合成自 SRTM (NASA)、ETOPO1 (NOAA)、USGS NED/3DEP、GMTED2010、GEBCO 等公开数据集。
 *   仅使用高程数值；许可与署名说明见 README（attribution: Mapzen/Tilezen + 上述数据源）。
 *
 * 编码：
 *   height : uint16 LE，q = round((h + 0.30) / 1.30 * 65535)，h = -0.30 + q * 1.30 / 65535
 *            h 为世界归一化高度：海洋 -0.30..≈0（浅海贴近 0，深海 -0.30），陆地 0.01..1.0（峰值=1）
 *   detail : uint8，0..255 → 0..1；由真实高程的坡度与局部起伏派生，海洋≈0、平原低、山带高
 *   两个网格均为 grid×grid（行 v=0 北 → 1 南；列 u=0 西 → 1 东），行优先。
 *   falloff: d = min(u, 1-u, v, 1-v)；d<=d0 → h=-0.30；d>=d1 → 真实 h；中间 smoothstep。
 *   投影：u 按经度线性，v 按 Web Mercator 线性（与瓦片一致）。
 */
"""


# ---------------------------------------------------------------------------
# Web Mercator / 瓦片工具
# ---------------------------------------------------------------------------
def merc(lat_deg: float) -> float:
    return math.asinh(math.tan(math.radians(lat_deg)))


def lonlat_to_px(lon: float, lat: float, z: int) -> tuple[float, float]:
    n = float(TILE_SIZE) * (1 << z)
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - merc(lat) / math.pi) * 0.5 * n
    return x, y


def tile_ranges(bbox, z):
    lonW, latS, lonE, latN = bbox
    x0, y0 = lonlat_to_px(lonW, latN, z)
    x1, y1 = lonlat_to_px(lonE, latS, z)
    tx0, tx1 = int(math.floor(x0 / TILE_SIZE)), int(math.floor((x1 - 1e-6) / TILE_SIZE))
    ty0, ty1 = int(math.floor(y0 / TILE_SIZE)), int(math.floor((y1 - 1e-6) / TILE_SIZE))
    return x0, y0, x1, y1, tx0, tx1, ty0, ty1


# ---------------------------------------------------------------------------
# 瓦片下载（带磁盘缓存与重试）
# ---------------------------------------------------------------------------
def tile_path(cache_dir, z, tx, ty):
    return os.path.join(cache_dir, "tiles", str(z), str(tx), f"{ty}.png")


def fetch_tile(cache_dir, z, tx, ty, retries=4):
    path = tile_path(cache_dir, z, tx, ty)
    if os.path.exists(path) and os.path.getsize(path) > 100:
        return path, False
    url = TILE_URL.format(z=z, x=tx, y=ty)
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "terrain-project-course/1.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            if len(data) < 100:
                raise RuntimeError("empty tile")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = path + ".part"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
            return path, True
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"download failed {url}: {last}")


def decode_terrarium(path, lo=None):
    """Terrarium PNG → 高程（米）。lo 为可选下采样块尺寸（先块平均再解码以省内存）。"""
    from PIL import Image

    im = Image.open(path).convert("RGB")
    if lo and lo > 1:
        im = im.resize((im.width // lo, im.height // lo), Image.BOX)
    a = np.asarray(im, dtype=np.float32)
    return a[..., 0] * 256.0 + a[..., 1] + a[..., 2] / 256.0 - 32768.0


def build_mosaic(cfg, cache_dir, workers=8):
    """下载该模板 bbox 覆盖的全部 z 瓦片并拼成 float32 高程拼图，返回 (mosaic, x0, y0, x1, y1)。"""
    z = cfg["zoom"]
    x0, y0, x1, y1, tx0, tx1, ty0, ty1 = tile_ranges(cfg["bbox"], z)
    jobs = [(tx, ty) for tx in range(tx0, tx1 + 1) for ty in range(ty0, ty1 + 1)]
    paths = {}
    t0 = time.time()
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(fetch_tile, cache_dir, z, tx, ty): (tx, ty) for tx, ty in jobs}
        for fut in as_completed(futs):
            tx, ty = futs[fut]
            p, _new = fut.result()
            paths[(tx, ty)] = p
            done += 1
    w = (tx1 - tx0 + 1) * TILE_SIZE
    h = (ty1 - ty0 + 1) * TILE_SIZE
    mosaic = np.empty((h, w), dtype=np.float32)
    for (tx, ty), p in paths.items():
        mosaic[(ty - ty0) * TILE_SIZE:(ty - ty0 + 1) * TILE_SIZE,
               (tx - tx0) * TILE_SIZE:(tx - tx0 + 1) * TILE_SIZE] = decode_terrarium(p)
    print(f"  [{cfg['id']}] 瓦片 {len(jobs)} 张，拼图 {w}x{h}，下载/解码 {time.time() - t0:.1f}s")
    # 注意：resample 使用拼图局部像素坐标
    return mosaic, x0 - tx0 * TILE_SIZE, y0 - ty0 * TILE_SIZE, x1 - tx0 * TILE_SIZE, y1 - ty0 * TILE_SIZE


# ---------------------------------------------------------------------------
# 重采样：对每个模板网格节点取覆盖区域的像素块平均
# ---------------------------------------------------------------------------
def resample(mosaic, x0, y0, x1, y1, grid):
    h, w = mosaic.shape
    # 积分图（float64 避免累加误差）
    integ = np.zeros((h + 1, w + 1), dtype=np.float64)
    np.cumsum(mosaic, axis=0, dtype=np.float64, out=integ[1:, 1:])
    np.cumsum(integ[1:, 1:], axis=1, out=integ[1:, 1:])

    xs = np.linspace(x0, x1, grid)
    ys = np.linspace(y0, y1, grid)
    fx = (x1 - x0) / (grid - 1)
    fy = (y1 - y0) / (grid - 1)
    half_x, half_y = fx * 0.5, fy * 0.5

    def edges(centers, half, limit):
        lo = np.floor(centers - half + 0.5).astype(np.int64)
        hi = np.floor(centers + half + 0.5).astype(np.int64)
        hi = np.maximum(hi, lo + 1)
        return np.clip(lo, 0, limit), np.clip(hi, 1, limit)

    xl, xr = edges(xs, half_x, w)
    yt, yb = edges(ys, half_y, h)

    # 行列分块外积 → 每格块和（O(grid^2)，向量化）
    # S[j,i] = I[yb[j], xr[i]] - I[yt[j], xr[i]] - I[yb[j], xl[i]] + I[yt[j], xl[i]]
    A = integ[np.ix_(yb, xr)] - integ[np.ix_(yt, xr)]
    B = integ[np.ix_(yb, xl)] - integ[np.ix_(yt, xl)]
    total = A - B
    area = (yb - yt)[:, None] * (xr - xl)[None, :]
    out = total / np.maximum(area, 1)
    return out.astype(np.float32)


def load_elevation(cfg, args, cache_dir):
    """返回重采样后的高程网格（米，grid×grid）；优先使用网格缓存（.npz）。"""
    grid = cfg["grid"]
    npz = os.path.join(cache_dir, f"dem-{cfg['id']}.npz")
    if os.path.exists(npz) and not args.force:
        d = np.load(npz)
        elev = d["elev"].astype(np.float32)
        if elev.shape == (grid, grid):
            print(f"  [{cfg['id']}] 网格缓存 {npz}")
            return elev
    if args.no_download:
        raise SystemExit(f"[{cfg['id']}] 缺少网格缓存 {npz}，且指定了 --no-download")
    mosaic, x0, y0, x1, y1 = build_mosaic(cfg, cache_dir)
    elev = resample(mosaic, x0, y0, x1, y1, grid)
    os.makedirs(cache_dir, exist_ok=True)
    np.savez_compressed(npz, elev=elev)
    return elev


# ---------------------------------------------------------------------------
# 世界高度映射 + 边缘 falloff
# ---------------------------------------------------------------------------
def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def normalize(elev, cfg):
    """真实高程（米）→ 世界高度 h（-0.30..1.0）+ 边缘 falloff。返回 (h, info)。"""
    grid = cfg["grid"]
    land = elev > 0.0
    emax = float(elev[land].max()) if land.any() else 1.0
    t = np.clip(elev / emax, 0.0, 1.0)
    land_h = np.maximum(0.010, np.power(t, cfg["gamma"]))
    depth = np.maximum(-elev, 0.0)
    sea_h = np.minimum(H_MIN + 0.29 * np.exp(-depth / 250.0), SEA_SURFACE)
    h = np.where(land, land_h, sea_h).astype(np.float64)

    u = np.linspace(0.0, 1.0, grid)
    v = np.linspace(0.0, 1.0, grid)
    d = np.minimum(np.minimum(u[None, :], 1.0 - u[None, :]),
                   np.minimum(v[:, None], 1.0 - v[:, None]))
    d0, d1 = cfg["edge"]
    edge = smoothstep(d0, d1, d)
    h = H_MIN + (h - H_MIN) * edge

    info = dict(emax=emax, raw_land_pct=100.0 * float(land.mean()),
                edge_land_pct=100.0 * float((h > 0).mean()))
    return h.astype(np.float32), info


# ---------------------------------------------------------------------------
# detail 遮罩：由真实高程坡度 + 5x5 局部起伏派生（山带/高原高，平原/盆底低，海洋 0）
# ---------------------------------------------------------------------------
def compute_detail(h, cfg):
    base, w_grad, w_range = cfg["detail"]
    gx = np.zeros_like(h)
    gz = np.zeros_like(h)
    gx[:, 1:-1] = 0.5 * (h[:, 2:] - h[:, :-2])
    gx[:, 0] = h[:, 1] - h[:, 0]
    gx[:, -1] = h[:, -1] - h[:, -2]
    gz[1:-1, :] = 0.5 * (h[2:, :] - h[:-2, :])
    gz[0, :] = h[1, :] - h[0, :]
    gz[-1, :] = h[-1, :] - h[-2, :]
    g = np.hypot(gx, gz)
    win = 5
    pad = win // 2
    hp = np.pad(h, pad, mode="edge")
    sw = np.lib.stride_tricks.sliding_window_view(hp, (win, win))
    rng = sw.max(axis=(-2, -1)) - sw.min(axis=(-2, -1))
    det = base + w_grad * g + w_range * rng
    det = np.clip(det, 0.05, 1.0)
    # 海洋 → 0；近岸平滑淡出
    det = det * smoothstep(0.0, 0.03, h)
    return det.astype(np.float32)


# ---------------------------------------------------------------------------
# 量化 + base64
# ---------------------------------------------------------------------------
def b64_u16(arr):
    q = np.clip(np.rint((arr.astype(np.float64) + 0.30) / 1.30 * 65535.0), 0, 65535).astype("<u2")
    return base64.b64encode(q.tobytes()).decode("ascii")


def b64_u8(arr):
    q = np.clip(np.rint(arr.astype(np.float64) * 255.0), 0, 255).astype(np.uint8)
    return base64.b64encode(q.tobytes()).decode("ascii")


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Build real-DEM terrain templates from Terrarium tiles")
    ap.add_argument("--only", default="", help="逗号分隔模板 id，只重建这些（其余沿用已有数据）")
    ap.add_argument("--cache", default=os.path.join(tempfile.gettempdir(), "terrain-dem-cache"),
                    help="瓦片/网格缓存目录（默认系统 temp）")
    ap.add_argument("--out", default=os.path.join(ROOT, "src", "templates-data.js"))
    ap.add_argument("--force", action="store_true", help="忽略网格缓存，重新拼接瓦片")
    ap.add_argument("--no-download", action="store_true", help="不联网/不重建，仅用已有网格缓存重算")
    ap.add_argument("--no-preview", action="store_true", help="不调用 template-preview.mjs")
    ap.add_argument("--grid", type=int, default=0, help="覆盖网格尺寸（默认按配置 320）")
    ap.add_argument("--preview-n", type=int, default=512, help="预览采样分辨率（传给 template-preview）")
    args = ap.parse_args()

    cache_dir = os.path.abspath(args.cache)
    only = {s.strip() for s in args.only.split(",") if s.strip()}
    if only:
        known = {c["id"] for c in TEMPLATES}
        bad = only - known
        if bad:
            raise SystemExit(f"unknown template id: {bad}")

    print(f"数据源: {TILE_URL}")
    print(f"缓存目录: {cache_dir}")
    t_all = time.time()

    built = []   # [(cfg, h, det, info)]
    for cfg in TEMPLATES:
        if args.grid:
            cfg = dict(cfg, grid=args.grid)
        if only and cfg["id"] not in only:
            continue
        t0 = time.time()
        print(f"[{cfg['id']}] {cfg['name']} bbox={cfg['bbox']} grid={cfg['grid']}")
        elev = load_elevation(cfg, args, cache_dir)
        h, info = normalize(elev, cfg)
        det = compute_detail(h, cfg)
        built.append((cfg, h, det, info))
        land = h > 0
        print(f"  高程范围(米): {float(elev.min()):.0f}..{float(elev.max()):.0f}  Emax(陆地均值峰值)={info['emax']:.0f}m")
        print(f"  land%: 原始={info['raw_land_pct']:.1f}%  含边缘falloff={info['edge_land_pct']:.1f}%  "
              f"h max={float(h.max()):.3f}  detail: 陆地均值={float(det[land].mean()):.2f} 海洋max={float(det[~land].max()):.3f}")
        print(f"  用时 {time.time() - t0:.1f}s")

    # 写出数据（--only 时合并已有数据）
    existing = {}
    if only and os.path.exists(args.out):
        import re
        txt = open(args.out, encoding="utf-8").read()
        for m in re.finditer(r"^      (\w+): \{\n(.*?)^      \},\n", txt, re.S | re.M):
            existing[m.group(1)] = m.group(0)
    tpls = {}
    for cfg, h, det, info in built:
        tpls[cfg["id"]] = dict(
            meta=dict(id=cfg["id"], name=cfg["name"], bbox=cfg["bbox"], zoom=cfg["zoom"], grid=cfg["grid"],
                      edge=cfg["edge"], gamma=cfg["gamma"], emax=info["emax"], note=cfg["note"]),
            height_b64=b64_u16(h), detail_b64=b64_u8(det),
        )
    # 全量顺序写出；--only 时把未重建的模板块从旧文件原样带回
    order = [c["id"] for c in TEMPLATES]
    blocks = []
    for tid in order:
        if tid in tpls:
            meta = tpls[tid]["meta"]
            blocks.append(
                f"      {tid}: {{\n"
                f"        id: '{tid}', name: '{meta['name']}',\n"
                f"        bbox: [{meta['bbox'][0]}, {meta['bbox'][1]}, {meta['bbox'][2]}, {meta['bbox'][3]}],\n"
                f"        project: 'u: lon linear; v: web-mercator lat linear', zoom: {meta['zoom']}, grid: {meta['grid']},\n"
                f"        edge: [{meta['edge'][0]}, {meta['edge'][1]}], gamma: {meta['gamma']}, emaxMeters: {meta['emax']:.0f},\n"
                f"        note: '{meta['note']}',\n"
                f"        height: '{tpls[tid]['height_b64']}',\n"
                f"        detail: '{tpls[tid]['detail_b64']}',\n"
                f"      }},\n"
            )
        elif tid in existing:
            blocks.append(existing[tid])
    parts = [DATA_HEADER, "(function (global) {\n  'use strict';\n",
             "  var D = {\n",
             "    version: 1,\n",
             "    source: 'Mapzen / AWS Open Data Terrain Tiles (Terrarium, zoom 6)',\n",
             "    url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',\n",
             "    attribution: 'Terrain Tiles by Mapzen/Tilezen (AWS Open Data); derived from SRTM (NASA), ETOPO1 (NOAA), USGS NED/3DEP, GMTED2010, GEBCO and others — see README',\n",
             "    worldSize: 2000,\n",
             "    encoding: { height: 'uint16le: h = -0.30 + q * 1.30 / 65535', detail: 'uint8: d = q / 255', grid: 320 },\n",
             "    templates: {\n"]
    parts += blocks
    parts += ["    }\n  };\n", "  global.TerrainTemplatesData = D;\n",
              "})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis));\n"]
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(parts))
    size = os.path.getsize(args.out)
    print(f"写出 {os.path.relpath(args.out, ROOT)}  {size / 1024:.0f} KB")

    if not args.no_preview:
        import subprocess
        cmd = ["node", os.path.join(ROOT, "tools", "template-preview.mjs"), "--n", str(args.preview_n)]
        if only:
            cmd += ["--only", ",".join(t for t in TEMPLATES if t["id"] in only)]
        print("运行预览:", " ".join(cmd))
        rc = subprocess.call(cmd, cwd=ROOT)
        if rc != 0:
            print(f"预览脚本退出码 {rc}", file=sys.stderr)
    print(f"完成，总用时 {time.time() - t_all:.1f}s")


if __name__ == "__main__":
    main()
