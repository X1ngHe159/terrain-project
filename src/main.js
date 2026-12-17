// 入口：GL 初始化、模块装配、平面反射 Pass、主循环、面板交互与截图/基准测试接口。
(function () {
  const canvas = document.getElementById('glcanvas');
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) {
    document.body.innerHTML = '<p style="color:#fff;padding:20px">当前浏览器不支持 WebGL2。</p>';
    return;
  }

  const APP = (window.__APP__ = { gl, error: null, ready: false });
  const capture = new URLSearchParams(location.search).has('capture');
  const Q = new URLSearchParams(location.search);
  const qf = (k, d) => (Q.has(k) ? parseFloat(Q.get(k)) : d);
  const qs = (k, d) => (Q.has(k) ? Q.get(k) : d);

  function fail(err) {
    APP.error = String(err && err.stack || err);
    console.error(err);
    window.__READY__ = false;
  }
  window.addEventListener('error', (e) => { APP.error = String(e.message); });
  window.addEventListener('unhandledrejection', (e) => { APP.error = String(e.reason); });

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const $ = (id) => document.getElementById(id);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  function smoothstep01(a, b, x) {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }

  // ---------------- 参数 ----------------
  const params = {
    seed: qf('seed', 1), octaves: qf('octaves', 5), frequency: qf('freq', 0.0045),
    heightScale: qf('height', 130), snowLine: qf('snow', NaN),
    waterLevel: qf('water', 0), fogFar: qf('fog', 2610),
    dayTime: qf('time', 0.34), autoTime: Q.has('auto') ? Q.get('auto') === '1' : false,
    debugLOD: Q.get('debugLod') === '1',
    lodBias: qf('lodBias', 1), cull: Q.get('cull') !== '0',
    waterOn: Q.get('waterOn') !== '0', reflect: Q.get('reflect') !== '0',
    template: qs('template', 'none'),
    templateWeight: qf('tplw', 100)   // 模板权重（%）：0 = 纯噪声地形，100 = 完全按模板
  };
  const worldSize = qf('size', 2000);
  const snowLocked = Q.has('snow');
  if (!Number.isFinite(params.snowLine)) params.snowLine = params.heightScale * 0.70;
  const TEMPLATE_LABELS = { none: '群岛', china: '中国大陆', japan: '日本列岛', alps: '阿尔卑斯', rockies: '落基山' };

  // ---------------- 面板字段规格 ----------------
  // 每个数值参数 = 滑条 + 可直接键盘输入的数字框 + 数值显示 span（seed 无滑条，
  // 数字框即 #seed 本身）。滑条保留原 id（自动化脚本依赖）；数字框 id 为 <key>Num；
  // 数值 span 保留原 id 并随拖动即时刷新。
  // 面板改动采用「暂存 → 应用」：拖动/输入只即时更新显示，不改变已渲染的场景；
  // 点击「重新生成地形」按钮后才统一应用到 params 并重建地形（见 markPending/applyPending）。
  const FIELDS = {
    seed:        { range: null,          num: 'seed',           val: 'seedVal', min: 0,     max: 2147483647, step: 1,      decimals: 0, kind: 'rebuild' },
    octaves:     { range: 'octaves',     num: 'octavesNum',     val: 'octVal',  min: 1,     max: 8,          step: 1,      decimals: 0, kind: 'rebuild' },
    frequency:   { range: 'frequency',   num: 'frequencyNum',   val: 'freqVal', min: 0.002, max: 0.040,      step: 0.0005, decimals: 4, kind: 'rebuild' },
    templateWeight: { range: 'templateWeight', num: 'templateWeightNum', val: 'templateWeightVal', min: 0, max: 100, step: 1, decimals: 0, kind: 'rebuild' },
    heightScale: { range: 'heightScale', num: 'heightScaleNum', val: 'hVal',    min: 10,    max: 200,        step: 1,      decimals: 0, kind: 'rebuild' },
    snowLine:    { range: 'snowLine',    num: 'snowLineNum',    val: 'snowVal', min: -40,   max: 220,        step: 1,      decimals: 0, kind: 'snow' },
    waterLevel:  { range: 'waterLevel',  num: 'waterLevelNum',  val: 'waterVal', min: -10,  max: 25,         step: 0.5,    decimals: 1, kind: 'water' },
    fogFar:      { range: 'fogFar',      num: 'fogFarNum',      val: 'fogVal',  min: 150,   max: 4000,       step: 20,     decimals: 0, kind: 'fog' },
    dayTime:     { range: 'dayTime',     num: 'dayTimeNum',     val: 'timeVal', min: 0,     max: 1,          step: 0.005,  decimals: 3, kind: 'time' }
  };
  const FIELD_KEYS = Object.keys(FIELDS);

  // 解析输入框文本：空串 / 非法值（NaN）返回 null，调用方保留当前有效状态
  function parseFieldValue(text) {
    if (text == null) return null;
    const s = String(text).trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  // 夹取到 [min, max] 并吸附到 step 网格：滑条只接受网格上的值，吸附后
  // 滑条 / 数字框 / params 三者始终一致；max 不在网格上时（如 fogFar 4000，
  // 150+20k 最大只到 3990）取不超过 max 的最大网格值，与滑条行为一致。
  function snapField(f, raw) {
    if (raw == null || !Number.isFinite(raw)) return null;
    let x = Math.min(f.max, Math.max(f.min, raw));
    if (f.step > 0) {
      let x2 = f.min + Math.round((x - f.min) / f.step) * f.step;
      if (x2 > f.max) x2 = Math.max(f.min, f.max - ((f.max - f.min) % f.step));
      x = Math.min(f.max, Math.max(f.min, x2));
    }
    x = Number(x.toFixed(f.decimals));
    return x === 0 ? 0 : x;      // 归一化 -0
  }

  // 数字框里的文本（紧凑、无多余尾零）；数值显示 span 维持旧版格式
  function fieldText(f, v) {
    return f.decimals === 0 ? String(Math.round(v)) : String(+v.toFixed(f.decimals));
  }
  const SPAN_FMT = {
    frequency: (v) => v.toFixed(4),
    snowLine: (v) => v.toFixed(0),
    waterLevel: (v) => v.toFixed(1),
    dayTime: (v) => v.toFixed(2),
    templateWeight: (v) => `${Math.round(v)}%`
  };

  // 把数值写进面板：数字框 + 滑条 + 数值 span。
  //   opts.keepNum     → 不动数字框（数字框输入过程中保留用户正在敲的原文）
  //   opts.keepFocused → 数字框聚焦时保留原文（失焦 / 回车时再规范化）
  function writeField(key, v, opts) {
    const f = FIELDS[key];
    if (!f) return;
    const numEl = $(f.num);
    if (numEl && !(opts && (opts.keepNum || (opts.keepFocused && document.activeElement === numEl)))) {
      numEl.value = fieldText(f, v);
    }
    if (f.range) {
      const rangeEl = $(f.range);
      if (rangeEl && rangeEl.value !== fieldText(f, v)) rangeEl.value = fieldText(f, v);
    }
    const span = f.val ? $(f.val) : null;
    if (span) span.textContent = SPAN_FMT[key] ? SPAN_FMT[key](v) : String(v);
  }

  // 从面板读取参数（buildWorld 入口调用）：滑条是 rebuild 类参数的权威值，
  // seed 以 #seed 数字框为准；夹取 / 吸附后统一回写滑条、数字框与显示。
  function readPanel() {
    for (const key of FIELD_KEYS) {
      const f = FIELDS[key];
      const srcEl = $(f.range || f.num);
      const parsed = srcEl ? parseFieldValue(srcEl.value) : null;
      const v = snapField(f, parsed != null ? parsed : params[key]);
      if (v != null) params[key] = v;
      writeField(key, params[key], { keepFocused: true });
    }
    if (!Number.isFinite(params.snowLine)) params.snowLine = params.heightScale * 0.70;
    const tplEl = $('template');
    if (tplEl && tplEl.value) params.template = tplEl.value;
  }

  // 把 params（含 URL 覆盖值）规范化后写回面板全部控件与数字框，
  // 之后 readPanel 读到的就是同一份数据
  function syncPanel() {
    for (const key of FIELD_KEYS) {
      const f = FIELDS[key];
      const v = snapField(f, params[key]);
      if (v != null) params[key] = v;
      writeField(key, params[key]);
    }
    $('autoTime').checked = !!params.autoTime;
    $('lodDebug').checked = !!params.debugLOD;
    const waterEl = $('waterOn');
    if (waterEl) waterEl.checked = !!params.waterOn;
    const reflectEl = $('reflect');
    if (reflectEl) reflectEl.checked = !!params.reflect;
    if (Q.get('mode')) $('camMode').value = Q.get('mode');
    const tplEl = $('template');
    if (tplEl && TEMPLATE_LABELS[params.template]) tplEl.value = params.template;
    const tplVal = $('templateVal');
    if (tplVal) tplVal.textContent = TEMPLATE_LABELS[params.template] || '群岛';
  }

  // ---------------- 程序与 uniform 定位缓存 ----------------
  const skyProg = createProgram(gl, SKY_VS, SKY_FS);
  const terrainProg = createProgram(gl, TERRAIN_VS, TERRAIN_FS);
  const waterProg = createProgram(gl, WATER_VS, WATER_FS);

  function uniforms(prog) {
    const map = new Map();
    return (name) => {
      if (!map.has(name)) map.set(name, gl.getUniformLocation(prog, name));
      return map.get(name);
    };
  }
  const uSky = uniforms(skyProg);
  const uTerrain = uniforms(terrainProg);

  const emptyVao = gl.createVertexArray();

  // ---------------- 模块实例 ----------------
  const lights = new Lights();
  lights.setTime(params.dayTime);
  lights.auto = params.autoTime;
  const camera = new Camera(canvas, { bounds: worldSize / 2 - 6 });

  let terrain = null;
  let water = null;
  let reflection = null;       // { fbo, tex, depth, w, h }
  let stats = { fps: 0, triangles: 0, reflectionTriangles: 0, drawn: 0, culled: 0, levels: [0, 0, 0, 0] };

  // ---------------- 平面反射 FBO ----------------
  function ensureReflectionTarget(w, h) {
    if (reflection && reflection.w === w && reflection.h === h) return;
    if (reflection) {
      gl.deleteFramebuffer(reflection.fbo);
      gl.deleteTexture(reflection.tex);
      gl.deleteRenderbuffer(reflection.depth);
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) fail('reflection FBO incomplete: ' + status);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    reflection = { fbo, tex, depth, w, h };
  }

  // ---------------- 世界构建（Worker 池并行生成 + 主线程一次性换装） ----------------
  // 噪声采样按行分段、网格构建按块分段，分发到 K 个 Worker 并行执行（K=核数-1，
  // 上限 4）；主线程只做组装与 GPU 上传。生成期间旧场景持续渲染，完成后一帧内
  // 换装 → 滑条拖动零卡顿。Worker 不可用（file:// / 被禁用）时回退主线程同步构建。
  const terrainOpts = () => ({
    size: worldSize, resolution: qf('res', 1280), chunks: qf('chunks', 16),
    heightScale: params.heightScale, seed: params.seed,
    octaves: params.octaves, frequency: params.frequency,
    waterLevel: params.waterLevel, lodBias: params.lodBias,
    erode: Q.get('erode') !== '0', template: params.template,
    templateWeight: params.templateWeight / 100
  });

  const stridesFor = (res, chunks) => [1, 2, 4, 8].filter((s) => (res / chunks) % s === 0);
  const cacheKey = (o) => [o.seed, o.octaves, o.frequency, o.size, o.resolution, o.template, o.templateWeight].join('|');
  const envFor = (o, strides) => ({
    N: o.resolution + 1, size: o.size, chunks: o.chunks,
    cellsPerChunk: o.resolution / o.chunks, strides,
    skirt: Math.max(6, 3 * (o.size / o.resolution)), cells: o.resolution
  });

  let pool = null;          // [{ w }]，K 个 Worker
  let activeJob = null;     // 当前构建任务状态机
  let queuedOpts = null;    // 最新请求；Worker 忙时排队，完成后合并为一次
  let jobId = 0;
  // 噪声原始场缓存：seed/octaves/frequency/size/res 不变时（拖高度缩放）
  // 跳过采样阶段，直接进入侵蚀 + 网格阶段
  let rawCache = { key: null, raw: null, maxRaw: 0 };

  function adoptWorld(data, buildMs, fromCache) {
    const t0 = performance.now();
    const old = terrain;
    terrain = new Terrain(gl, Object.assign(terrainOpts(), { precomputed: data }));
    if (old) old.dispose();
    // 水面：全网 16000m 覆盖（worldSize*8），非均匀网格（中心/近岸密），288×288 承载涌浪几何位移
    if (!water) water = new Water(gl, {
      level: params.waterLevel, size: worldSize * 8, resolution: 288, time: qf('wt', 0)
    });
    water.setLevel(params.waterLevel);
    camera.bounds = worldSize / 2 - 6;
    lights.setTime(params.dayTime);
    APP.lastBuildMs = +(buildMs + (performance.now() - t0)).toFixed(1);
    APP.lastBuildFast = !!fromCache;
    setLoading(false);
  }

  function setLoading(on, pct) {
    const el = $('loadBadge');
    if (el) {
      el.classList.toggle('show', !!on);
      if (on) $('loadText').textContent = pct != null ? `生成地形中… ${pct}%` : '生成地形中…';
    }
  }

  function syncBuild() {
    const o = terrainOpts();
    const data = Terrain.computeBuild({
      size: o.size, resolution: o.resolution, chunks: o.chunks,
      heightScale: o.heightScale, seed: o.seed, octaves: o.octaves,
      frequency: o.frequency, erode: o.erode, template: o.template,
      templateWeight: o.templateWeight
    });
    adoptWorld(data, 0, false);
  }

  function buildWorld() {
    if (!Number.isFinite(params.snowLine)) params.snowLine = params.heightScale * 0.70;
    if (!pool) { syncBuild(); return; }
    queuedOpts = terrainOpts();
    tryStart();
  }

  // ---------------- 面板「暂存改动」状态 ----------------
  // 拖动滑条 / 键盘输入只更新控件与数值显示，不修改已应用的 params；
  // 按钮「重新生成地形」触发 applyPending()：把面板值写入 params、即时应用
  // 外观类参数（水位/昼夜），然后重建地形。未应用改动期间给按钮加高亮和提示。
  function markPending() {
    const btn = $('regen');
    if (btn) btn.classList.add('dirty');
    const hint = $('pendingHint');
    if (hint) hint.classList.add('show');
  }
  function clearPending() {
    const btn = $('regen');
    if (btn) btn.classList.remove('dirty');
    const hint = $('pendingHint');
    if (hint) hint.classList.remove('show');
  }
  function applyPending() {
    readPanel();
    if (!Number.isFinite(params.snowLine)) params.snowLine = params.heightScale * 0.70;
    if (water) water.setLevel(params.waterLevel);
    lights.setTime(params.dayTime);
    clearPending();
  }

  function tryStart() {
    if (activeJob || !queuedOpts || !pool) return;
    const o = queuedOpts;
    queuedOpts = null;
    const id = ++jobId;
    activeJob = {
      id, o, t0: performance.now(), fromCache: rawCache.key === cacheKey(o),
      phase: 'field', bands: new Array(pool.length), bandCount: 0,
      parts: new Array(pool.length), partCount: 0
    };
    setLoading(true);
    if (activeJob.fromCache) {
      // 快速路径：原始场命中缓存，直接进入侵蚀阶段
      startErodePhase(activeJob);
    } else {
      // 噪声采样按行分段并行（各 Worker 用相同 seed 重建置换表，结果与单线程一致）
      const N = o.resolution + 1;
      const rows = Math.ceil(N / pool.length);
      pool.forEach((pw, i) => {
        const j0 = Math.min(i * rows, N), j1 = Math.min(j0 + rows, N);
        pw.w.postMessage({
          type: 'field', id, w: i, j0, j1,
          opts: { size: o.size, resolution: o.resolution, seed: o.seed, octaves: o.octaves, frequency: o.frequency, template: o.template, templateWeight: o.templateWeight }
        });
      });
    }
  }

  function startErodePhase(J) {
    J.phase = 'erode';
    const o = J.o;
    const N = o.resolution + 1;
    let raw, maxRaw;
    if (rawCache.key === cacheKey(o)) {
      raw = rawCache.raw; maxRaw = rawCache.maxRaw;
    } else {
      // 组装各分段 → 全局原始场（行连续存放），并写入缓存
      raw = new Float32Array(N * N);
      maxRaw = 1e-6;
      const rows = Math.ceil(N / pool.length);
      J.bands.forEach((b, i) => {
        const j0 = Math.min(i * rows, N);
        raw.set(b.band, j0 * N);
        if (b.maxRaw > maxRaw) maxRaw = b.maxRaw;
      });
      rawCache = { key: cacheKey(o), raw, maxRaw };
    }
    // 克隆发送（保留主线程缓存副本）；侵蚀代价小，单 Worker 执行即可
    pool[0].w.postMessage({ type: 'erode', id: J.id, raw, N, maxRaw, heightScale: o.heightScale, erode: o.erode });
    setLoading(true, 52);
  }

  function startMeshPhase(J) {
    J.phase = 'mesh';
    const o = J.o;
    const env = envFor(o, stridesFor(o.resolution, o.chunks));
    const total = o.chunks * o.chunks;
    const per = Math.ceil(total / pool.length);
    pool.forEach((pw, i) => {
      const cs = Math.min(i * per, total);
      const cc = Math.min(cs + per, total) - cs;
      // 克隆 heights 到各 Worker（并行建网格）
      pw.w.postMessage({ type: 'mesh', id: J.id, w: i, heights: J.heights, env, chunkStart: cs, chunkCount: cc });
    });
  }

  function finishJob(J) {
    const o = J.o;
    const strides = stridesFor(o.resolution, o.chunks);
    const env = envFor(o, strides);
    const total = o.chunks * o.chunks;
    const cpc = env.cellsPerChunk;
    // 按级别拼装各分段（段内块号连续，直接按块偏移拷贝）
    const levels = strides.map((s, li) => {
      const n = cpc / s + 1;
      const vcount = n * n + 4 * n;
      const idxPerChunk = (n - 1) * (n - 1) * 6 + 4 * (n - 1) * 6;
      const pos = new Float32Array(total * vcount * 3);
      const nor = new Float32Array(total * vcount * 3);
      const coar = new Float32Array(total * vcount);
      const idx = new Uint32Array(total * idxPerChunk);
      for (const part of J.parts) {
        const lv = part.levels[li];
        const vo = part.chunkStart * vcount;
        pos.set(lv.pos, vo * 3);
        nor.set(lv.nor, vo * 3);
        coar.set(lv.coar, vo);
        idx.set(lv.idx, part.chunkStart * idxPerChunk);
      }
      const meshes = new Array(total);
      for (let ci = 0; ci < total; ci++) {
        meshes[ci] = { indexOffset: ci * idxPerChunk * 4, indexCount: idxPerChunk };
      }
      return { pos, nor, coar, idx, meshes };
    });
    const buildMs = performance.now() - J.t0;
    activeJob = null;
    try {
      adoptWorld({
        heights: J.heights, minH: J.minH, maxH: J.maxH, N: env.N,
        strides, skirt: env.skirt, levels
      }, buildMs, J.fromCache);
    } catch (err) { fail(err); }
    tryStart();
  }

  function poolFailure(e) {
    // 任一 Worker 失败（file:// 协议 / 脚本错误）：整体放弃 Worker 路径，
    // 回退主线程同步构建。必须立即重建，否则初始地形出不来。
    console.error('terrain worker unavailable, fallback to main thread:', e && e.message);
    pool = null;
    activeJob = null;
    buildWorld();
  }

  function onPoolMessage(m) {
    const J = activeJob;
    if (!J || m.id !== J.id) return;   // 过期结果（已被更新的请求取代）
    if (m.type === 'band') {
      J.bands[m.w] = { band: m.band, maxRaw: m.maxRaw };
      J.bandCount++;
      setLoading(true, Math.round(50 * J.bandCount / pool.length));
      if (J.bandCount === pool.length) startErodePhase(J);
    } else if (m.type === 'eroded') {
      J.heights = m.heights;
      J.minH = m.minH;
      J.maxH = m.maxH;
      startMeshPhase(J);
    } else if (m.type === 'meshPart') {
      J.parts[m.w] = { chunkStart: m.chunkStart, levels: m.levels };
      J.partCount++;
      setLoading(true, 55 + Math.round(45 * J.partCount / pool.length));
      if (J.partCount === pool.length) finishJob(J);
    }
  }

  try {
    const K = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
    pool = [];
    for (let i = 0; i < K; i++) {
      const w = new Worker('src/terrain-worker.js');
      w.onmessage = (e) => onPoolMessage(e.data);
      w.onerror = poolFailure;
      pool.push({ w });
    }
  } catch (e) {
    pool = null;
  }

  // ---------------- 面板交互 ----------------
  // 数值变化统一入口（滑条 input / 数字框输入）：夹取 + 吸附 → 高度缩放联动雪线
  // → 写回控件与数值显示 → 标记「有未应用改动」。不修改 params、不触发重建，
  // 待用户点击「重新生成地形」后由 applyPending() 统一生效。
  function applyValue(key, raw, source) {
    const f = FIELDS[key];
    if (!f) return false;
    const v = snapField(f, raw);
    if (v == null) return false;
    // 高度缩放 → 雪线联动（URL 锁定雪线时保持原逻辑不联动）
    // 只改雪线控件显示；应用时 readPanel 会把它读进 params。
    if (key === 'heightScale' && !snowLocked) {
      const sl = snapField(FIELDS.snowLine, Math.round(v * 0.70));
      if (sl != null) {
        writeField('snowLine', sl);
      }
    }
    writeField(key, v, source === 'num' ? { keepNum: true } : null);
    if (key === 'dayTime') {
      // 手动调整昼夜时间：取消自动循环，避免自动循环在用户调整后继续覆盖显示；
      // 新时间同样在点击「重新生成地形」后生效
      params.autoTime = false;
      const at = $('autoTime');
      if (at) at.checked = false;
      lights.auto = false;
    }
    markPending();
    return true;
  }

  // 滑条拖动：input 事件里立即更新数字框与数值显示（仅暂存，不重建）
  function onRangeInput(key) {
    const f = FIELDS[key];
    const el = f && f.range ? $(f.range) : null;
    if (!el) return;
    const raw = parseFieldValue(el.value);
    if (raw == null) return;
    applyValue(key, raw, 'range');
  }

  // 数字框输入：合法值立即更新显示并暂存；空 / 非法值不改控件状态，
  // 等 blur / change / Enter 恢复；输入过程中不重写数字框原文，避免打断键入
  function onNumInput(key) {
    const f = FIELDS[key];
    const el = f ? $(f.num) : null;
    if (!el) return;
    const raw = parseFieldValue(el.value);
    if (raw == null) { el.classList.add('invalid'); return; }
    el.classList.remove('invalid');
    applyValue(key, raw, 'num');
  }

  // 数字框提交（change / blur / Enter）：合法值夹取后规范化显示；非法 / 空恢复为面板当前值
  function commitNum(key) {
    const f = FIELDS[key];
    const el = f ? $(f.num) : null;
    if (!el) return;
    const raw = parseFieldValue(el.value);
    el.classList.remove('invalid');
    const curEl = $(f.range || f.num);
    const cur = snapField(f, parseFieldValue(curEl ? curEl.value : null));
    const fallback = cur != null ? cur : params[key];
    if (raw == null) { writeField(key, fallback); return; }   // 空 / 非法：恢复当前显示值
    const v = snapField(f, raw);
    if (v == null) { writeField(key, fallback); return; }
    // 与面板当前显示值一致就不重复标记改动；不一致则更新显示并暂存
    if (cur == null || v !== cur) applyValue(key, v, 'num');
    writeField(key, v);
  }

  for (const key of FIELD_KEYS) {
    const f = FIELDS[key];
    const numEl = $(f.num);
    if (numEl) {
      numEl.addEventListener('input', () => onNumInput(key));
      numEl.addEventListener('change', () => commitNum(key));
      numEl.addEventListener('blur', () => commitNum(key));
      numEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commitNum(key); numEl.blur(); }
      });
    }
    if (f.range) {
      const rangeEl = $(f.range);
      if (rangeEl) rangeEl.addEventListener('input', () => onRangeInput(key));
    }
  }
  $('autoTime').addEventListener('change', (e) => {
    lights.auto = e.target.checked;
    params.autoTime = lights.auto;
  });
  $('lodDebug').addEventListener('change', (e) => { params.debugLOD = e.target.checked; });
  // 水面 / 倒影是渲染开关：立即生效，不走「暂存 + 重新生成」
  const waterEl = $('waterOn');
  if (waterEl) waterEl.addEventListener('change', (e) => { params.waterOn = e.target.checked; });
  const reflectEl = $('reflect');
  if (reflectEl) reflectEl.addEventListener('change', (e) => { params.reflect = e.target.checked; });
  $('camMode').addEventListener('change', (e) => camera.setMode(e.target.value, terrain));
  // 「重新生成地形」：应用面板暂存的全部改动 → 重建地形
  $('regen').addEventListener('click', () => { applyPending(); buildWorld(); });
  $('template').addEventListener('change', (e) => {
    // 模板切换只更新显示并暂存，点「重新生成地形」后才生效
    const tplVal = $('templateVal');
    if (tplVal) tplVal.textContent = TEMPLATE_LABELS[e.target.value] || '群岛';
    markPending();
  });

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(2, Math.floor(canvas.clientWidth * dpr));
    canvas.height = Math.max(2, Math.floor(canvas.clientHeight * dpr));
    ensureReflectionTarget(Math.max(2, canvas.width >> 1), Math.max(2, canvas.height >> 1));
  }
  window.addEventListener('resize', resize);

  // ---------------- 绘制辅助 ----------------
  function drawSky(view, proj, camPos) {
    const viewProj = Mat4.mul(proj, view);
    const inv = Mat4.invert(viewProj);
    if (!inv) return;
    const uni = lights.uniforms();
    gl.useProgram(skyProg);
    gl.uniformMatrix4fv(uSky('uInvViewProj'), false, inv);
    gl.uniform3fv(uSky('uCamPos'), camPos);
    gl.uniform3fv(uSky('uSunDir'), uni.sunDir);
    gl.uniform3fv(uSky('uSunColor'), uni.color);
    gl.uniform3fv(uSky('uSkyTop'), uni.skyTop);
    gl.uniform3fv(uSky('uHorizon'), uni.horizon);
    gl.uniform2f(uSky('uResolution'), canvas.width, canvas.height);
    gl.uniform1f(uSky('uSunDisk'), uni.sunDisk);
    // 星空强度随日光系数平滑出现：入夜后渐显，不等硬切
    gl.uniform1f(uSky('uNight'), 1.0 - smoothstep01(0.02, 0.30, uni.dayK));
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
  }

  // 第一视角水下判定：眼睛低于水面（略带容差）
  function underwaterNow() {
    return camera.mode === 'fly' && camera.eye[1] < params.waterLevel + 0.05;
  }

  function drawTerrain(view, proj, camPos, clipWater) {
    const uni = lights.uniforms();
    gl.useProgram(terrainProg);
    gl.uniformMatrix4fv(uTerrain('uView'), false, view);
    gl.uniformMatrix4fv(uTerrain('uProj'), false, proj);
    gl.uniform3fv(uTerrain('uCamPos'), camPos);
    gl.uniform3fv(uTerrain('uLightDir'), uni.dir);
    gl.uniform3fv(uTerrain('uLightColor'), uni.color);
    gl.uniform3fv(uTerrain('uAmbient'), uni.ambient);
    gl.uniform3fv(uTerrain('uHorizon'), uni.horizon);
    // 水下：蓝绿色调 + 浓雾（可见度骤降），出水后恢复正常
    const uw = underwaterNow();
    gl.uniform3fv(uTerrain('uTint'), uw ? [0.45, 0.72, 0.95] : [1, 1, 1]);
    gl.uniform1f(uTerrain('uWaterLevel'), params.waterLevel);
    gl.uniform1f(uTerrain('uSnowLine'), params.snowLine);
    gl.uniform1f(uTerrain('uFogFar'), uw ? Math.min(params.fogFar, 260) : params.fogFar);
    gl.uniform1f(uTerrain('uClipWater'), clipWater ? 1 : 0);
    gl.uniform1f(uTerrain('uDebugLOD'), params.debugLOD ? 1 : 0);
    gl.uniform1f(uTerrain('uTime'), performance.now() / 1000);
    // 高度图（TEXTURE1）：谷地 AO 用；水面 Pass 用的是 TEXTURE0，互不冲突
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, terrain.heightTex);
    gl.uniform1i(uTerrain('uHeightMap'), 1);
    gl.uniform1f(uTerrain('uTerrainSize'), worldSize);
    gl.uniform1f(uTerrain('uHeightTexel'), 1 / terrain.N);
    const planes = params.cull ? Mat4.frustumPlanes(Mat4.mul(proj, view)) : null;
    return terrain.draw({ planes, cameraPos: camPos, debug: params.debugLOD, prog: terrainProg });
  }

  function render() {
    const aspect = canvas.width / canvas.height;
    const proj = camera.projectionMatrix(aspect);
    const view = camera.viewMatrix();
    const eye = camera.eyePosition();
    const uni = lights.uniforms();

    // ---- Pass 1：镜像相机渲染到离屏纹理（平面反射）；水下时镜像失真，直接跳过 ----
    let reflectTris = 0;
    let reflectDraws = 0;
    if (reflection && params.waterOn && params.reflect && !underwaterNow()) {
      const mirror = Mat4.reflectY(params.waterLevel);
      const viewM = Mat4.mul(view, mirror);
      const eyeM = [eye[0], 2 * params.waterLevel - eye[1], eye[2]];
      gl.bindFramebuffer(gl.FRAMEBUFFER, reflection.fbo);
      gl.viewport(0, 0, reflection.w, reflection.h);
      gl.clearColor(uni.horizon[0], uni.horizon[1], uni.horizon[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawSky(viewM, proj, eyeM);
      const st = drawTerrain(viewM, proj, eyeM, true);
      reflectTris = st.triangles;
      reflectDraws = st.drawn + 1;       // 1 次天空全屏三角 + 每个分块 1 次 drawElements
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // ---- Pass 2：主画面 ----
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(uni.horizon[0], uni.horizon[1], uni.horizon[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    drawSky(view, proj, eye);
    const st = drawTerrain(view, proj, eye, false);
    let mainDraws = 1 + st.drawn;

    if (params.waterOn && water) {
      water.draw(waterProg, {
        view, proj, camera, lights, fogFar: params.fogFar,
        terrainSize: worldSize,
        reflectionTex: reflection ? reflection.tex : null,
        heightTex: terrain.heightTex,
        resolution: [canvas.width, canvas.height],
        reflectOn: params.reflect && !!reflection
      });
      mainDraws += 1;
    }

    const waterTris = params.waterOn ? (water.N - 1) * (water.N - 1) * 2 : 0;
    stats.triangles = st.triangles + waterTris;
    stats.reflectionTriangles = reflectTris;
    stats.drawCalls = mainDraws + reflectDraws;
    stats.drawn = st.drawn;
    stats.culled = st.culled;
    stats.levels = st.levels;
  }

  // ---------------- 主循环 / HUD ----------------
  let last = performance.now();
  let fpsEMA = 60;
  let hudTimer = 0;
  let frameCount = 0;

  function hudText() {
    const lv = stats.levels;
    const totalTris = stats.triangles + stats.reflectionTriangles;
    const hour = lights.time * 24;
    const hh = String(Math.floor(hour)).padStart(2, '0');
    const mm = String(Math.floor((hour % 1) * 60)).padStart(2, '0');
    return `${fpsEMA.toFixed(0)} FPS · ${(totalTris / 1000).toFixed(1)}k 三角形`
      + ` · 分块 ${stats.drawn}/${terrain.chunkBounds.length}（剔除 ${stats.culled}）`
      + ` · LOD ${lv[0]}/${lv[1]}/${lv[2]}`
      + ` · ${hh}:${mm}`
      + (params.debugLOD ? ' · LOD 调试' : '');
  }

  function frame(now) {
    // 原始帧时间用于 FPS（低帧率下不被 50ms 截断成 20 FPS 下限）；
    // 截断后的 dt 只用于动画/相机推进，避免切后台回来时瞬移。
    const rawDt = (now - last) / 1000;
    const dt = Math.min(rawDt, 0.05);
    last = now;
    frameCount++;
    if (rawDt > 0 && rawDt < 5) {
      fpsEMA = fpsEMA * 0.92 + (1 / rawDt) * 0.08;
      stats.fps = fpsEMA;
    }

    lights.advance(dt);
    camera.waterLevel = params.waterLevel;   // 供漫游水下减速判定
    camera.update(dt, terrain);
    if (water && !capture) water.update(dt);

    // 水下画面滤镜（CSS 叠层，相机进出水面时淡入淡出）
    document.body.classList.toggle('underwater', underwaterNow());

    // 自动昼夜时同步滑杆、数字框与显示（数字框聚焦输入时不抢写）。
    // 滑杆按 0.005 步长吸附：三者用同一个吸附后的值，避免滑杆显示 0.76 而数字框显示 0.759。
    if (lights.auto && frameCount % 6 === 0) {
      const f = FIELDS.dayTime;
      const t = lights.time;
      const sv = snapField(f, t);
      const shown = sv == null ? t : sv;
      const rangeEl = $('dayTime');
      if (rangeEl) rangeEl.value = fieldText(f, shown);
      const numEl = $('dayTimeNum');
      if (numEl && document.activeElement !== numEl) numEl.value = fieldText(f, shown);
      $('timeVal').textContent = SPAN_FMT.dayTime(shown);
      params.dayTime = t;
    }

    if (terrain) render();     // Worker 生成期间旧场景/空场景跳过绘制

    hudTimer += dt;
    if (hudTimer > 0.25) {
      hudTimer = 0;
      const hud = $('hud');
      if (hud) hud.textContent = terrain ? hudText() : '生成地形中…';
      const info = $('camInfo');
      if (info) info.textContent = params.debugLOD ? 'LOD 分级（绿=近/黄=中/红=远）' : '';
    }

    // 截图 / 基准测试：必须等到地形真正构建完成（Worker 异步）才算就绪
    if (capture && frameCount >= 3 && terrain && !window.__READY__) window.__READY__ = true;

    requestAnimationFrame(frame);
  }

  // ---------------- 截图 / 基准测试接口 ----------------
  APP.frameCount = () => frameCount;
  APP.stats = () => ({
    fps: Math.round(fpsEMA),
    triangles: stats.triangles,
    reflectionTriangles: stats.reflectionTriangles,
    drawCalls: stats.drawCalls,
    drawnChunks: stats.drawn,
    culledChunks: stats.culled,
    levels: stats.levels.slice(),
    time: lights.time,
    mode: camera.mode,
    eye: camera.eye.map((v) => +v.toFixed(2)),
    water: params.waterOn,
    reflect: params.reflect
  });

  APP.regen = (opts = {}) => {
    let heightChanged = false;
    if (opts.template != null && TEMPLATE_LABELS[opts.template]) {
      params.template = opts.template;
      const tplEl = $('template');
      if (tplEl) tplEl.value = opts.template;
      const tplVal = $('templateVal');
      if (tplVal) tplVal.textContent = TEMPLATE_LABELS[opts.template];
    }
    for (const key of FIELD_KEYS) {
      if (opts[key] == null) continue;
      const v = snapField(FIELDS[key], Number(opts[key]));
      if (v == null) continue;
      if (key === 'heightScale') heightChanged = true;
      params[key] = v;
      writeField(key, v);                       // 同步滑条 + 数字框 + 数值显示
      if (key === 'waterLevel' && water) water.setLevel(params.waterLevel);
      if (key === 'dayTime') lights.setTime(params.dayTime);
    }
    // 高度缩放联动雪线（opts 未显式给 snowLine 且 URL 未锁定雪线时）
    if (heightChanged && opts.snowLine == null && !snowLocked) {
      const sl = snapField(FIELDS.snowLine, Math.round(params.heightScale * 0.70));
      if (sl != null) { params.snowLine = sl; writeField('snowLine', sl); }
    }
    clearPending();
    buildWorld();
  };

  APP.setTemplate = (id) => {
    if (!TEMPLATE_LABELS[id]) return false;
    params.template = id;
    const tplEl = $('template');
    if (tplEl) tplEl.value = id;
    const tplVal = $('templateVal');
    if (tplVal) tplVal.textContent = TEMPLATE_LABELS[id];
    // 程序接口立即生效（面板交互仍走暂存 + 按钮应用）
    buildWorld();
    return true;
  };
  APP.setCamera = (pose) => { camera.applyPose(pose); };
  // 测试钩子：暴露相机与定步长推进（自动化验证移动逻辑，不受渲染帧率影响）
  APP.camera = camera;
  APP.getTerrain = () => terrain;
  APP.camStep = (frames, dt) => {
    for (let i = 0; i < frames; i++) camera.update(dt || 1 / 60, terrain);
  };
  // 诊断：当前地形高度统计（探针 / 自动化验证用）
  APP.terrainInfo = () => terrain ? {
    N: terrain.N,
    min: +terrain.minHeight.toFixed(1),
    max: +terrain.maxHeight.toFixed(1)
  } : null;
  // 测试钩子：把当前地形高度场与主线程 computeBuild（单线程参考实现）逐元素对比
  APP.terrainDiff = () => {
    if (!terrain) return null;
    const o = terrainOpts();
    const ref = Terrain.computeBuild({
      size: o.size, resolution: o.resolution, chunks: o.chunks,
      heightScale: o.heightScale, seed: o.seed, octaves: o.octaves,
      frequency: o.frequency, erode: o.erode, template: o.template,
      templateWeight: o.templateWeight
    });
    let maxDiff = 0;
    for (let k = 0; k < ref.heights.length; k++) {
      const d = Math.abs(ref.heights[k] - terrain.heights[k]);
      if (d > maxDiff) maxDiff = d;
    }
    return { maxDiff, n: ref.heights.length };
  };
  APP.setTime = (t) => { lights.auto = false; lights.setTime(t); };
  APP.setDebug = (on) => { params.debugLOD = !!on; };
  // 只切换反射通道：水面（波浪/泡沫/深浅水）始终保留，互不干扰
  APP.setReflection = (on) => {
    params.reflect = !!on;
    const el = $('reflect');
    if (el) el.checked = params.reflect;
    return params.reflect;
  };
  APP.setWater = (on) => {
    params.waterOn = !!on;
    const el = $('waterOn');
    if (el) el.checked = params.waterOn;
    return params.waterOn;
  };
  APP.setCull = (on) => { params.cull = !!on; };
  APP.setLodBias = (b) => { params.lodBias = b; if (terrain) terrain.lodBias = b; };

  // 以 rAF 计时的基准：返回平均帧时间、平均 FPS 与 1% low（最慢 1% 帧的平均）
  APP.bench = (frames = 90) => new Promise((resolve) => {
    const times = [];
    let last = performance.now();
    let n = 0;
    const tick = () => {
      const now = performance.now();
      if (n > 0) times.push(now - last);   // 首帧为预热，不计入统计
      last = now;
      n++;
      if (n >= frames) {
        const sorted = times.slice().sort((a, b) => a - b);
        const sum = times.reduce((a, b) => a + b, 0);
        const avgMs = sum / times.length;
        const worst = sorted.slice(Math.max(0, Math.floor(sorted.length * 0.99)));
        const low1Ms = worst.reduce((a, b) => a + b, 0) / worst.length;
        resolve({
          frames,
          avgMs: +avgMs.toFixed(2),
          fps: +(1000 / avgMs).toFixed(1),
          low1Ms: +low1Ms.toFixed(2),
          low1Fps: +(1000 / low1Ms).toFixed(1),
          stats: APP.stats()
        });
      } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  APP.captureMode = capture;
  if (capture) {
    document.body.classList.add('capture');
    if (Q.get('ui') === '1') document.body.classList.remove('capture');
    if (Q.has('mode')) camera.setMode(Q.get('mode'));
    camera.applyPose({
      az: Q.has('az') ? qf('az') : undefined,
      pol: Q.has('pol') ? qf('pol') : undefined,
      dist: Q.has('dist') ? qf('dist') : undefined,
      target: Q.has('target') ? Q.get('target').split(',').map(Number) : undefined,
      eye: Q.has('eye') ? Q.get('eye').split(',').map(Number) : undefined,
      yaw: Q.has('yaw') ? qf('yaw') : undefined,
      pitch: Q.has('pitch') ? qf('pitch') : undefined
    });
    if (Q.has('preset')) applyPreset(Q.get('preset'));
  }

  // 常用机位预设（图集 / 演示用）
  function applyPreset(name) {
    // 日落机位跟随太阳方位：站在太阳对面，让太阳落在画面里
    if (name === 'sunset') {
      const d = lights.dir;
      const az = (Math.atan2(d[0], d[2]) + Math.PI) / Math.PI;
      camera.applyPose({ mode: 'orbit', az, pol: 0.50, dist: 1550, target: [0, 40, 0] });
      return;
    }
    const P = {
      overview: { mode: 'orbit', az: 0.82, pol: 0.50, dist: 1550, target: [0, 40, 0] },
      alpine: { mode: 'orbit', az: 0.95, pol: 0.58, dist: 800, target: [-175, 85, 50] },
      coast: { mode: 'orbit', az: 0.15, pol: 0.52, dist: 1300, target: [150, 30, -150] },
      shore: { mode: 'orbit', az: 0.55, pol: 0.12, dist: 1200, target: [0, 30, 0] },
      peak: { mode: 'orbit', az: 0.90, pol: 0.30, dist: 750, target: [-175, 75, 50] },
      sunset: { mode: 'orbit', az: 0.08, pol: 0.50, dist: 1550, target: [0, 40, 0] }
    };
    if (P[name]) camera.applyPose(P[name]);
  }
  APP.applyPreset = applyPreset;

  // ---------------- 交互辅助：底部提示折叠 / 移动端触摸控制 ----------------
  function isTouchDevice() {
    return (window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
      || (navigator.maxTouchPoints > 0) || ('ontouchstart' in window);
  }

  function initHintToggle() {
    const bar = $('hintBar');
    const btn = $('hintToggle');
    if (!bar || !btn) return;
    let stored = null;
    try { stored = localStorage.getItem('terrain.hintCollapsed'); } catch (e) { /* ignore */ }
    // 触屏设备默认折叠（把画面留给交互），桌面默认展开；用户选择会被记住
    let collapsed = stored != null ? stored === '1' : isTouchDevice();
    const apply = () => {
      bar.classList.toggle('collapsed', collapsed);
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.textContent = collapsed ? '操作提示 ▸' : '操作提示 ▾';
    };
    apply();
    btn.addEventListener('click', () => {
      collapsed = !collapsed;
      apply();
      try { localStorage.setItem('terrain.hintCollapsed', collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
    });
  }

  function initPanelToggle() {
    const btn = $('panelToggle');
    if (!btn) return;
    const narrow = () => window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    let open = false;
    const apply = () => {
      const show = open && narrow();
      document.body.classList.toggle('panel-open', show);
      btn.setAttribute('aria-expanded', String(show));
      btn.textContent = show ? '收起面板 ▴' : '参数面板 ▾';
    };
    apply();
    btn.addEventListener('click', () => { open = !open; apply(); });
    window.addEventListener('resize', apply);
  }

  function initTouchControls() {
    if (isTouchDevice()) document.body.classList.add('touch');
    // 混合设备 / 桌面模拟器：首次触摸时也补上 touch 类
    window.addEventListener('touchstart', () => document.body.classList.add('touch'), { passive: true });
    const pad = $('touchPad');
    if (!pad) return;
    pad.querySelectorAll('.tbtn').forEach((btn) => {
      const code = btn.dataset.key;
      if (!code) return;
      const down = (e) => {
        e.preventDefault();
        e.stopPropagation();
        camera.keys[code] = true;
        btn.classList.add('down');
        try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      };
      const up = (e) => {
        if (e) e.preventDefault();
        camera.keys[code] = false;
        btn.classList.remove('down');
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    });
  }

  try {
    initHintToggle();
    initPanelToggle();
    initTouchControls();
    resize();
    syncPanel();
    buildWorld();
    // 没有显式机位参数时，默认给一个好看的 3/4 俯瞰开场
    if (!Q.has('mode') && !Q.has('preset')) applyPreset('overview');
    requestAnimationFrame(frame);
  } catch (e) {
    fail(e);
  }
})();
