// 高度场离线探针：不需要 WebGL，用 stub 把 src/noise.js + src/terrain.js 载入 Node，
// 打印高度统计与 ASCII 地形图，便于快速迭代高度函数。
// 用法：node tools/probe-height.mjs [seed] [octaves] [frequency] [--template=china] [--tpl-weight=50]
//   --tpl-weight 为模板权重百分比（0..100，默认 100；0 = 纯噪声地形，100 = 完全按模板）
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

const ctx = { window: {}, console, Math, Float32Array, Array, Number, Object, parseInt, parseFloat, isFinite, atob: globalThis.atob, Buffer: globalThis.Buffer };
vm.createContext(ctx);
for (const f of ['src/noise.js', 'src/templates-data.js', 'src/templates.js', 'src/terrain.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  if (f.endsWith('noise.js')) ctx.SimplexNoise = ctx.window.SimplexNoise;
}

const noop = () => ({});
const gl = new Proxy({}, { get: (t, k) => (k in t ? t[k] : noop) });

const args = process.argv.slice(2);
const pos = args.filter((a) => !a.startsWith('--'));
const templateArg = args.find((a) => a.startsWith('--template='));
const template = templateArg ? templateArg.split('=')[1] : 'none';
const tplWeightArg = args.find((a) => a.startsWith('--tpl-weight=') || a.startsWith('--tplw='));
const tplWeightPct = tplWeightArg ? Math.max(0, Math.min(100, +tplWeightArg.split('=')[1])) : 100;
const templateWeight = tplWeightPct / 100;
const terrain = new ctx.window.Terrain(gl, {
  size: 2000, resolution: 1280, chunks: 16, heightScale: 130,
  seed: pos[0] ? +pos[0] : 1,
  octaves: pos[1] ? +pos[1] : 5,
  frequency: pos[2] ? +pos[2] : 0.0045, erode: !args.includes('--no-erode'),
  template, templateWeight,
});
terrain._termsEnabled = true;   // 允许 --where 打印分量（默认关闭避免百万级对象分配）

const h = terrain.heights;
const N = terrain.N;
const sorted = Array.from(h).sort((a, b) => a - b);
const pct = (p) => sorted[Math.floor((sorted.length - 1) * p)];
console.log(`template=${template} weight=${tplWeightPct}% N=${N} min=${pct(0).toFixed(1)} p10=${pct(0.1).toFixed(1)} p50=${pct(0.5).toFixed(1)} p90=${pct(0.9).toFixed(1)} max=${pct(1).toFixed(1)}`);
let above = 0, snow = 0;
const snowLine = 0.6 * 0.70 * 130;
for (const v of h) { if (v > 0) above++; if (v > snowLine) snow++; }
console.log(`land=${(100 * above / h.length).toFixed(1)}%  snow(candidate)=${(100 * snow / h.length).toFixed(1)}%`);

// 坡度统计：每 cell 的高差（cell≈1.56m at N=769,size=1200）
let maxSlope = 0, steep = 0, mi = 0, mj = 0;
for (let j = 1; j < N - 1; j++) {
  for (let i = 1; i < N - 1; i++) {
    const k = j * N + i;
    const s = Math.max(Math.abs(h[k + 1] - h[k]), Math.abs(h[k + N] - h[k]));
    if (s > maxSlope) { maxSlope = s; mi = i; mj = j; }
    if (s > 4) steep++;
  }
}
console.log(`maxStep=${maxSlope.toFixed(2)}m/cell (cell=${(2000 / (N - 1)).toFixed(2)}m) cells>4m=${(100 * steep / h.length).toFixed(2)}%`);

if (args.includes('--where')) {
  console.log(`max step at i=${mi} j=${mj}  world=(${(-1000 + mi * 2000 / (N - 1)).toFixed(1)}, ${(-1000 + mj * 2000 / (N - 1)).toFixed(1)})`);
  for (let j = mj - 2; j <= mj + 2; j++) {
    const row = [];
    for (let i = mi - 2; i <= mi + 2; i++) {
      const k = j * N + i;
      row.push(h[k].toFixed(1));
      const rv = terrain._rawHeight(-1000 + i * 2000 / (N - 1), -1000 + j * 2000 / (N - 1));
      const tt = terrain.terms();
      row.push(`[raw ${rv.toFixed(3)} land ${(tt.land ?? 0).toFixed(3)} cont ${(tt.cont ?? 0).toFixed(3)} r ${(tt.r ?? 0).toFixed(2)}]`);
    }
    console.log(row.join(' '));
  }
  const t = terrain.terms();
  if (t) {
    const fn = (x) => (x == null ? '-' : x.toFixed(3));
    console.log(`terms: template=${t.template ?? 'none'} weight=${t.templateWeight ?? 0} land=${fn(t.land)} hills=${fn(t.hills)} rid=${fn(t.rid)} mmask=${fn(t.mmask)} rid2=${fn(t.rid2)} detail=${fn(t.detail)}${t.macro != null ? ` macro=${fn(t.macro)} det=${fn(t.det)}` : ''}`);
  }
}

const chars = ' .:-=+*#%@';
const W = 76, H = 30;
for (let r = 0; r < H; r++) {
  let line = '';
  for (let c = 0; c < W; c++) {
    const i = Math.floor(c / (W - 1) * (N - 1));
    const j = Math.floor(r / (H - 1) * (N - 1));
    const v = h[j * N + i];
    const t = Math.max(0, Math.min(1, (v + 45) / 150));
    line += v <= 0 ? '~' : chars[Math.min(chars.length - 1, Math.floor(t * (chars.length - 1)))];
  }
  console.log(line);
}

// --dump：把高度场写成 Float32 二进制，供 tools/probe-hillshade.py 渲染山体阴影图
if (args.includes('--dump')) {
  const out = path.join(root, 'shots', 'probe-height.bin');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(h.buffer, h.byteOffset, h.byteLength));
  console.log(`wrote ${out} N=${N}`);
}
