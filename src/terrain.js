// 高度场地形：domain warp + 大陆遮罩 + ridged fBm，分块 LOD（stride 1/2/4 + 垂直裙边）
// 与视锥剔除。顶点属性：location 0 = position(vec3)，location 1 = normal(vec3)。
(function (global) {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const LOD_TINTS = [            // 调试模式下的分级配色
    [0.30, 0.75, 0.45],
    [0.95, 0.78, 0.30],
    [0.90, 0.40, 0.35],
    [0.55, 0.45, 0.90]
  ];

  // ---------------- 纯计算函数（主线程与 Worker 共用，不触碰 GL） ----------------

  // 热力侵蚀：把过陡的坡角物料摊给最低邻居，几轮迭代即可削掉针尖、形成碎石坡
  function erodeField(heights, N, iterations = 16, talus = 1.0, strength = 0.25) {
    const offs = [-1, 1, -N, N];
    let src = heights;
    let dst = new Float32Array(src.length);
    for (let it = 0; it < iterations; it++) {
      dst.set(src);
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const k = j * N + i;
          const h = src[k];
          // 向每个更低的邻居按 (高差-talus)*strength 分摊物料；
          // 总量上限 ≈ 4*strength*(diff)，strength<=0.25 保证不会过冲震荡
          for (let q = 0; q < 4; q++) {
            const diff = h - src[k + offs[q]];
            if (diff > talus) {
              const move = (diff - talus) * strength;
              dst[k] -= move;
              dst[k + offs[q]] += move;
            }
          }
        }
      }
      const tmp = src; src = dst; dst = tmp;
    }
    if (src !== heights) heights.set(src);
  }

  // 轻微平滑（3×3 加权，权重和=1）：把侵蚀后残留的单格台阶抹成 2~3 格过渡
  function blurField(heights, N, passes = 2) {
    let src = heights;
    let dst = new Float32Array(src.length);
    for (let it = 0; it < passes; it++) {
      dst.set(src);
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const k = j * N + i;
          dst[k] = src[k] * 0.40
            + (src[k - 1] + src[k + 1] + src[k - N] + src[k + N]) * 0.15;
        }
      }
      const tmp = src; src = dst; dst = tmp;
    }
    if (src !== heights) heights.set(src);
  }

  // 峰顶圆润化：只对高海拔区域（≥55% 最大高度起渐入）做更强的 3×3 高斯平滑。
  // 山脊线 cusp 宽度常只有 1–2 格，网格欠采样后表现为沿脊线等距排列的「梳齿」尖刺；
  // 低海拔丘陵/平原/海岸完全不受影响，保持原有地形结构。
  function smoothPeaks(heights, N, threshold = 0.38, passes = 4) {
    let mx = -Infinity;
    for (let k = 0; k < heights.length; k++) if (heights[k] > mx) mx = heights[k];
    if (!(mx > 0)) return;
    let src = heights, dst = new Float32Array(src.length);
    for (let it = 0; it < passes; it++) {
      dst.set(src);
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const k = j * N + i;
          const h = src[k];
          if (h <= threshold * mx) continue;
          const t = smoothstep(threshold, threshold + 0.14, h / mx);
          const b = (src[k] * 4
            + (src[k - 1] + src[k + 1] + src[k - N] + src[k + N]) * 2
            + src[k - N - 1] + src[k - N + 1] + src[k + N - 1] + src[k + N + 1]) / 16;
          dst[k] = h + (b - h) * t;
        }
      }
      const tmp = src; src = dst; dst = tmp;
    }
    if (src !== heights) heights.set(src);
  }

  // 双线性采样高度场（世界坐标 → 高度，米）
  function bilinearHeight(heights, N, size, x, z) {
    const half = size / 2, cell = size / (N - 1);
    let gx = clamp((x + half) / cell, 0, N - 1.001);
    let gz = clamp((z + half) / cell, 0, N - 1.001);
    const i = Math.floor(gx), j = Math.floor(gz);
    const fx = gx - i, fz = gz - j;
    const h00 = heights[j * N + i], h10 = heights[j * N + i + 1];
    const h01 = heights[(j + 1) * N + i], h11 = heights[(j + 1) * N + i + 1];
    const hx0 = h00 + (h10 - h00) * fx, hx1 = h01 + (h11 - h01) * fx;
    return hx0 + (hx1 - hx0) * fz;
  }

  // 中心差分法线（固定采样窗口，各 LOD 一致）
  function terrainNormal(heights, N, size, x, z, e) {
    const hL = bilinearHeight(heights, N, size, x - e, z), hR = bilinearHeight(heights, N, size, x + e, z);
    const hD = bilinearHeight(heights, N, size, x, z - e), hU = bilinearHeight(heights, N, size, x, z + e);
    let nx = -(hR - hL) / (2 * e), ny = 1, nz = -(hU - hD) / (2 * e);
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  }

  // 分级采样高度：以 stride s 为尺度做 3×3 低通（[1,2,1]⊗[1,2,1]/16）。
  // 山脊线宽度常只有 2~4 格，LOD 2/3 直接点采会在山脊上采样出高频锯齿；
  // 先用该级尺度低通再采样，相当于高度场的「mipmap」，粗网格不再欠采样。
  // s=1 时退化为原高度（不改变最精细网格）。
  function lowpassHeight(heights, N, gi, gj, s) {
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

  // 粗一级网格（stride cs）的「实际三角面」在 (gi,gj) 处的线性插值高度：
  // geomorphing 目标。粗网格把每个 cs×cs 方格沿对角线 (i1,j0)–(i0,j1) 分成两个
  // 三角面（与 buildChunkArrays 的索引顺序一致：p0,p2,p1 / p1,p2,p3），顶点
  // 高度为该级低通采样 lowpassHeight(...,cs)。必须按三角面插值而不是双线性/低通
  // 直采，否则 morphK=1 时细网格顶点与粗网格面存在米级高度偏差，LOD 切换会跳变。
  function coarseMeshHeight(heights, N, cells, gi, gj, cs) {
    const i0 = Math.min(Math.floor(gi / cs) * cs, cells);
    const j0 = Math.min(Math.floor(gj / cs) * cs, cells);
    const i1 = Math.min(i0 + cs, cells), j1 = Math.min(j0 + cs, cells);
    const fx = cs > 0 ? (gi - i0) / cs : 0, fz = cs > 0 ? (gj - j0) / cs : 0;
    const h00 = lowpassHeight(heights, N, i0, j0, cs);
    const h10 = lowpassHeight(heights, N, i1, j0, cs);
    const h01 = lowpassHeight(heights, N, i0, j1, cs);
    const h11 = lowpassHeight(heights, N, i1, j1, cs);
    if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }

  // 生成全部分块网格的顶点/索引数组（纯 JS，可放 Worker）。
  // env: {heights, N, size, chunks, cellsPerChunk, strides, skirt, cells}
  // chunkStart/chunkCount：只生成 [chunkStart, chunkStart+chunkCount) 区间的块
  //（Worker 池并行用）；indexOffset 始终按全局块号计算，拼装后与整体生成逐字节一致。
  // 返回 levels: [{pos, nor, coar, idx, meshes}]，meshes[chunkIndex] = {indexOffset, indexCount}
  function buildChunkArrays(env, chunkStart = 0, chunkCountIn = null) {
    const { heights, N, size, chunks, cellsPerChunk: cpc, strides, skirt } = env;
    const half = size / 2, cell = size / (N - 1);
    const totalChunks = chunks * chunks;
    const count = chunkCountIn ?? totalChunks;
    const idx = (i, j) => j * N + i;
    const cellsMax = env.cells ?? cpc * chunks;
    const coarseAt = (gi, gj, cs) => coarseMeshHeight(heights, N, cellsMax, gi, gj, cs);
    const normalAt = (x, z, e) => terrainNormal(heights, N, size, x, z, e);
    const hAtLevel = (gi, gj, s) => lowpassHeight(heights, N, gi, gj, s);

    const levels = [];
    for (let li = 0; li < strides.length; li++) {
      const s = strides[li];
      const n = cpc / s + 1;                          // 每块每边顶点数
      const vcount = n * n + 4 * n;                   // 本体 + 四条裙边
      const idxPerChunk = (n - 1) * (n - 1) * 6 + 4 * (n - 1) * 6;

      const pos = new Float32Array(count * vcount * 3);
      const nor = new Float32Array(count * vcount * 3);
      // 每个顶点的「粗一级高度」morph 目标；最粗级没有更粗网格，目标=自身（不 morph）
      const coarseStride = (li + 1 < strides.length) ? s * 2 : s;
      const coar = new Float32Array(count * vcount);
      const indices = new Uint32Array(count * idxPerChunk);
      const meshes = [];
      let ip = 0;

      for (let cz = 0; cz < chunks; cz++) {
        for (let cx = 0; cx < chunks; cx++) {
          const chunkIndex = cz * chunks + cx;
          if (chunkIndex < chunkStart || chunkIndex >= chunkStart + count) continue;
          const base = (chunkIndex - chunkStart) * vcount;

          for (let b = 0; b < n; b++) {
            for (let a = 0; a < n; a++) {
              const gi = cx * cpc + a * s, gj = cz * cpc + b * s;
              const k = idx(gi, gj);
              const x = -half + gi * cell, z = -half + gj * cell;
              const v = base + b * n + a;
              const hv = hAtLevel(gi, gj, s);
              pos[v * 3] = x; pos[v * 3 + 1] = hv; pos[v * 3 + 2] = z;
              coar[v] = coarseStride !== s ? coarseAt(gi, gj, coarseStride) : hv;
              // 法线中心差分窗口取 6 格（≈9.4m）：山脊是尖棱，窗口太小会在棱线两侧
              // 相邻顶点间产生剧烈法线跳变，着色后的雪线/岩壁阈值就被「梳齿化」。
              const nn = normalAt(x, z, 6 * cell);
              nor[v * 3] = nn[0]; nor[v * 3 + 1] = nn[1]; nor[v * 3 + 2] = nn[2];
            }
          }

          // 裙边：复制边界顶点下移，法线沿用内侧；morph 目标同样下移 skirt
          const skirtY = (gi, gj) => hAtLevel(gi, gj, s) - skirt;
          const skirtCoarse = (gi, gj) =>
            (coarseStride !== s ? coarseAt(gi, gj, coarseStride) : hAtLevel(gi, gj, s)) - skirt;
          const edgeVerts = [];
          for (let a = 0; a < n; a++) {          // 北边（j = cz*cpc + cpc）
            const gi = cx * cpc + a * s, gj = cz * cpc + cpc;
            edgeVerts.push([-half + gi * cell, skirtY(gi, gj), -half + gj * cell, base + (n - 1) * n + a, skirtCoarse(gi, gj)]);
          }
          for (let a = 0; a < n; a++) {          // 南边
            const gi = cx * cpc + a * s, gj = cz * cpc;
            edgeVerts.push([-half + gi * cell, skirtY(gi, gj), -half + gj * cell, base + a, skirtCoarse(gi, gj)]);
          }
          for (let b = 0; b < n; b++) {          // 西边
            const gi = cx * cpc, gj = cz * cpc + b * s;
            edgeVerts.push([-half + gi * cell, skirtY(gi, gj), -half + gj * cell, base + b * n, skirtCoarse(gi, gj)]);
          }
          for (let b = 0; b < n; b++) {          // 东边
            const gi = cx * cpc + cpc, gj = cz * cpc + b * s;
            edgeVerts.push([-half + gi * cell, skirtY(gi, gj), -half + gj * cell, base + b * n + (n - 1), skirtCoarse(gi, gj)]);
          }
          for (let e = 0; e < edgeVerts.length; e++) {
            const ev = edgeVerts[e];
            const v = base + n * n + e;
            pos[v * 3] = ev[0]; pos[v * 3 + 1] = ev[1]; pos[v * 3 + 2] = ev[2];
            coar[v] = ev[4];
            nor[v * 3] = nor[ev[3] * 3];
            nor[v * 3 + 1] = nor[ev[3] * 3 + 1];
            nor[v * 3 + 2] = nor[ev[3] * 3 + 2];
          }

          // 内部三角形（索引值用全局顶点号：分段生成时也能与整体拼装对齐）
          const ibase = chunkIndex * vcount;
          const gi2 = (a, b) => ibase + b * n + a;
          for (let b = 0; b < n - 1; b++) {
            for (let a = 0; a < n - 1; a++) {
              const p0 = gi2(a, b), p1 = gi2(a + 1, b), p2 = gi2(a, b + 1), p3 = gi2(a + 1, b + 1);
              indices[ip++] = p0; indices[ip++] = p2; indices[ip++] = p1;
              indices[ip++] = p1; indices[ip++] = p2; indices[ip++] = p3;
            }
          }
          // 裙边三角形（四条边各 n-1 个四边形）
          const sk = (e, a) => ibase + n * n + e * n + a;
          for (let e = 0; e < 4; e++) {
            for (let a = 0; a < n - 1; a++) {
              let top0, top1;
              if (e === 0) { top0 = gi2(a, n - 1); top1 = gi2(a + 1, n - 1); }
              else if (e === 1) { top0 = gi2(a, 0); top1 = gi2(a + 1, 0); }
              else if (e === 2) { top0 = gi2(0, a); top1 = gi2(0, a + 1); }
              else { top0 = gi2(n - 1, a); top1 = gi2(n - 1, a + 1); }
              const s0 = sk(e, a), s1 = sk(e, a + 1);
              indices[ip++] = top0; indices[ip++] = s0; indices[ip++] = top1;
              indices[ip++] = top1; indices[ip++] = s0; indices[ip++] = s1;
            }
          }

          meshes.push({ indexOffset: chunkIndex * idxPerChunk * 4, indexCount: idxPerChunk });
        }
      }
      levels.push({ pos, nor, coar, idx: indices, meshes });
    }
    return levels;
  }

  class Terrain {
    constructor(gl, opts) {
      this.gl = gl;
      this.size = opts.size ?? 400;
      this.seed = opts.seed ?? 1;
      this.heightScale = opts.heightScale ?? 90;
      this.waterLevel = opts.waterLevel ?? 0;
      this.frequency = opts.frequency ?? 0.012;
      this.octaves = opts.octaves ?? 5;
      this.lodBias = opts.lodBias ?? 1;

      this.chunks = opts.chunks ?? 8;
      this.res = opts.resolution ?? 256;         // 每边格子数
      this.N = this.res + 1;                     // 每边顶点数
      this.cells = this.res;
      this.cellsPerChunk = this.cells / this.chunks;
      this.strides = [1, 2, 4, 8].filter((s) => this.cellsPerChunk % s === 0);
      this.chunkMeshes = [];                     // [level][chunkIndex] = {indexOffset, indexCount}
      this.chunkBounds = [];                     // chunkIndex -> {center, min, max}
      this._uTintLoc = new WeakMap();
      this._uMorphLoc = new WeakMap();

      this.noise = new SimplexNoise(this.seed);
    this.template = opts.template ?? 'none';
    this.templateWeight = opts.templateWeight ?? 1;   // 模板权重 0..1：0 = 纯噪声地形，1 = 完全按模板
      // 裙边只需覆盖「相邻 LOD 差一级」产生的 T 型裂缝（约 2 个 cell 的高差），
      // 过大会在 LOD 边界露出巨大的垂直墙面，所以这里只取 3 倍 cell。
      this.skirt = Math.max(6, 3 * (this.size / this.cells));
      this.erode = opts.erode !== false;
      this._glRes = [];
      if (opts.precomputed) {
        // Worker 异步路径：高度场与网格数组已算好，这里只做 bounds 扫描 + GL 上传
        const d = opts.precomputed;
        this.heights = d.heights;
        this.minHeight = d.minH;
        this.maxHeight = d.maxH;
        this._buildBounds();
        this._uploadChunks(d.levels);
      } else {
        this.heights = new Float32Array(this.N * this.N);
        this._generate();
        this._buildBounds();
        this._buildChunks();
      }
      this._buildHeightTexture();
      this.stats = { drawn: 0, triangles: 0, culled: 0, levels: [0, 0, 0, 0] };
    }

    // 释放 GPU 资源（重建世界时避免显存泄漏）
    dispose() {
      const gl = this.gl;
      for (const r of this._glRes) {
        if (r.vao) gl.deleteVertexArray(r.vao);
        if (r.bufs) for (const b of r.bufs) gl.deleteBuffer(b);
      }
      this._glRes = [];
      this.vaos = [];
      this.chunkMeshes = [];
      if (this.heightTex) { gl.deleteTexture(this.heightTex); this.heightTex = null; }
    }

    _idx(i, j) { return j * this.N + i; }

    // 标准 fBm（lacunarity / gain 可调），返回大致 [-1, 1]
    _fbm(x, z, oct, freq, lac, gain) {
      let sum = 0, amp = 1, f = freq, norm = 0;
      for (let o = 0; o < oct; o++) {
        sum += amp * this.noise.noise2D(x * f, z * f);
        norm += amp;
        amp *= gain;
        f *= lac;
      }
      return sum / norm;
    }

    // Ridged multifractal（Musgrave 风格）：每层用 1-|n| 并加权重反馈，
    // 峰顶尖锐、山脊连续，不会像单纯平滑 fBm 那样出现宽平顶。返回 [0, 1]。
    _ridged(x, z, oct, freq) {
      let sum = 0, amp = 0.5, f = freq, weight = 1, norm = 0;
      for (let o = 0; o < oct; o++) {
        let n = 1 - Math.abs(this.noise.noise2D(x * f, z * f));
        n = n * n * weight;
        weight = clamp(n * 2.0, 0, 1);
        sum += n * amp;
        norm += amp;
        amp *= 0.5;
        f *= 2.1;
      }
      return sum / norm;
    }

    // ---- 高度场：域扭曲 + 岛屿遮罩 + 丘陵 fBm + 山脊 fBm + 细节 ----
    // 量纲约定：水位 = 0，最高峰 ≈ 0.8，海底 ≈ -0.34；_generate 里再统一缩放到 heightScale。
    // 模板权重 templateWeight ∈ [0,1]：0 = 纯噪声地形（忽略模板），1 = 完全按模板宏观
    // 高程 + 模板 detail 遮罩噪声细节；中间值在两者之间线性混合。
    _rawHeight(x, z) {
      const n = this.noise;
      const f0 = this.frequency;                      // 地貌密度（旧称基频，面板可调）
      const oct = this.octaves;
      const half = this.size / 2;

      // 域扭曲：让山脊弯曲、避免噪声网格感（幅值随世界尺寸缩放）
      const warpAmp = this.size * 0.09, warpFreq = 0.0033;
      const wx = x + warpAmp * n.noise2D(x * warpFreq + 11.3, z * warpFreq - 4.1);
      const wz = z + warpAmp * n.noise2D(x * warpFreq - 7.7, z * warpFreq + 9.4);

      // ---- 预制地理模板（templates-data.js / templates.js）与噪声地形按 templateWeight 融合 ----
      // 模板坐标 u: 0 西 → 1 东（+x 为东），v: 0 北 → 1 南（+z 为南）。
      // 模板来自真实高程数据（见 tools/fetch-dem.py 与 templates-data.js 元数据），自带
      // 世界边缘盒式 falloff。为保证权重 100% 时与实际地形一致：模板分支不做域扭曲，
      // 噪声只按 detail 遮罩叠加很轻的细节纹理（约 ±0.07 高度单位）。
      const tpl = this.template && this.template !== 'none' && global.TerrainTemplates
        ? global.TerrainTemplates.get(this.template) : null;
      const wTpl = tpl ? clamp(this.templateWeight == null ? 1 : this.templateWeight, 0, 1) : 0;

      // 两套地形共用的山脊/细节噪声（频率相同，只算一次）
      const rid = this._ridged(wx, wz, 4, f0 * 0.62);
      const rid2 = Math.pow(1 - Math.abs(this._fbm(wx, wz, 2, f0 * 1.70, 2.0, 0.5)), 2.2);
      const rid3 = Math.pow(1 - Math.abs(this._fbm(wx + 5.1, wz + 8.7, 1, f0 * 3.1, 2.0, 0.5)), 2.0);
      const detail = this._fbm(wx, wz, 3, f0 * 4.20, 2.1, 0.5);

      let hTpl = 0, tplTerms = null;
      if (wTpl > 0) {
        const uw = clamp(x / this.size + 0.5, 0, 1);
        const vw = clamp(z / this.size + 0.5, 0, 1);
        const macro = tpl.height(uw, vw);
        const det = tpl.detail(uw, vw) * smoothstep(0.0, 0.08, macro);
        const hillsT = this._fbm(wx, wz, oct, f0 * 1.6, 2.03, 0.50);
        // 细节幅度 0.07：真实地形已含宏观起伏，噪声只提供近景颗粒感，
        // 不能盖过模板的地理格局。
        const reliefT = 0.55 * hillsT
          + 1.00 * (0.55 * Math.pow(rid, 2.2) + 0.12 * rid + 0.09 * rid2 + 0.035 * rid3)
          + 0.08 * detail;
        hTpl = clamp(macro + det * 0.07 * (reliefT - 0.08), -0.34, 1.0);
        if (this._termsEnabled) {
          tplTerms = { template: this.template, templateWeight: wTpl, u: uw, v: vw, macro, det, hills: hillsT, rid, relief: reliefT, h: hTpl };
        }
      }
      if (wTpl >= 1) {
        if (this._termsEnabled) this._lastTerms = tplTerms;
        return hTpl;
      }

      // ---- 纯噪声地形（无模板 / 权重 < 1 时作为底图） ----
      // 岛屿遮罩：低频噪声决定海陆，再乘径向衰减保证四周被海包围
      // smoothstep 范围放宽 → 海岸缓坡，避免出现 20m+ 的垂直海崖
      const cont = this._fbm(wx, wz, 3, f0 * 0.30, 2.0, 0.5);
      let land = smoothstep(-0.20, 0.45, cont);
      const r = Math.hypot(x, z) / half;
      land *= 1 - smoothstep(0.72, 0.99, r);
      land = clamp(land, 0, 1);

      let hBase, hills = 0, mmask = 0;
      if (land <= 0.0005) {
        hBase = -0.34;                               // 远海：平坦海盆
      } else {
        // 丘陵：幅值可正可负，形成山谷与缓坡（可见的山谷是远景层次的关键）
        hills = this._fbm(wx, wz, oct, f0, 2.03, 0.50);
        // 山脉分布：只在部分区域成山，其余保持丘陵（范围宽 → 有山麓过渡）
        mmask = smoothstep(-0.10, 0.55, this._fbm(wx + 31.7, wz - 12.4, 3, f0 * 0.34, 2.0, 0.5));
        const relief = 0.20                          // 基准陆地高度（高于水位，避免整岛贴水）
          + 0.34 * hills                             // 丘陵起伏（±）
          + 0.55 * Math.pow(rid, 2.2) * mmask        // 山脉主脊（高次幂 → 只有脊线隆起，避免整片高台）
          + 0.12 * rid * mmask                       // 山体体积，避免只有一条细脊
          + 0.09 * rid2 * mmask                      // 破碎山脊
          + 0.035 * rid3 * mmask                     // 宽缓山体起伏（低频，消圆包）
          + 0.085 * detail;                          // 细节（3 倍频；近景颗粒感主要由着色器微法线补足）
        // 陆地 → 海底连续过渡；海床加一点细节起伏，避免大场景下海底像一块平板
        hBase = relief * land - 0.34 * (1 - land) + 0.06 * detail * (1 - land);
      }

      let h = hBase;
      if (wTpl > 0) h = hBase + (hTpl - hBase) * wTpl;  // 权重混合：0 → 纯噪声，1 → 模板

      // 分量仅按需记录（每样本分配对象在百万级采样下是纯 GC 压力）；
      // 探针工具置 _termsEnabled = true 后 terms() 才有内容
      if (this._termsEnabled) {
        this._lastTerms = Object.assign(
          { land, cont, r, wx, wz, hills, rid, mmask, rid2, rid3, detail, h, template: tpl ? this.template : 'none', templateWeight: wTpl },
          tplTerms || {}
        );
      }
      return h;
    }

    // 调试用：返回上一次 _rawHeight 的各分量（高度场探针工具会打印）
    terms() { return this._lastTerms; }

    _generate() {
      const half = this.size / 2, cell = this.size / (this.N - 1);
      const raw = new Float32Array(this.N * this.N);
      let maxRaw = 1e-6;
      for (let j = 0; j < this.N; j++) {
        for (let i = 0; i < this.N; i++) {
          const k = this._idx(i, j);
          const v = this._rawHeight(-half + i * cell, -half + j * cell);
          raw[k] = v;
          if (v > maxRaw) maxRaw = v;
        }
      }
      const scale = this.heightScale / maxRaw;
      for (let j = 0; j < this.N; j++) {
        for (let i = 0; i < this.N; i++) {
          const k = this._idx(i, j);
          this.heights[k] = raw[k] * scale;
        }
      }
      // 位移后重新求最大值，供着色器计算雪线 / 归一化高度
      let mn = Infinity, mx = -Infinity;
      for (let k = 0; k < this.heights.length; k++) {
        const h = this.heights[k];
        if (h < mn) mn = h;
        if (h > mx) mx = h;
      }
      this.minHeight = mn;
      this.maxHeight = mx;
      // talus 随高度缩放抬高（陡坡才滑移），避免低阈值在 130m 山体上
      // 铺满整个坡面形成「叠饼」阶梯；blur 2 遍把残留台阶抹成过渡
      if (this.erode) { this._erode(12, 2.4, 0.30); this._blur(2); smoothPeaks(this.heights, this.N, 0.38, 4); }
    }

    // 热力侵蚀（talus / thermal erosion）：见模块级 erodeField
    _erode(iterations = 16, talus = 1.0, strength = 0.25) {
      erodeField(this.heights, this.N, iterations, talus, strength);
    }

    // 轻微平滑：见模块级 blurField
    _blur(passes = 2) {
      blurField(this.heights, this.N, passes);
    }

    _buildBounds() {
      const half = this.size / 2, cell = this.size / (this.N - 1);
      const cpc = this.cellsPerChunk;
      this.chunkBounds = [];
      for (let cz = 0; cz < this.chunks; cz++) {
        for (let cx = 0; cx < this.chunks; cx++) {
          let mn = Infinity, mx = -Infinity;
          for (let j = cz * cpc; j <= (cz + 1) * cpc; j++) {
            for (let i = cx * cpc; i <= (cx + 1) * cpc; i++) {
              const h = this.heights[this._idx(i, j)];
              if (h < mn) mn = h;
              if (h > mx) mx = h;
            }
          }
          const x0 = -half + cx * cpc * cell, z0 = -half + cz * cpc * cell;
          const x1 = -half + (cx + 1) * cpc * cell, z1 = -half + (cz + 1) * cpc * cell;
          this.chunkBounds.push({
            min: [x0, mn - this.skirt, z0],
            max: [x1, mx + 0.5, z1],
            center: [(x0 + x1) / 2, (mn + mx) / 2, (z0 + z1) / 2]
          });
        }
      }
    }

    // ---- 分块多级网格：数组生成（纯计算，可由 Worker 预生成）+ GL 上传 ----
    _buildChunks() {
      const levels = buildChunkArrays({
        heights: this.heights, N: this.N, size: this.size,
        chunks: this.chunks, cellsPerChunk: this.cellsPerChunk,
        strides: this.strides, skirt: this.skirt, cells: this.cells
      });
      this._uploadChunks(levels);
    }

    _uploadChunks(levels) {
      const gl = this.gl;
      this.chunkMeshes = [];
      this.vaos = [];
      this.indexCounts = [];
      for (const lv of levels) {
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const bufs = [];
        const upload = (data, loc, size) => {
          const buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
          bufs.push(buf);
        };
        upload(lv.pos, 0, 3);
        upload(lv.nor, 1, 3);
        upload(lv.coar, 2, 1);
        const ibo = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lv.idx, gl.STATIC_DRAW);
        bufs.push(ibo);
        gl.bindVertexArray(null);
        this._glRes.push({ vao, bufs });
        this.vaos.push(vao);
        this.chunkMeshes.push(lv.meshes);
      }
    }

    _normalAt(x, z, e) {
      return terrainNormal(this.heights, this.N, this.size, x, z, e);
    }

    // 粗一级网格（stride cs）「实际三角面」在 (gi,gj) 处的插值高度：即粗一级网格面
    // 在同一水平位置的高度。顶点向它 morph 后，本级网格在过渡距离处恰好收敛为
    // 下一级网格的形状，切换 LOD 时不再跳变（geomorphing）。
    _coarseHeightAt(gi, gj, cs) {
      return coarseMeshHeight(this.heights, this.N, this.cells, gi, gj, cs);
    }

    _buildHeightTexture() {
      const gl = this.gl;
      this.heightTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
      // R16F（半浮点）在 WebGL2 里可线性过滤；R32F 只能 NEAREST，会让水深/岸线泡沫出现块状锯齿。
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, this.N, this.N, 0, gl.RED, gl.FLOAT, this.heights);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    heightAt(x, z) {
      return bilinearHeight(this.heights, this.N, this.size, x, z);
    }

    // 依据距离选 LOD，并做视锥剔除；返回统计
    draw(opts) {
      const gl = this.gl;
      const planes = opts.planes;
      const cam = opts.cameraPos;
      const chunkSize = this.size / this.chunks;
      // LOD 距离阈值按分块尺寸缩放：近处精细、远处合并，配合裙边遮裂缝
      const nearD = 3.5 * chunkSize * this.lodBias;
      const midD = 7.0 * chunkSize * this.lodBias;
      const farD = 14.0 * chunkSize * this.lodBias;
      const buckets = [[], [], [], []];
      let culled = 0;
      const levelOf = new Int8Array(this.chunkBounds.length).fill(-1);
      const chunkDist = new Float32Array(this.chunkBounds.length);

      for (let ci = 0; ci < this.chunkBounds.length; ci++) {
        const b = this.chunkBounds[ci];
        if (planes && !Mat4.aabbVisible(planes, b.min, b.max)) { culled++; continue; }
        const d = Math.hypot(cam[0] - b.center[0], (cam[1] - b.center[1]) * 0.6, cam[2] - b.center[2]);
        chunkDist[ci] = d;
        let li = 0;
        if (d > farD) li = 3;
        else if (d > midD) li = 2;
        else if (d > nearD) li = 1;
        levelOf[ci] = Math.min(li, this.strides.length - 1);
      }

      // 相邻 chunk 的 LOD 最多相差一级，否则 T 型裂缝会大到裙边遮不住
      const cc = this.chunks;
      for (let pass = 0; pass < 4; pass++) {
        let changed = false;
        for (let cz = 0; cz < cc; cz++) {
          for (let cx = 0; cx < cc; cx++) {
            const i = cz * cc + cx;
            if (levelOf[i] < 0) continue;
            const nbs = [cx > 0 ? i - 1 : -1, cx < cc - 1 ? i + 1 : -1, cz > 0 ? i - cc : -1, cz < cc - 1 ? i + cc : -1];
            for (const n of nbs) {
              if (n < 0 || levelOf[n] < 0) continue;
              if (levelOf[i] > levelOf[n] + 1) { levelOf[i] = levelOf[n] + 1; changed = true; }
              else if (levelOf[n] > levelOf[i] + 1) { levelOf[n] = levelOf[i] + 1; changed = true; }
            }
          }
        }
        if (!changed) break;
      }

      for (let ci = 0; ci < levelOf.length; ci++) {
        if (levelOf[ci] >= 0) buckets[levelOf[ci]].push(ci);
      }

      let drawn = 0, tris = 0;
      const levels = [0, 0, 0, 0];
      // geomorphing：块中心距离逼近「升到粗一级」的阈值时，顶点向粗一级表面插值，
      // 到达阈值时恰好完全收敛 → LOD 切换无跳变。morphK = clamp((d-0.75T)/(0.25T))
      const morphT = [nearD, midD, farD, Infinity];
      let uMorphLoc;
      if (opts.prog) {
        uMorphLoc = this._uMorphLoc.get(opts.prog);
        if (uMorphLoc === undefined) {
          uMorphLoc = gl.getUniformLocation(opts.prog, 'uMorphK');
          this._uMorphLoc.set(opts.prog, uMorphLoc);
        }
      }
      for (let li = 0; li < this.strides.length; li++) {
        const list = buckets[li];
        if (!list.length) continue;
        gl.bindVertexArray(this.vaos[li]);
        if (opts.debug && opts.prog) {
          let loc = this._uTintLoc.get(opts.prog);
          if (loc === undefined) {
            loc = gl.getUniformLocation(opts.prog, 'uTint');
            this._uTintLoc.set(opts.prog, loc);
          }
          if (loc) gl.uniform3fv(loc, LOD_TINTS[li]);
        }
        const meshes = this.chunkMeshes[li];
        for (let i = 0; i < list.length; i++) {
          const ci = list[i];
          const T = morphT[li];
          const mk = T === Infinity ? 0 : clamp((chunkDist[ci] - 0.75 * T) / (0.25 * T), 0, 1);
          if (uMorphLoc) gl.uniform1f(uMorphLoc, mk);
          const m = meshes[ci];
          gl.drawElements(gl.TRIANGLES, m.indexCount, gl.UNSIGNED_INT, m.indexOffset);
          drawn++;
          tris += m.indexCount / 3;
          levels[li]++;
        }
      }
      gl.bindVertexArray(null);
      this.stats = { drawn, triangles: tris, culled, levels };
      return this.stats;
    }
  }

  // ---- Worker 池并行的纯计算接口（结果与单线程 computeBuild 逐元素一致） ----

  // 噪声原始场按行分段 [j0, j1)：各 Worker 用相同 seed 重建置换表，
  // Simplex 噪声是纯函数，分段结果与整体生成完全一致。返回 {band, maxRaw}（段内最大值）。
  Terrain.fieldBand = function (opts, j0, j1) {
    const size = opts.size ?? 400;
    const res = opts.resolution ?? 256;
    const N = res + 1;
    const inst = Object.create(Terrain.prototype);
    inst.size = size;
    inst.frequency = opts.frequency ?? 0.012;
    inst.octaves = opts.octaves ?? 5;
    inst.template = opts.template ?? 'none';
    inst.templateWeight = opts.templateWeight ?? 1;
    inst.noise = new SimplexNoise(opts.seed ?? 1);
    const band = new Float32Array(Math.max(0, j1 - j0) * N);
    let maxRaw = 1e-6;
    const half = size / 2, cell = size / (N - 1);
    for (let j = j0; j < j1; j++) {
      for (let i = 0; i < N; i++) {
        const v = inst._rawHeight(-half + i * cell, -half + j * cell);
        const k = (j - j0) * N + i;
        band[k] = v;
        if (v > maxRaw) maxRaw = v;
      }
    }
    return { band, maxRaw };
  };

  // 缩放 + 侵蚀 + 平滑 + min/max（与同步 _generate 顺序一致：min/max 取侵蚀前）
  Terrain.scaleErode = function (raw, N, maxRaw, heightScale, erode) {
    const heights = new Float32Array(raw.length);
    const scale = (heightScale ?? 90) / maxRaw;
    for (let k = 0; k < raw.length; k++) heights[k] = raw[k] * scale;
    let mn = Infinity, mx = -Infinity;
    for (let k = 0; k < heights.length; k++) {
      const h = heights[k];
      if (h < mn) mn = h;
      if (h > mx) mx = h;
    }
    if (erode !== false) {
      erodeField(heights, N, 12, 2.4, 0.30);
      blurField(heights, N, 2);
      smoothPeaks(heights, N, 0.38, 4);
    }
    return { heights, minH: mn, maxH: mx };
  };

  // 分块网格数组按块区间分段（并行建网格）
  Terrain.meshBand = function (heights, env, chunkStart, chunkCount) {
    return buildChunkArrays(Object.assign({}, env, { heights }), chunkStart, chunkCount);
  };

  // 纯计算构建（无 GL，供单 Worker / 回退路径调用）：
  // 噪声原始场（可复用缓存，heightScale 快速路径）→ 缩放 → 侵蚀 → 分块网格数组。
  // 返回 {heights, minH, maxH, N, strides, skirt, levels, raw, maxRaw}；
  // raw/maxRaw 仅在本次实际计算了原始场时返回（调用方拿去缓存）。
  Terrain.computeBuild = function (opts) {
    const size = opts.size ?? 400;
    const res = opts.resolution ?? 256;
    const N = res + 1;
    const chunks = opts.chunks ?? 8;
    const strides = [1, 2, 4, 8].filter((s) => (res / chunks) % s === 0);
    const skirt = Math.max(6, 3 * (size / res));
    const inst = Object.create(Terrain.prototype);
    inst.size = size;
    inst.frequency = opts.frequency ?? 0.012;
    inst.octaves = opts.octaves ?? 5;
    inst.template = opts.template ?? 'none';
    inst.templateWeight = opts.templateWeight ?? 1;
    inst.noise = new SimplexNoise(opts.seed ?? 1);

    let raw, maxRaw, fromCache = false;
    if (opts.rawField && opts.maxRaw) {
      // 快速路径：seed/octaves/frequency 未变，直接复用缓存原始场，免重算噪声
      raw = opts.rawField; maxRaw = opts.maxRaw; fromCache = true;
    } else {
      raw = new Float32Array(N * N);
      maxRaw = 1e-6;
      const half = size / 2, cell = size / (N - 1);
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const k = j * N + i;
          const v = inst._rawHeight(-half + i * cell, -half + j * cell);
          raw[k] = v;
          if (v > maxRaw) maxRaw = v;
        }
      }
    }

    const se = Terrain.scaleErode(raw, N, maxRaw, opts.heightScale ?? 90, opts.erode);
    const levels = buildChunkArrays({
      heights: se.heights, N, size, chunks, cellsPerChunk: res / chunks,
      strides, skirt, cells: res
    });

    return {
      heights: se.heights, minH: se.minH, maxH: se.maxH, N, strides, skirt, levels,
      raw: fromCache ? null : raw, maxRaw: fromCache ? 0 : maxRaw
    };
  };

  global.Terrain = Terrain;
})(typeof self !== 'undefined' ? self : window);
