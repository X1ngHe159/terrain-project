// 地形生成 Worker（池化）：把噪声场采样、侵蚀与分块网格数组构建全部移出主线程，
// 并支持按行 / 按块分段并行（主线程 Worker 池分发）。Simplex 噪声是纯函数，
// 各 Worker 用相同 seed 重建置换表，分段结果与单线程逐元素一致。
// 滑条调整（高度缩放 / 细节层数 / 地貌密度 / 模板权重 / 种子）不再冻结 UI，旧场景持续渲染，完成后换装。
importScripts('noise.js', 'templates-data.js', 'templates.js', 'terrain.js');

self.onmessage = (e) => {
  const m = e.data;
  const t0 = Date.now();

  if (m.type === 'field') {
    // 噪声原始场行分段：rows [j0, j1)
    const r = Terrain.fieldBand(m.opts, m.j0, m.j1);
    self.postMessage({
      type: 'band', id: m.id, w: m.w,
      band: r.band, maxRaw: r.maxRaw, ms: Date.now() - t0
    }, [r.band.buffer]);

  } else if (m.type === 'erode') {
    // 缩放 + 侵蚀 + 平滑 + min/max（单worker执行，代价 ~200ms 可忽略）
    const r = Terrain.scaleErode(m.raw, m.N, m.maxRaw, m.heightScale, m.erode);
    self.postMessage({
      type: 'eroded', id: m.id,
      heights: r.heights, minH: r.minH, maxH: r.maxH, ms: Date.now() - t0
    }, [r.heights.buffer]);

  } else if (m.type === 'mesh') {
    // 分块网格数组按块区间分段：[chunkStart, chunkStart+chunkCount)
    const levels = Terrain.meshBand(m.heights, m.env, m.chunkStart, m.chunkCount);
    const transfer = [];
    for (const lv of levels) transfer.push(lv.pos.buffer, lv.nor.buffer, lv.coar.buffer, lv.idx.buffer);
    self.postMessage({
      type: 'meshPart', id: m.id, w: m.w, chunkStart: m.chunkStart,
      levels, ms: Date.now() - t0
    }, transfer);
  }
};
