// 回归校验：同步 Terrain / computeBuild / 池化分段 三路径逐元素一致
// 用法：node tools/verify-equivalence.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// fileURLToPath 才能正确处理 Windows 盘符与中文路径（pathname 会得到 /D:/... 且带百分号编码）
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = { window: {}, console, Math, Float32Array, Uint32Array, Array, Number, Object, parseInt, parseFloat, isFinite, WeakMap, atob: globalThis.atob, Buffer: globalThis.Buffer };
vm.createContext(ctx);
for (const f of ['src/noise.js', 'src/templates-data.js', 'src/templates.js', 'src/terrain.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  if (f.endsWith('noise.js')) ctx.SimplexNoise = ctx.window.SimplexNoise;
}
let captured = [];
const gl = new Proxy({}, { get: (t, k) => k === 'bufferData' ? (t, d) => captured.push(d) : () => ({}) });
const T = ctx.window.Terrain;
const cmp = (a, b, name) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) m = d; }
  console.log(`${m === 0 ? 'OK  ' : 'DIFF'} ${name}: maxDiff=${m} (n=${a.length})`);
  return m === 0;
};

function pooledBuild(opts, K) {
  const N = opts.resolution + 1;
  const rows = Math.ceil(N / K);
  const bands = [];
  let maxRaw = 1e-6;
  for (let i = 0; i < K; i++) {
    const j0 = Math.min(i * rows, N), j1 = Math.min(j0 + rows, N);
    const r = T.fieldBand(opts, j0, j1);
    bands.push({ band: r.band, j0 });
    if (r.maxRaw > maxRaw) maxRaw = r.maxRaw;
  }
  const raw = new Float32Array(N * N);
  for (const b of bands) raw.set(b.band, b.j0 * N);
  const se = T.scaleErode(raw, N, maxRaw, opts.heightScale, opts.erode);
  const chunks = opts.chunks, total = chunks * chunks;
  const strides = [1, 2, 4, 8].filter((s) => (opts.resolution / chunks) % s === 0);
  const env = { N, size: opts.size, chunks, cellsPerChunk: opts.resolution / chunks, strides, skirt: Math.max(6, 3 * (opts.size / opts.resolution)), cells: opts.resolution };
  const per = Math.ceil(total / K);
  const parts = [];
  for (let i = 0; i < K; i++) {
    const cs = Math.min(i * per, total), cc = Math.min(cs + per, total) - cs;
    parts.push({ chunkStart: cs, levels: T.meshBand(se.heights, env, cs, cc) });
  }
  const cpc = env.cellsPerChunk;
  const levels = strides.map((s, li) => {
    const n = cpc / s + 1;
    const vcount = n * n + 4 * n;
    const idxPerChunk = (n - 1) * (n - 1) * 6 + 4 * (n - 1) * 6;
    const pos = new Float32Array(total * vcount * 3);
    const nor = new Float32Array(total * vcount * 3);
    const coar = new Float32Array(total * vcount);
    const idx = new Uint32Array(total * idxPerChunk);
    for (const p of parts) {
      const lv = p.levels[li];
      const vo = p.chunkStart * vcount;
      pos.set(lv.pos, vo * 3); nor.set(lv.nor, vo * 3); coar.set(lv.coar, vo);
      idx.set(lv.idx, p.chunkStart * idxPerChunk);
    }
    return { pos, nor, coar, idx };
  });
  return { heights: se.heights, minH: se.minH, maxH: se.maxH, levels };
}

let fail = 0;
for (const opts of [
  { size: 2000, resolution: 640, chunks: 16, heightScale: 130, seed: 1, octaves: 5, frequency: 0.0045, erode: true },
  { size: 1200, resolution: 320, chunks: 8, heightScale: 60, seed: 7, octaves: 8, frequency: 0.02, erode: false },
  { size: 2000, resolution: 320, chunks: 8, heightScale: 130, seed: 1, octaves: 5, frequency: 0.0045, erode: true, template: 'china', templateWeight: 1 },
  { size: 1200, resolution: 320, chunks: 8, heightScale: 60, seed: 7, octaves: 5, frequency: 0.02, erode: false, template: 'japan', templateWeight: 0.5 }
]) {
  console.log('---', JSON.stringify(opts));
  captured = [];
  const sync = new T(gl, opts);
  const built = T.computeBuild(opts);
  const pooled = pooledBuild(opts, 4);
  fail += !cmp(sync.heights, built.heights, 'sync vs computeBuild heights') ? 1 : 0;
  fail += !cmp(sync.heights, pooled.heights, 'sync vs pooled heights') ? 1 : 0;
  built.levels.forEach((lv, i) => {
    fail += !cmp(lv.pos, captured[4 * i], `computeBuild L${i}.pos`) ? 1 : 0;
    fail += !cmp(lv.idx, captured[4 * i + 3], `computeBuild L${i}.idx`) ? 1 : 0;
    fail += !cmp(lv.pos, pooled.levels[i].pos, `pooled L${i}.pos`) ? 1 : 0;
    fail += !cmp(lv.idx, pooled.levels[i].idx, `pooled L${i}.idx`) ? 1 : 0;
  });
  const sync2 = new T(gl, { ...opts, heightScale: 80 });
  const fast = T.computeBuild({ ...opts, heightScale: 80, rawField: built.raw, maxRaw: built.maxRaw });
  fail += !cmp(sync2.heights, fast.heights, 'fast-path heights (hs=80)') ? 1 : 0;
}
// 模板权重 0 必须与纯噪声（template=none）逐元素一致
{
  const base = { size: 1200, resolution: 320, chunks: 8, heightScale: 60, seed: 7, octaves: 5, frequency: 0.02, erode: false };
  const a = new T(gl, { ...base, template: 'none' });
  const b = new T(gl, { ...base, template: 'china', templateWeight: 0 });
  fail += !cmp(a.heights, b.heights, 'templateWeight=0 vs none heights') ? 1 : 0;
}
console.log(fail === 0 ? 'ALL OK' : `FAILURES: ${fail}`);
