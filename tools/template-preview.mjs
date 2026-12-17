#!/usr/bin/env node
// tools/template-preview.mjs —— 真实高程模板自检 / 预览（不参与运行时）
//   1) 用 vm 加载 src/noise.js + src/templates-data.js + src/templates.js（不依赖 DOM / WebGL）；
//   2) 采样每个模板的 height(u,v) / detail(u,v)，统计边界带、陆地比例、detail 分区、海洋深度、NaN；
//   3) 渲染 4 联图 → shots/tpl-<id>.png（近似 WebGL 着色 + 山体阴影）：
//        [1] 真实 DEM 宏观高度      [2] 预期集成合成（去模板域扭曲、噪声幅度 0.10）
//        [3] detail 遮罩            [4] 旧 terrain.js 公式（warp ±3.5%、det×0.26，仅对照）
//   4) 关键地名探针（真实经纬 → u,v）核对宏观格局；
//   5) 1.6M 次采样的性能测试；统计写入 shots/tpl-stats.json。
//
// 用法：node tools/template-preview.mjs [--n 512] [--only china,japan] [--no-png] [--no-perf]
import { readFileSync, writeFileSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'shots');
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes('--' + name);

const N = parseInt(opt('n', '512'), 10);
const only = opt('only', '') ? opt('only', '').split(',').map((s) => s.trim()).filter(Boolean) : null;
const noPng = flag('no-png');
const noPerf = flag('no-perf');
const SIZE = 2000;          // 世界尺寸（米），仅用于山体阴影/合成预览
const HEIGHT_SCALE = 130;   // 项目默认垂直尺度，仅用于预览
const BASE_FREQ = 0.012;    // 与 terrain.js 默认 frequency 一致
// 细节噪声幅度（合成 = macro + det * amp * (relief - 0.08)）：
const AMP_EXPECTED = 0.10;  // 预期新集成：去模板域扭曲 + 调小噪声幅度（约 0.10；lead 最终可调）
const AMP_LEGACY = 0.26;    // 旧模板分支：warp ±3.5% 模板坐标 + warp ±9% 细节域

// ---------------------------------------------------------------- 加载
const sandbox = { self: {}, console, atob, Buffer };
vm.createContext(sandbox);
for (const f of ['src/noise.js', 'src/templates-data.js', 'src/templates.js']) {
  vm.runInContext(readFileSync(join(ROOT, f), 'utf8'), sandbox, { filename: f });
}
const T = sandbox.self.TerrainTemplates;
if (!T || !Array.isArray(T.list) || typeof T.get !== 'function') {
  console.error('src/templates.js 没有导出 TerrainTemplates { list, get }');
  process.exit(1);
}
const dataRoot = sandbox.self.TerrainTemplatesData || {};
const allIds = T.list.map((t) => t.id);
const ids = only ? only.filter((id) => allIds.includes(id)) : allIds;
const templateById = {};
for (const id of allIds) templateById[id] = T.get(id);

// ---------------------------------------------------------------- 小工具
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const ss = (a, b, x) => {
  let t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const uOf = (lon, bbox) => (lon - bbox[0]) / (bbox[2] - bbox[0]);
const merc = (lat) => Math.asinh(Math.tan((lat * Math.PI) / 180));
const vOf = (lat, bbox) => {
  const mN = merc(bbox[3]), mS = merc(bbox[1]);
  return (mN - merc(lat)) / (mN - mS);
};

// 与 terrain.js 一致的 fbm / ridged（仅用于合成预览，不进入 templates.js）
function makeNoiseFns(noise) {
  const fbm = (x, z, oct, freq, lac, gain) => {
    let sum = 0, amp = 1, f = freq, norm = 0;
    for (let o = 0; o < oct; o++) {
      sum += amp * noise.noise2D(x * f, z * f);
      norm += amp;
      amp *= gain;
      f *= lac;
    }
    return sum / norm;
  };
  const ridged = (x, z, oct, freq) => {
    let sum = 0, amp = 0.5, f = freq, weight = 1, norm = 0;
    for (let o = 0; o < oct; o++) {
      let n = 1 - Math.abs(noise.noise2D(x * f, z * f));
      n = n * n * weight;
      weight = clamp(n * 2.0, 0, 1);
      sum += n * amp;
      norm += amp;
      amp *= 0.5;
      f *= 2.1;
    }
    return sum / norm;
  };
  return { fbm, ridged };
}

// 合成预览：macro + det * amp * (relief - 0.08)；relief 组成与 terrain.js 模板分支一致：
//   relief = 0.55*hills + (0.55*rid^2.2 + 0.12*rid + 0.09*rid2 + 0.035*rid3) + 0.08*detailN
// warpTemplate/warpDetail 为旧公式的域扭曲（±3.5% 模板坐标、±9% 细节域）；新集成预期为 0。
function makeCompose({ warpTemplate, warpDetail, amp, ampScale = 1 }) {
  const noise = new sandbox.self.SimplexNoise(1337);
  const { fbm, ridged } = makeNoiseFns(noise);
  const F0 = BASE_FREQ;
  const WARP = warpDetail ? 0.09 * SIZE : 0;
  const WF = 0.0033;
  const TW = warpTemplate ? 0.035 * SIZE : 0;
  const TF = 0.004;
  return function compose(tpl, u, v) {
    const x = (u - 0.5) * SIZE, z = (v - 0.5) * SIZE;
    const uw = TW > 0 ? clamp((x + TW * noise.noise2D(x * TF + 3.1, z * TF - 1.7)) / SIZE + 0.5, 0, 1) : u;
    const vw = TW > 0 ? clamp((z + TW * noise.noise2D(x * TF - 5.3, z * TF + 8.9)) / SIZE + 0.5, 0, 1) : v;
    const macro = tpl.height(uw, vw);
    const det = tpl.detail(uw, vw) * ss(0.0, 0.08, macro);
    if (det <= 0.0005) return macro;
    const wx = WARP > 0 ? x + WARP * noise.noise2D(x * WF + 11.3, z * WF - 4.1) : x;
    const wz = WARP > 0 ? z + WARP * noise.noise2D(x * WF - 7.7, z * WF + 9.4) : z;
    const hills = fbm(wx, wz, 4, F0 * 1.6, 2.03, 0.5);
    const rid = ridged(wx, wz, 4, F0 * 0.62);
    const rid2 = Math.pow(1 - Math.abs(fbm(wx, wz, 2, F0 * 1.7, 2.0, 0.5)), 2.2);
    const rid3 = Math.pow(1 - Math.abs(fbm(wx + 5.1, wz + 8.7, 1, F0 * 3.1, 2.0, 0.5)), 2.0);
    const dn = fbm(wx, wz, 3, F0 * 4.2, 2.1, 0.5);
    const relief = 0.55 * hills + (0.55 * Math.pow(rid, 2.2) + 0.12 * rid + 0.09 * rid2 + 0.035 * rid3) + 0.08 * dn;
    return macro + det * amp * ampScale * (relief - 0.08);
  };
}

// ---------------------------------------------------------------- 探头（真实经纬 → u,v）
// 每项：[名称, 经度, 纬度, 期望]；期望 'H' 高（山/高原）、'M' 中、'L' 低地、'S' 海。
const PROBES = {
  china: [
    ['珠峰/喜马拉雅', 86.9, 27.99, 'H'], ['拉萨/青藏高原', 91.1, 29.65, 'H'], ['昆仑山', 85.0, 36.0, 'H'],
    ['天山', 84.0, 42.5, 'H'], ['祁连山', 98.5, 38.5, 'H'], ['秦岭', 108.5, 33.7, 'H'], ['横断山', 99.0, 29.0, 'H'],
    ['塔里木盆地', 83.0, 39.5, 'M'], ['准噶尔盆地', 85.0, 45.0, 'L'], ['黄土高原', 109.0, 36.5, 'M'], ['云贵高原', 104.0, 25.5, 'M'],
    ['四川盆地', 105.5, 30.5, 'L'], ['内蒙古高原', 112.5, 43.0, 'M'], ['华北平原', 116.5, 36.5, 'L'], ['东北平原', 125.0, 45.0, 'L'],
    ['长江中下游平原', 117.0, 30.5, 'L'], ['东南丘陵', 116.0, 25.5, 'M'], ['山东半岛', 121.5, 36.8, 'M'], ['辽东半岛', 122.8, 40.0, 'M'],
    ['台湾岛', 121.0, 23.7, 'H'], ['台湾海峡', 119.3, 24.0, 'S'], ['海南岛', 109.7, 19.2, 'M'], ['琼州海峡', 110.2, 20.15, 'S'],
    ['渤海', 119.8, 38.9, 'S'], ['渤海湾', 118.3, 38.8, 'S'], ['黄海', 123.5, 35.5, 'S'], ['东海', 126.0, 29.5, 'S'], ['南海', 114.0, 15.0, 'S'],
    ['北部湾', 108.5, 20.2, 'S'], ['珠江口', 113.7, 22.2, 'S'], ['杭州湾', 121.3, 30.4, 'S'], ['长江口', 122.2, 31.4, 'S'],
    ['漠河(北缘)', 122.5, 53.3, 'M'], ['黑河/黑龙江', 127.5, 50.2, 'L'], ['鸡头(三江/完达山)', 133.5, 47.8, 'M'],
    ['喀什/帕米尔', 75.5, 38.5, 'M'], ['贝加尔湖', 108.0, 53.3, 'L'], ['日本海', 135.0, 40.5, 'S'], ['九州(右缘)', 131.0, 32.5, 'M'],
  ],
  japan: [
    ['富士山', 138.73, 35.36, 'H'], ['日本阿尔卑斯', 137.6, 36.1, 'H'], ['奥羽山脉', 140.6, 39.0, 'H'],
    ['关东平原', 139.9, 36.0, 'L'], ['大阪平原', 135.6, 34.7, 'L'], ['浓尾平原', 136.7, 35.3, 'L'],
    ['北海道', 142.5, 43.5, 'M'], ['本州北', 140.8, 40.6, 'M'], ['四国', 133.5, 33.6, 'M'], ['九州', 131.0, 32.5, 'M'],
    ['日本海', 135.0, 38.5, 'S'], ['太平洋', 141.0, 33.5, 'S'], ['津轻海峡', 140.4, 41.6, 'S'], ['濑户内海', 133.9, 34.2, 'S'],
    ['朝鲜半岛(左缘)', 129.0, 36.0, 'M'],
  ],
  alps: [
    ['勃朗峰', 6.87, 45.83, 'H'], ['马特洪', 7.66, 45.98, 'H'], ['大格洛克纳', 12.7, 47.05, 'H'], ['楚格峰', 10.99, 47.42, 'H'],
    ['伯尔尼/瑞士高原', 7.45, 46.95, 'M'], ['慕尼黑/前陆', 11.58, 48.14, 'M'], ['里昂/法国东部', 4.9, 45.7, 'M'],
    ['波河平原', 10.5, 45.0, 'L'], ['米兰', 9.19, 45.46, 'L'], ['威尼斯', 12.33, 45.44, 'L'],
    ['佛罗伦萨/阿诺河谷', 11.26, 43.77, 'L'], ['亚得里亚海', 14.5, 43.5, 'S'], ['利古里亚海', 8.8, 43.5, 'S'],
    ['日内瓦', 6.14, 46.2, 'M'], ['维也纳', 16.37, 48.21, 'M'], ['萨格勒布', 15.98, 45.81, 'M'],
    ['卢布尔雅那', 14.5, 46.05, 'M'], ['布达佩斯(界外)', 19.04, 47.5, 'S'],
  ],
  rockies: [
    ['落基前岭(丹佛西)', -105.6, 40.0, 'H'], ['落基山(黄石)', -110.6, 44.6, 'H'], ['风河/大提顿', -109.7, 43.5, 'H'],
    ['科罗拉多落基', -107.0, 38.5, 'H'], ['内华达山脉', -118.5, 37.5, 'H'], ['喀斯喀特(雷尼尔)', -121.76, 46.85, 'H'],
    ['海岸山脉(俄勒冈)', -123.6, 44.5, 'M'], ['丹佛/高平原', -104.99, 39.74, 'M'], ['大平原(堪萨斯)', -102.0, 40.0, 'L'],
    ['大平原(北达科他)', -104.0, 48.0, 'L'], ['大盆地(内华达)', -117.0, 39.5, 'L'], ['中央谷地', -120.0, 36.5, 'L'],
    ['科罗拉多高原', -110.0, 37.0, 'M'], ['旧金山', -122.4, 37.77, 'L'], ['洛杉矶', -118.25, 34.05, 'L'], ['西雅图', -122.3, 47.6, 'L'],
    ['太平洋(北)', -125.0, 40.0, 'S'], ['太平洋(南)', -124.0, 35.0, 'S'], ['加州湾', -112.0, 30.0, 'S'],
  ],
};

// ---------------------------------------------------------------- 采样 + 统计
function sampleTemplate(tpl, n) {
  const macro = new Float32Array(n * n);
  const detail = new Float32Array(n * n);
  const compExp = new Float32Array(n * n);
  const compCur = new Float32Array(n * n);
  let nan = 0;
  for (let j = 0; j < n; j++) {
    const v = j / (n - 1);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const h = tpl.height(u, v);
      const d = tpl.detail(u, v);
      const k = j * n + i;
      if (!Number.isFinite(h) || !Number.isFinite(d)) nan++;
      macro[k] = h;
      detail[k] = d;
    }
  }
  return { macro, detail, compExp, compCur, nan, n };
}

function statsMacro(s, n) {
  const { macro, detail } = s;
  let mn = Infinity, mx = -Infinity, sum = 0, land = 0, sea = 0, seaShallow = 0, seaDeep = 0;
  let edge05Max = -Infinity, edge03Max = -Infinity, edgeStrictMax = -Infinity, edgeCount = 0, edgePos = 0, edge08Max = -Infinity;
  let dMin = Infinity, dMax = -Infinity, dOceanMax = 0, landDsum = 0, landLow = 0, landHigh = 0;
  for (let j = 0; j < n; j++) {
    const v = j / (n - 1);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const k = j * n + i;
      const h = macro[k], d = detail[k];
      if (!Number.isFinite(h) || !Number.isFinite(d)) continue;
      if (h < mn) mn = h;
      if (h > mx) mx = h;
      sum += h;
      if (h > 0) land++; else sea++;
      if (h < 0 && h > -0.10) seaShallow++;
      if (h < -0.15) seaDeep++;
      if (d < dMin) dMin = d;
      if (d > dMax) dMax = d;
      if (h <= 0) { if (d > dOceanMax) dOceanMax = d; }
      else {
        landDsum += d;
        if (d <= 0.3) landLow++; else if (d >= 0.6) landHigh++;
      }
      const dd = Math.min(u, 1 - u, v, 1 - v);
      if (dd < 0.05) { edgeCount++; if (h > edge05Max) edge05Max = h; if (h > 0) edgePos++; }
      if (dd < 0.03 && h > edge03Max) edge03Max = h;
      if (dd <= 0.045 && h > edgeStrictMax) edgeStrictMax = h;
      if (dd < 0.08 && h > edge08Max) edge08Max = h;
    }
  }
  const total = n * n;
  return {
    nan: s.nan,
    min: +mn.toFixed(4), max: +mx.toFixed(4), mean: +(sum / total).toFixed(4),
    landPct: +((land / total) * 100).toFixed(1), seaPct: +((sea / total) * 100).toFixed(1),
    seaShallowPct: +((seaShallow / total) * 100).toFixed(1), seaDeepPct: +((seaDeep / total) * 100).toFixed(1),
    edge05Max: +edge05Max.toFixed(4), edge03Max: +edge03Max.toFixed(4), edge045Max: +edgeStrictMax.toFixed(4),
    edge08Max: +edge08Max.toFixed(4), edge05PosPct: +((edgePos / Math.max(edgeCount, 1)) * 100).toFixed(2),
    detailMin: +dMin.toFixed(3), detailMax: +dMax.toFixed(3), detailOceanMax: +dOceanMax.toFixed(3),
    detailLandMean: +(landDsum / Math.max(land, 1)).toFixed(2),
    detailLandLowPct: +((landLow / Math.max(land, 1)) * 100).toFixed(1),
    detailLandHighPct: +((landHigh / Math.max(land, 1)) * 100).toFixed(1),
  };
}

function statsComposed(comp, n) {
  let mn = Infinity, mx = -Infinity, land = 0, nan = 0, over1 = 0;
  let edge05Max = -Infinity, edge03Max = -Infinity, edge08Max = -Infinity;
  for (let j = 0; j < n; j++) {
    const v = j / (n - 1);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const h = comp[j * n + i];
      if (!Number.isFinite(h)) { nan++; continue; }
      if (h < mn) mn = h;
      if (h > mx) mx = h;
      if (h > 1) over1++;
      if (h > 0) land++;
      const dd = Math.min(u, 1 - u, v, 1 - v);
      if (dd < 0.05 && h > edge05Max) edge05Max = h;
      if (dd < 0.03 && h > edge03Max) edge03Max = h;
      if (dd < 0.08 && h > edge08Max) edge08Max = h;
    }
  }
  return {
    nan, min: +mn.toFixed(4), max: +mx.toFixed(4), over1Pct: +((over1 / (n * n)) * 100).toFixed(2),
    landPct: +((land / (n * n)) * 100).toFixed(1),
    edge05Max: +edge05Max.toFixed(4), edge03Max: +edge03Max.toFixed(4), edge08Max: +edge08Max.toFixed(4),
  };
}

function probesFor(tpl, meta, entries) {
  const out = [];
  for (const [name, lon, lat, expect] of entries) {
    const u = uOf(lon, meta.bbox), v = vOf(lat, meta.bbox);
    const h = tpl.height(u, v), d = tpl.detail(u, v);
    out.push({ name, lon, lat, u: +u.toFixed(3), v: +v.toFixed(3), h: +h.toFixed(3), detail: +d.toFixed(2), expect });
  }
  return out;
}

// ---------------------------------------------------------------- 渲染（python PIL）
const PY_RENDER = String.raw`
import sys, numpy as np
from PIL import Image, ImageDraw
out, fh_exp, fh_cur, fd, fm, n, panel = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], int(sys.argv[6]), int(sys.argv[7])
size, hscale = 2000.0, 130.0
n2 = n * n
comp_exp = np.fromfile(fh_exp, dtype=np.float32, count=n2).reshape(n, n).astype(np.float64)
comp_cur = np.fromfile(fh_cur, dtype=np.float32, count=n2).reshape(n, n).astype(np.float64)
det  = np.fromfile(fd, dtype=np.float32, count=n2).reshape(n, n).astype(np.float64)
macro= np.fromfile(fm, dtype=np.float32, count=n2).reshape(n, n).astype(np.float64)

def normals(normh):
    z = normh * hscale
    dx = size / (n - 1)
    gy, gx = np.gradient(z, dx)
    nx, ny, nz = -gx, np.ones_like(z), -gy
    ln = np.sqrt(nx*nx + ny*ny + nz*nz)
    nx /= ln; ny /= ln; nz /= ln
    return nx, ny, nz

def hillshade(nx, ny, nz):
    l1 = (-0.55, 0.62, -0.55); l2 = (0.50, 0.45, 0.72)
    d1 = np.clip(nx*l1[0] + ny*l1[1] + nz*l1[2], 0, 1)
    d2 = np.clip(nx*l2[0] + ny*l2[1] + nz*l2[2], 0, 1)
    return np.clip(0.28 + 0.60*d1 + 0.18*d2, 0, 1)

def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t*t*(3 - 2*t)

def colorize_app(normh, nx, ny, nz, shade):
    # 近似 src/shaders.js 的地表着色（雪线 = 0.70*heightScale，即归一化 h≈0.42 起缓坡积雪、
    # h≈0.60 全雪；陡坡出岩石；低地沙滩→草→深草；海面深蓝→浅青）。
    h = normh * hscale
    alt = np.clip(h / (0.70 * hscale), 0, 1.4)
    slope = 1.0 - ny
    sand = np.array([0.76, 0.70, 0.52]); grass = np.array([0.15, 0.31, 0.11]); grass2 = np.array([0.08, 0.22, 0.09])
    rock = np.array([0.32, 0.29, 0.26]); rock2 = np.array([0.19, 0.17, 0.16]); snow = np.array([0.93, 0.95, 0.98])
    t1 = smooth(0.010, 0.070, alt)[..., None]
    col = sand * (1 - t1) + grass * t1
    t2 = (smooth(0.18, 0.42, alt) * 0.80)[..., None]
    col = col * (1 - t2) + grass2 * t2
    rk = smooth(0.30, 0.82, slope)[..., None]
    rc = rock * 0.55 + rock2 * 0.45
    col = col * (1 - rk) + rc * rk
    sm = (smooth(0.56, 0.86, alt) * smooth(0.88, 0.48, slope))[..., None]
    col = col * (1 - sm) + snow * sm
    sea_t = np.array([-45.0, -10.0, 0.0])
    sea_c = np.array([[0.025, 0.065, 0.14], [0.07, 0.17, 0.26], [0.17, 0.34, 0.39]])
    is_sea = h <= 0
    sea = np.stack([np.interp(h, sea_t, sea_c[:, c]) for c in range(3)], axis=-1)
    col = np.where(is_sea[..., None], sea, col)
    lit = np.where(is_sea, 0.72 + 0.28*shade, 0.40 + 0.80*shade)
    return np.clip(col * lit[..., None], 0, 1)

def label(img, text):
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 10 + 6*len(text), 16], fill=(0, 0, 0))
    d.text((4, 3), text, fill=(255, 255, 255))

def pan(normh, text, mode):
    nx, ny, nz = normals(normh)
    shade = hillshade(nx, ny, nz)
    if mode == 'det':
        g = np.clip(det, 0, 1)
        rgb = np.stack([g, g*0.95, g*0.84], axis=-1)
    else:
        rgb = colorize_app(normh, nx, ny, nz, shade)
    im = Image.fromarray((rgb*255).astype(np.uint8)).resize((panel, panel), Image.BILINEAR)
    label(im, text)
    return im

ims = [pan(macro,    'real DEM macro height(u,v)', 'h'),
       pan(comp_exp, 'expected: macro + det*0.10*relief (no warp)', 'h'),
       pan(det,      'detail(u,v): slope/relief derived', 'det'),
       pan(comp_cur, 'legacy terrain.js: warp 3.5% + det*0.26', 'h')]
canvas = Image.new('RGB', (panel*4, panel))
for k, im in enumerate(ims):
    canvas.paste(im, (panel*k, 0))
canvas.save(out)
print('PNG', out, canvas.size)
`;

function renderPng(id, compExp, compCur, det, macro, n) {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = tmpdir();
  const fh = join(tmp, `tpl-${id}-exp.raw`);
  const fh2 = join(tmp, `tpl-${id}-cur.raw`);
  const fd = join(tmp, `tpl-${id}-det.raw`);
  const fm = join(tmp, `tpl-${id}-macro.raw`);
  const out = join(SHOTS, `tpl-${id}.png`);
  writeFileSync(fh, Buffer.from(compExp.buffer, compExp.byteOffset, compExp.byteLength));
  writeFileSync(fh2, Buffer.from(compCur.buffer, compCur.byteOffset, compCur.byteLength));
  writeFileSync(fd, Buffer.from(det.buffer, det.byteOffset, det.byteLength));
  writeFileSync(fm, Buffer.from(macro.buffer, macro.byteOffset, macro.byteLength));
  const r = spawnSync('python', ['-', out, fh, fh2, fd, fm, String(n), '400'], {
    input: PY_RENDER, encoding: 'utf8', timeout: 180000,
  });
  for (const f of [fh, fh2, fd, fm]) { try { unlinkSync(f); } catch { /* ignore */ } }
  if (r.status !== 0) {
    console.error('python 渲染失败:', r.stderr || r.stdout || r.error);
  } else {
    console.log('  ' + String(r.stdout).trim());
  }
}

// ---------------------------------------------------------------- 性能
function perfTest(tpl, M, K) {
  for (let j = 0; j < 100; j++) for (let i = 0; i < 1000; i++) tpl.height(i / 999, j / 99);
  let t0 = process.hrtime.bigint(), acc = 0;
  for (let j = 0; j < K; j++) {
    const v = j / (K - 1);
    for (let i = 0; i < M; i++) acc += tpl.height(i / (M - 1), v);
  }
  const tH = Number(process.hrtime.bigint() - t0) / 1e6;
  t0 = process.hrtime.bigint();
  for (let j = 0; j < K; j++) {
    const v = j / (K - 1);
    for (let i = 0; i < M; i++) acc += tpl.detail(i / (M - 1), v);
  }
  const tD = Number(process.hrtime.bigint() - t0) / 1e6;
  t0 = process.hrtime.bigint();
  for (let j = 0; j < K; j++) {
    const v = j / (K - 1);
    for (let i = 0; i < M; i++) {
      const u = i / (M - 1);
      acc += tpl.height(u, v) + tpl.detail(u, v);
    }
  }
  const tB = Number(process.hrtime.bigint() - t0) / 1e6;
  return { tH: +tH.toFixed(1), tD: +tD.toFixed(1), tB: +tB.toFixed(1), acc: acc || 0 };
}

// ---------------------------------------------------------------- 主流程
const report = {
  n: N, size: SIZE, heightScale: HEIGHT_SCALE,
  data: {
    source: dataRoot.source, url: dataRoot.url, attribution: dataRoot.attribution,
    encoding: dataRoot.encoding, dataJsKB: +(statSync(join(ROOT, 'src/templates-data.js')).size / 1024).toFixed(0),
  },
  composeNote: {
    expected: 'macro + detail * 0.10 * (relief - 0.08)，无模板域扭曲、无细节域扭曲；relief 组成与 terrain.js 模板分支一致（hills/ridged 组合）',
    legacy: '旧 terrain.js 公式：模板域扭曲 ±3.5%、细节域扭曲 ±9%、detail*0.26；仅作对照',
  },
  templates: {}, perf: {}, probes: {},
  generatedAt: new Date().toISOString(),
};
const composeExp = makeCompose({ warpTemplate: false, warpDetail: false, amp: AMP_EXPECTED });
const composeCur = makeCompose({ warpTemplate: true, warpDetail: true, amp: AMP_LEGACY });

// 接口检查
report.unknownId = T.get('__no_such__') === null ? 'null' : 'NOT-NULL';
report.list = T.list;
if (allIds.join(',') !== 'china,japan,alps,rockies') {
  console.error('警告: list 顺序/内容异常:', allIds);
  process.exitCode = 1;
}

for (const id of allIds) {
  const meta = dataRoot.templates ? dataRoot.templates[id] : null;
  if (!meta) { console.error(`警告: ${id} 在 TerrainTemplatesData 中缺失`); process.exitCode = 1; continue; }
  if (!ids.includes(id)) continue;
  const tpl = templateById[id];
  if (!tpl) { console.error(`警告: TerrainTemplates.get('${id}') 返回 null`); process.exitCode = 1; continue; }
  console.log(`\n=== ${id} :: ${tpl.name} ===  bbox=${JSON.stringify(meta.bbox)} grid=${meta.grid} Emax=${meta.emaxMeters}m`);
  const s = sampleTemplate(tpl, N);
  const st = statsMacro(s, N);
  for (let j = 0; j < N; j++) {
    const v = j / (N - 1);
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      const k = j * N + i;
      s.compExp[k] = composeExp(tpl, u, v);
      s.compCur[k] = composeCur(tpl, u, v);
    }
  }
  const cExp = statsComposed(s.compExp, N);
  const cCur = statsComposed(s.compCur, N);
  const probes = probesFor(tpl, meta, PROBES[id] || []);
  report.templates[id] = {
    name: tpl.name, bbox: meta.bbox, grid: meta.grid, emaxMeters: meta.emaxMeters, note: meta.note,
    macro: st, composedExpected: cExp, composedLegacy: cCur,
  };
  report.probes[id] = probes;
  console.log('  macro            :', JSON.stringify(st));
  console.log('  composed expected:', JSON.stringify(cExp));
  console.log('  composed legacy  :', JSON.stringify(cCur));
  console.log('  probes (h/detail) :');
  for (const p of probes) {
    console.log(`    ${p.expect} ${p.name.padEnd(14)} (${String(p.lon).padStart(7)},${String(p.lat).padStart(5)}) u=${p.u.toFixed(3)} v=${p.v.toFixed(3)}  h=${p.h.toFixed(3)}  det=${p.detail.toFixed(2)}`);
  }
  if (!noPng) renderPng(id, s.compExp, s.compCur, s.detail, s.macro, N);
}

if (!noPerf) {
  console.log('\n=== perf: 1.6M samples (1600 x 1000, full world grid), node ' + process.version + ' ===');
  for (const id of ids) {
    const r = perfTest(templateById[id], 1600, 1000);
    report.perf[id] = r;
    console.log(`  ${id.padEnd(7)} height ${String(r.tH).padStart(6)} ms | detail ${String(r.tD).padStart(6)} ms | height+detail ${String(r.tB).padStart(6)} ms`);
  }
}

mkdirSync(SHOTS, { recursive: true });
writeFileSync(join(SHOTS, 'tpl-stats.json'), JSON.stringify(report, null, 2));
console.log('\nstats -> shots/tpl-stats.json');
if (report.unknownId !== 'null') {
  console.error('警告: get(未知 id) 应返回 null');
  process.exitCode = 1;
}
