#!/usr/bin/env python3
"""把 tools/probe-height.mjs --dump 写出的 Float32 高度场渲染成山体阴影图（无需 WebGL）。

用法：
  node tools/probe-height.mjs --dump
  python tools/probe-hillshade.py [输出 png]
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent


def main() -> int:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "shots/probe-hillshade.png"
    if not out.is_absolute():
        out = ROOT / out
    bin_path = ROOT / "shots/probe-height.bin"
    raw = np.fromfile(bin_path, dtype=np.float32)
    n = int(round(np.sqrt(raw.size)))
    h = raw.reshape(n, n)
    print(f"grid {n}x{n}  min={h.min():.1f} max={h.max():.1f}")

    # 梯度 → 法线（y 轴朝上的高度场）
    gy, gx = np.gradient(h)
    nx, ny, nz = -gx, 1.0, -gy
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx, ny, nz = nx / ln, ny / ln, nz / ln

    # 两盏方向光（西北主光 + 东南补光）合成，避免地形看起来平坦
    l1 = np.array([-0.55, 0.62, -0.55])
    l2 = np.array([0.50, 0.45, 0.72])
    d1 = np.clip(nx * l1[0] + ny * l1[1] + nz * l1[2], 0, 1)
    d2 = np.clip(nx * l2[0] + ny * l2[1] + nz * l2[2], 0, 1)
    shade = 0.28 + 0.60 * d1 + 0.18 * d2

    # 高度色带：海 → 沙滩 → 草地 → 岩 → 雪（逐通道 np.interp）
    xs = [-30.0, 0.0, 2.0, 12.0, 45.0, 72.0]
    stops = [
        (0.02, 0.10, 0.22),
        (0.16, 0.34, 0.40),
        (0.72, 0.66, 0.46),
        (0.20, 0.36, 0.16),
        (0.36, 0.32, 0.28),
        (0.90, 0.92, 0.96),
    ]
    col = np.stack([np.interp(h, xs, [c[i] for c in stops]) for i in range(3)], axis=-1)

    img = np.clip(col * shade[..., None], 0, 1)
    img8 = (np.power(img, 1 / 1.6) * 255).astype(np.uint8)
    Image.fromarray(img8).resize((768, 768), Image.NEAREST).save(out)
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
