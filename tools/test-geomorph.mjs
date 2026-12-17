// 回归校验（C2）：LOD geomorphing 形变目标 = 粗一级网格「实际三角面」高度。
// morphK=1 时，细网格顶点必须落在粗网格三角面上（浮点精度级）；同时报告旧目标
// （低通直采）的偏差，证明本测试能捕获原 A1 缺陷。
// 用法：node tools/test-geomorph.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = {
  window: {}, console, Math, Float32Array, Uint32Array, Uint8Array, Array, Number, Object,
  parseInt, parseFloat, isFinite, WeakMap, atob: globalThis.atob, Buffer: globalThis.Buffer
};
vm.createContext(ctx);
for (const f of ['src/noise.js', 'src/templates-data.js', 'src/templates.js', 'src/terrain.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  if (f.endsWith('noise.js')) ctx.SimplexNoise = ctx.window.SimplexNoise;
}
const T = ctx.window.Terrain;
const gl = new Proxy({}, { get: () => () => ({}) });

// 旧 geomorphing 目标：粗步长低通在 (gi,gj) 的直采值（3×3 [1,2,1]⊗[1,2,1]/16）
function lowpass(heights, N, gi, gj, s) {
  if (s <= 1) return heights[gj * N + gi];
  let sum = 0;
  for (let dj = -1; dj <= 1; dj++) {
    const jj = Math.min(N - 1, Math.max(0, gj + dj * s));
    for (let di = -1; di <= 1; di++) {
      const ii = Math.min(N - 1, Math.max(0, gi + di * s));
      sum += ((di === 0 ? 2 : 1) * (dj === 0 ? 2 : 1)) * heights[ii + jj * N];
    }
  }
  return sum / 16;
}

// 独立的粗网格三角面参考：直接读粗一级 level 的顶点 pos 数组做三角面插值
function coarseSurfaceFromPos(coarseLv, sC, cpc, chunks, gi, gj) {
  const nC = cpc / sC + 1;
  const vcountC = nC * nC + 4 * nC;
  // 世界边缘的顶点 gi=chunks*cpc 属于最后一个 chunk（局部坐标 u=nC-1）
  const cx = Math.min(Math.floor(gi / cpc), chunks - 1);
  const cz = Math.min(Math.floor(gj / cpc), chunks - 1);
  const ci = cz * chunks + cx;
  const base = ci * vcountC;
  const u = (gi - cx * cpc) / sC, w = (gj - cz * cpc) / sC;
  let a0 = Math.floor(u), b0 = Math.floor(w), fx = u - a0, fz = w - b0;
  if (a0 >= nC - 1) { a0 = nC - 2; fx = 1; }
  if (b0 >= nC - 1) { b0 = nC - 2; fz = 1; }
  const H = (a, b) => coarseLv.pos[(base + b * nC + a) * 3 + 1];
  const h00 = H(a0, b0), h10 = H(a0 + 1, b0), h01 = H(a0, b0 + 1), h11 = H(a0 + 1, b0 + 1);
  // 三角划分与 buildChunkArrays 索引一致：对角线 (a0+1,b0)–(a0,b0+1)
  if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

let fail = 0;
const CASES = [
  { name: '默认参数', size: 2000, resolution: 1280, chunks: 16, heightScale: 130, seed: 1, octaves: 5, frequency: 0.0045, erode: true },
  { name: '小世界 / 关侵蚀', size: 1200, resolution: 320, chunks: 8, heightScale: 60, seed: 7, octaves: 3, frequency: 0.02, erode: false },
  { name: '中等世界 / 多倍频', size: 800, resolution: 256, chunks: 8, heightScale: 90, seed: 42, octaves: 8, frequency: 0.012, erode: true },
  { name: '中国模板 / 100%', size: 1500, resolution: 256, chunks: 8, heightScale: 110, seed: 3, octaves: 5, frequency: 0.008, erode: true, template: 'china', templateWeight: 1 }
];

for (const opts of CASES) {
  const r = T.computeBuild(opts);
  const N = r.N, size = opts.size, chunks = opts.chunks, res = opts.resolution, cpc = res / chunks;
  const strides = r.strides, cells = res, cell = size / (N - 1);
  let maxErr = 0, maxOldErr = 0, n = 0, worst = null;
  for (let li = 0; li + 1 < strides.length; li++) {
    const s = strides[li], sC = strides[li + 1];
    const fine = r.levels[li], coarse = r.levels[li + 1];
    const nF = cpc / s + 1, vcF = nF * nF + 4 * nF;
    for (let cz = 0; cz < chunks; cz++) {
      for (let cx = 0; cx < chunks; cx++) {
        const ci = cz * chunks + cx, base = ci * vcF;
        for (let b = 0; b < nF; b++) {
          for (let a = 0; a < nF; a++) {
            const gi = cx * cpc + a * s, gj = cz * cpc + b * s;
            const v = base + b * nF + a;
            const target = fine.coar[v];
            const expected = coarseSurfaceFromPos(coarse, sC, cpc, chunks, gi, gj);
            const err = Math.abs(target - expected);
            if (err > maxErr) { maxErr = err; worst = { x: -size / 2 + gi * cell, z: -size / 2 + gj * cell, err, target, expected }; }
            const oldErr = Math.abs(lowpass(r.heights, N, gi, gj, sC) - expected);
            if (oldErr > maxOldErr) maxOldErr = oldErr;
            n++;
          }
        }
      }
    }
  }
  const tol = 1e-3;
  const ok = maxErr < tol;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${opts.name}: 顶点对=${n} 最大偏差=${maxErr.toExponential(2)} m（容差 ${tol} m）`
    + ` | 旧直采目标最大偏差=${maxOldErr.toFixed(3)} m`
    + (worst ? ` | 最差@(${worst.x.toFixed(0)},${worst.z.toFixed(0)})` : ''));
}
console.log(fail === 0 ? 'GEOMORPH ALL OK' : `GEOMORPH FAILURES: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
