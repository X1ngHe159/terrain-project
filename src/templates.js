/* src/templates.js —— 真实高程地形模板（运行时接口）
 *
 * 数据来自 src/templates-data.js（Mapzen / AWS Open Data Terrain Tiles，Terrarium 编码，
 * z=6，真实 DEM 重采样；由 tools/fetch-dem.py 生成，可复现）。本文件只做解码与双线性采样，
 * 不依赖 DOM / fetch / WebGL；可在 <script>、Worker importScripts、Node vm 中运行。
 *
 * 加载顺序：先 templates-data.js，后 templates.js（两者谁先谁后都行：数据在首次 get() 时读取）。
 *   <script src="src/templates-data.js"></script>
 *   <script src="src/templates.js"></script>
 *
 * 接口（lead 集成用）：
 *   TerrainTemplates.list : [{ id, name }]，顺序 china, japan, alps, rockies
 *   TerrainTemplates.get(id) -> { id, name, height(u,v), detail(u,v) }；未知 id 返回 null
 *
 * 坐标：u = x/size + 0.5（0 西 → 1 东），v = z/size + 0.5（0 北 → 1 南）。
 *   height(u,v)：世界归一化高度。海洋 -0.30..≈0（浅海贴近 0，深海 -0.30）；陆地 0.01..1.0
 *                （每模板陆地峰值 = 1.0，即真实 DEM 中该区域最高点（网格峰值））。世界边界严格为海
 *                （d = min(u,1-u,v,1-v) <= 0.045 处为 -0.30；0.045..0.11 平滑从真实高程降到 -0.30）。
 *   detail(u,v)：0..1 细节/山脊强度遮罩，由真实坡度与局部起伏派生：山带/高原高、平原/盆底低、
 *                海洋 0。lead 可叠加噪声细节：h = height + detail * 振幅 * 噪声。
 *   两者均为双线性插值、纯函数、确定性；每次调用不分配数组/对象。
 */
(function (global) {
  'use strict';

  var LIST = [
    { id: 'china', name: '中国大陆（东亚大陆）' },
    { id: 'japan', name: '日本列岛' },
    { id: 'alps', name: '阿尔卑斯山区（欧洲）' },
    { id: 'rockies', name: '北美西部（落基山与大平原）' }
  ];

  var H_MIN = -0.30;
  var H_SPAN = 1.30;
  var warned = false;
  var cache = {}; // id -> 模板对象（含解码后的网格与 height/detail 闭包）

  // base64 → 字节（浏览器/Worker 用 atob；无 atob 的 Node 环境回退 Buffer）
  function b64ToBytes(s) {
    var i, n, out;
    if (typeof atob === 'function') {
      var bin = atob(s);
      n = bin.length;
      out = new Uint8Array(n);
      for (i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer !== 'undefined') {
      var buf = Buffer.from(s, 'base64');
      n = buf.length;
      out = new Uint8Array(n);
      for (i = 0; i < n; i++) out[i] = buf[i];
      return out;
    }
    // 纯 JS 回退（既无 atob 也无 Buffer 的沙箱，如裸 vm.createContext）：查表解码
    var TBL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var LUT = new Int16Array(128);
    for (i = 0; i < 128; i++) LUT[i] = -1;
    for (i = 0; i < 64; i++) LUT[TBL.charCodeAt(i)] = i;
    var len = s.length;
    var pad = 0;
    if (len >= 2 && s.charCodeAt(len - 1) === 61) pad++;
    if (len >= 2 && s.charCodeAt(len - 2) === 61) pad++;
    n = ((len * 3) >> 2) - pad;
    out = new Uint8Array(n);
    var o = 0, acc = 0, bits = 0;
    for (i = 0; i < len; i++) {
      var ch = s.charCodeAt(i);
      if (ch === 61) break;
      var v = ch < 128 ? LUT[ch] : -1;
      if (v < 0) continue;
      acc = (acc << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[o++] = (acc >> bits) & 255;
      }
    }
    return out;
  }

  function warnMissing() {
    if (warned) return;
    warned = true;
    if (typeof console !== 'undefined' && console.error) {
      console.error('[TerrainTemplates] 未找到 TerrainTemplatesData：请先加载 src/templates-data.js（templates.js 之前或之后均可）');
    }
  }

  // 解码一个模板的数据网格：height 为 uint16 LE（h = -0.30 + q*1.30/65535），detail 为 uint8（/255）
  function decodeTemplate(id) {
    var root = global.TerrainTemplatesData;
    if (!root || !root.templates) return null;
    var m = root.templates[id];
    if (!m || typeof m.height !== 'string' || typeof m.detail !== 'string') return null;
    var n = m.grid | 0;
    if (n < 2) return null;
    var cnt = n * n;
    var hb = b64ToBytes(m.height);
    var db = b64ToBytes(m.detail);
    if (hb.length !== cnt * 2 || db.length !== cnt) return null;
    var H = new Float32Array(cnt);
    var D = new Float32Array(cnt);
    var sc = H_SPAN / 65535;
    var dsc = 1 / 255;
    for (var i = 0, k = 0; i < cnt; i++, k += 2) {
      H[i] = H_MIN + (hb[k] | (hb[k + 1] << 8)) * sc;
      D[i] = db[i] * dsc;
    }
    return { grid: n, H: H, D: D };
  }

  // 把解码后的网格包成 { height, detail }：双线性插值，闭包内复用状态，每次调用零分配。
  function makeTemplate(id, name, grid, H, D) {
    var last = grid - 1;
    // height 的闭包状态
    var hu = 0, hv = 0, hx = 0, hy = 0, hix = 0, hiy = 0, hfx = 0, hfy = 0, h00 = 0, h10 = 0, h01 = 0, h11 = 0;
    var i00 = 0, i10 = 0, i01 = 0, i11 = 0;
    function height(u, v) {
      hu = u < 0 ? 0 : (u > 1 ? 1 : u);
      hv = v < 0 ? 0 : (v > 1 ? 1 : v);
      hx = hu * last;
      hy = hv * last;
      hix = hx | 0;
      hiy = hy | 0;
      if (hix >= last) hix = last - 1;
      if (hiy >= last) hiy = last - 1;
      hfx = hx - hix;
      hfy = hy - hiy;
      i00 = hiy * grid + hix;
      i10 = i00 + 1;
      i01 = i00 + grid;
      i11 = i01 + 1;
      h00 = H[i00];
      h10 = H[i10];
      h01 = H[i01];
      h11 = H[i11];
      return h00 + (h10 - h00) * hfx + (h01 + (h11 - h01) * hfx - (h00 + (h10 - h00) * hfx)) * hfy;
    }
    // detail 的闭包状态
    var du = 0, dv = 0, dx = 0, dy = 0, dix = 0, diy = 0, dfx = 0, dfy = 0, d00 = 0, d10 = 0, d01 = 0, d11 = 0;
    var j00 = 0, j10 = 0, j01 = 0, j11 = 0;
    function detail(u, v) {
      du = u < 0 ? 0 : (u > 1 ? 1 : u);
      dv = v < 0 ? 0 : (v > 1 ? 1 : v);
      dx = du * last;
      dy = dv * last;
      dix = dx | 0;
      diy = dy | 0;
      if (dix >= last) dix = last - 1;
      if (diy >= last) diy = last - 1;
      dfx = dx - dix;
      dfy = dy - diy;
      j00 = diy * grid + dix;
      j10 = j00 + 1;
      j01 = j00 + grid;
      j11 = j01 + 1;
      d00 = D[j00];
      d10 = D[j10];
      d01 = D[j01];
      d11 = D[j11];
      // 海洋（宏观高度 <= 0）detail 恒为 0：避免深海岸处高地的 detail 经双线性插值渗入海面
      if (height(du, dv) <= 0) return 0;
      return d00 + (d10 - d00) * dfx + (d01 + (d11 - d01) * dfx - (d00 + (d10 - d00) * dfx)) * dfy;
    }
    return { id: id, name: name, height: height, detail: detail };
  }

  function nameOf(id) {
    for (var i = 0; i < LIST.length; i++) if (LIST[i].id === id) return LIST[i].name;
    return null;
  }

  global.TerrainTemplates = {
    list: LIST,
    get: function (id) {
      var name = nameOf(id);
      if (name === null) return null; // 未知 id
      var t = cache[id];
      if (t) return t;
      var data = decodeTemplate(id);
      if (!data) {
        warnMissing();
        return null;
      }
      t = makeTemplate(id, name, data.grid, data.H, data.D);
      cache[id] = t;
      return t;
    }
  };
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis));
