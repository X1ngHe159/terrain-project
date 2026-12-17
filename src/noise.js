// 2D Simplex noise + fBm (fractal Brownian motion).
// Simplex 算法参考 Stefan Gustavson《Simplex noise demystified》(2005) 的公开参考实现
// （其实现自 2011 年 2 月起置于公有领域：https://www.itn.liu.se/~stegu76/simplexnoise/DSOnoises.html）。
// 本项目为自写 JS 实现，仅沿用算法思路：按种子用 mulberry32 + Fisher-Yates 重建置换表，
// 渐变表为固定 12 方向；未直接复制原实现代码。
(function (global) {
  const F2 = 0.5 * (Math.sqrt(3) - 1);
  const G2 = (3 - Math.sqrt(3)) / 6;

  const GRAD = [
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1, 0], [-1, 0], [1, 0], [-1, 0],
    [0, 1], [0, -1], [0, 1], [0, -1]
  ];

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class SimplexNoise {
    constructor(seed) {
      const rand = mulberry32(seed);
      const p = new Uint8Array(256);
      for (let i = 0; i < 256; i++) p[i] = i;
      for (let i = 255; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
      }
      this.perm = new Uint8Array(512);
      this.permMod12 = new Uint8Array(512);
      for (let i = 0; i < 512; i++) {
        this.perm[i] = p[i & 255];
        this.permMod12[i] = this.perm[i] % 12;
      }
    }

    noise2D(xin, yin) {
      const perm = this.perm, permMod12 = this.permMod12;
      let n0 = 0, n1 = 0, n2 = 0;
      const s = (xin + yin) * F2;
      const i = Math.floor(xin + s), j = Math.floor(yin + s);
      const t = (i + j) * G2;
      const x0 = xin - (i - t), y0 = yin - (j - t);
      let i1, j1;
      if (x0 > y0) { i1 = 1; j1 = 0; } else { i1 = 0; j1 = 1; }
      const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
      const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
      const ii = i & 255, jj = j & 255;

      let t0 = 0.5 - x0 * x0 - y0 * y0;
      if (t0 >= 0) {
        const gi = permMod12[ii + perm[jj]];
        t0 *= t0;
        n0 = t0 * t0 * (GRAD[gi][0] * x0 + GRAD[gi][1] * y0);
      }
      let t1 = 0.5 - x1 * x1 - y1 * y1;
      if (t1 >= 0) {
        const gi = permMod12[ii + i1 + perm[jj + j1]];
        t1 *= t1;
        n1 = t1 * t1 * (GRAD[gi][0] * x1 + GRAD[gi][1] * y1);
      }
      let t2 = 0.5 - x2 * x2 - y2 * y2;
      if (t2 >= 0) {
        const gi = permMod12[ii + 1 + perm[jj + 1]];
        t2 *= t2;
        n2 = t2 * t2 * (GRAD[gi][0] * x2 + GRAD[gi][1] * y2);
      }
      return 70 * (n0 + n1 + n2);
    }
  }

  // opts: { octaves, frequency, amplitude, persistence, lacunarity, falloff }
  function fbm(noise, x, z, opts) {
    const octaves = opts.octaves ?? 5;
    const frequency = opts.frequency ?? 0.012;
    const amplitude = opts.amplitude ?? 1.0;
    const persistence = opts.persistence ?? 0.5;
    const lacunarity = opts.lacunarity ?? 2.0;
    let freq = frequency, amp = amplitude, sum = 0, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise.noise2D(x * freq, z * freq);
      norm += amp;
      amp *= persistence;
      freq *= lacunarity;
    }
    let h = norm > 0 ? sum / norm : 0;
    if (opts.falloff) {
      // 径向边缘衰减：四周没入水面，避免地形悬空边界
      const half = opts.size / 2;
      const dx = x / half, dz = z / half;
      const r = Math.min(1, Math.sqrt(dx * dx + dz * dz));
      h *= Math.max(0, 1 - r * r);
    }
    return h;
  }

  global.SimplexNoise = SimplexNoise;
  global.fbm = fbm;
})(typeof self !== 'undefined' ? self : window);
