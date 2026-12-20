# 选题 4 · 程序化地形（v1.5.2）

> 计算机图形学应用实践 · 期末项目「选做 4：程序化地形」
> 浏览器 + 原生 WebGL2 手写实现，无 Three.js、无构建步骤。
> 版本：**v1.5.2**（2026-12-17 追加：夜间哈希星空 · 操作提示可折叠 · 移动端触控交互；模板改用真实高程数据 DEM · 面板改动点击「重新生成地形」后生效；完整历史见 `CHANGELOG.md`）

![总览](docs/screenshots/01-overview.png)

---

## 1. 快速开始

```bash
# 方式 A：直接双击 index.html（纯 <script> 标签，file:// 也能跑）
# 方式 B：起一个静态服务器（推荐，避免个别浏览器对 file:// 的限制）
python -m http.server 8000
# 浏览器打开 http://127.0.0.1:8000/
```

要求：支持 WebGL2 的现代浏览器（Chrome / Edge / Firefox 均可）。

### 公网访问（GitHub Pages · v1.5.2 同版）

- 主页（地形漫游）：**https://x1nghe159.github.io/terrain-project/**
- 答辩 deck：**https://x1nghe159.github.io/terrain-project/docs/defense/defense.html**（F 全屏放映，方向键翻页）
- GitHub 仓库：**https://github.com/X1ngHe159/terrain-project**
- 旧部署地址（版本较早，仅作历史参考）：https://37ou2vhliywtp5sizka.traesite.cn

### 操作

| 操作 | 说明 |
| --- | --- |
| 左键拖拽 / 滚轮 | 轨道视角：旋转 / 缩放 |
| 触屏：单指拖拽 / 双指捏合 | 轨道视角：旋转 / 缩放；漫游模式：单指拖动转视线；漫游时右下角显示触摸键盘（前后左右 / 升 / 降 / 疾跑） |
| 面板「相机模式 → 第一人称漫游」 | 自动寻陆出生（面向岛心）；点击画面锁定鼠标。以当前视角建立局部坐标轴：**x = 视线方向（含俯仰）、y = 视角左方、z = 世界上方**；`W`/`S` = x±（沿视线方向前后）、`A`/`D` = y±（左/右平移）、`Space` = z+（上升）、`Ctrl`（或 `C` 别名）= z−（下降）；`Shift` 疾跑（视野拉伸），自由飞行不自动落地，触及地表即停，海拔 600m 封顶，入水减速 + 水下蓝色滤镜浓雾，`ESC` 退出；指针锁定不可用时支持拖拽转视角 |
| 底部操作提示 | 点击「操作提示 ▾ / ▸」折叠 / 展开，状态记在 `localStorage['terrain.hintCollapsed']`；触屏设备默认折叠、桌面默认展开 |
| 参数面板 | 种子、**地形模板下拉**（默认群岛 / 中国大陆 / 日本列岛 / 阿尔卑斯 / 落基山）、**模板权重**（0–100%）、细节层数（原倍频程 octaves）、地貌密度（原基频 frequency）、高度缩放、雪线、水位、雾距、昼夜时间、自动昼夜循环、LOD 分级调试图、重新生成。每个数值参数既有滑条也可**键盘直接输入数字**（回车 / 失焦提交，非法输入标红不生效）；**拖动滑条时数值显示立即刷新**；**改动先暂存**，面板提示「参数已修改」，点击**重新生成地形**（按钮变橙）后才真正重建 / 应用（`APP.regen()` 与 URL 参数仍立即生效） |
| 手机窄屏（≤720px） | 左上「参数面板 ▾ / 收起面板 ▴」开关面板（默认收起，尽量留出画面）；右上 HUD 自动换行；底部提示触屏默认折叠；面板打开时自动隐藏右下触摸键盘 |
| 右上 HUD | FPS / 三角形数 / 分块绘制与剔除数 / LOD 分布 / 时刻 |

---

## 2. 功能对照（选题 4 要求）

### 必做

| 要求 | 实现 |
| --- | --- |
| 高度场 + 噪声生成，种子可换 | `src/noise.js` Simplex 噪声（seed 洗牌置换表）+ `src/terrain.js` 域扭曲 / 岛屿遮罩 / 丘陵 fBm / ridged 山脊 / 细节 / 热力侵蚀 + 平滑 + 山顶低通；面板改种子后点击「重新生成地形」生效，期间按钮变橙并显示待应用提示 |
| 预制地形模板（v1.5.2 改为真实高程） | `src/templates-data.js` + `src/templates.js`：4 个模板来自 **Mapzen / AWS Open Data Terrain Tiles 真实高程**（Terrarium，z=6，320×320 网格，含中国/日本/阿尔卑斯/落基山真实地形）；下拉选择后 `_rawHeight` 按 `macro + detail×噪声微纹理` 融合（无域扭曲、噪声幅度 0.07），100% 权重时地形格局与现实一致；**模板权重 0–100%** 决定模板与纯噪声地形的逐点线性混合（0% 等于默认群岛、100% 完全按模板）；世界边缘盒式 falloff 入海；Worker 与主线程结果逐元素一致 |
| 按高度 / 坡度着色 | `src/shaders.js` `TERRAIN_FS`：沙滩 → 草地 → 岩壁（坡度）→ 雪线（高度），噪声抖动边界 |
| 顶点法线 + 光照 | 高度场中心差分求解析法线（固定步长 6×cell，各 LOD 一致，兼滤高频坡度噪声），Blinn-Phong 漫反射 + 高光 |
| 飞行 / 漫游相机 | `src/camera.js` 轨道 + 第一人称两种模式：六自由度视角局部轴移动（x=视线方向含俯仰、y=视角左方、z=世界上方；W/S=x±、A/D=y±、Space/Ctrl(C)=z±）、指数平滑加减速、鼠标视角平滑、Shift 疾跑 + FOV 拉伸、自由飞行（不自动落地，地形高度场碰撞不穿地、600m 封顶）、水下减速；**触屏**单指拖拽旋转/转视线、双指捏合缩放，漫游模式右下触摸键盘支持前后左右 / 升 / 降 / 疾跑；焦点在面板控件时按键不进相机；指针锁定状态有提示条 |
| 雾 + 天空 | 距离雾（指数平方）取色于天空地平线色，避免地平线断层；天空为全屏射线渐变 + 太阳盘/光晕 + **夜间三层程序化哈希星空**（`hash31` / `starLayer`） |

### 选做

| 要求 | 实现 |
| --- | --- |
| 水面波纹 + 简易反射 | `src/water.js` + `WATER_FS`：三组长涌浪 + 五组短波风浪（自东向西）、向岸涌高、深浅水（读 R16F 高度图）、Fresnel、太阳高光、近岸浪花带 + 破碎波峰 + 远海白浪、水线 alpha 羽化；`src/main.js` 用镜像相机渲染反射 Pass（半分辨率 FBO），水面屏幕空间采样 |
| 昼夜循环 | `src/lights.js`：太阳方位/仰角、太阳色、环境光、天空顶/地平线色随时间插值；自动循环 + 手动拖杆；夜间星空（`uNight = 1 − smoothstep(0.02, 0.30, dayK)` 平滑渐显） |
| LOD / 视锥裁剪 | `src/terrain.js`：16×16 分块、4 级 stride（1/2/4/8）+ 垂直裙边、邻块 LOD 差 ≤1 钳制、AABB 视锥剔除、**geomorphing 顶点形变**；HUD 实时显示分级分布，面板可开「LOD 分级调试图」 |

---

## 3. 目录结构

```
terrain-project-v1.5.2/
├─ index.html              入口（面板 / HUD / 脚本顺序）
├─ css/style.css           面板与 HUD 样式
├─ src/
│  ├─ noise.js             Simplex 噪声 + 分形辅助
│  ├─ terrain.js           高度场、侵蚀、分块网格、LOD、视锥剔除、高度图纹理、geomorphing
│  ├─ templates-data.js    真实高程模板数据（Mapzen Terrain Tiles 离线采样，base64，约 1.6MB）
│  ├─ templates.js         4 个预制地形模板（DEM 双线性采样 + detail 遮罩，Worker 可用）
│  ├─ shaders.js           天空 / 地形 / 水面 GLSL + 程序编译封装
│  ├─ camera.js            轨道与第一人称相机 + Mat4 工具
│  ├─ terrain-worker.js    地形生成 Worker（噪声场 + 侵蚀 + 网格数组，异步不卡 UI）
│  ├─ lights.js            昼夜光照与天空配色
│  ├─ water.js             水面网格与绘制
│  └─ main.js              装配、反射 Pass、主循环、面板、截图/基准 API
├─ tools/
│  ├─ shot.py              Playwright 无头截图（自动起本地服务）
│  ├─ bench.py             软件渲染相对基准（SwiftShader，输出 JSON）
│  ├─ bench-gpu.py         真实 GPU 性能基准（ANGLE D3D11：平均 / 1% low FPS、三角形、draw call）
│  ├─ probe-height.mjs     Node 侧高度场探针（不开浏览器，打印统计/ASCII 图）
│  ├─ fetch-dem.py         下载 Terrarium 瓦片并生成 templates-data.js（可复现）
│  ├─ template-preview.mjs 模板 hillshade 预览 + 统计
│  ├─ probe-hillshade.py   把高度场渲染成山体阴影图，快速看几何
│  ├─ probe-fly.py         漫游回归探针（19 项，定步长确定性模拟）
│  ├─ probe-switches.py    水面 / 反射开关接口回归（状态 + 像素差）
│  ├─ probe-mobile.py      移动端触摸交互 + 操作提示折叠回归（CDP 触摸事件）
│  ├─ test-geomorph.mjs    geomorphing 形变收敛单测（细网格顶点对粗网格实际三角面）
│  ├─ capture-c5.py        手动回归留档截图脚本（输出 review/screenshots/c5-*.png）
│  └─ verify-equivalence.mjs  同步 / Worker 池三路径逐元素等价性校验（Node，无浏览器）
└─ docs/
   ├─ 开题报告.md            开题报告（选题对照、技术路线、章节映射、分工、进度）
   ├─ 组内分工.md            3 人分工说明（姓名/学号/负责模块/工作量/答辩主讲题/共同工作）
   ├─ 引用与许可.md          引用说明、来源链接、许可证与修改声明
   ├─ screenshots/          图集（总览 / 面板 / 倒影 / 日落 / 星空夜色 / LOD 调试 / 手机夜景 / 提示折叠）
   ├─ defense/defense.html  答辩演示文稿（15 页 HTML deck，浏览器全屏放映）
   ├─ demo-script.md        5 分钟现场演示脚本 + 抽问预案
   └─ demo-video-script.md  3 分钟演示视频脚本
```

---

## 4. 技术要点（答辩可讲）

- **世界尺度（v1.3）**：默认世界 2000m × 2000m（v1.0 为 400m：面积 ×25 / 体积 ×125），分辨率 1280²（cell ≈ 1.56m）、256 分块、高度缩放 130m（默认群岛峰顶 ≈ 114m）；陆地约 68 万 m²（17.0%），单一大岛 + 周边群岛；雾距 2610m（滑条步长 20 吸附值，默认即 2610）、远裁剪面 8000m；总览机位（dist 1550、pol 0.50，眼高约 780m）可俯瞰全岛。域扭曲幅值随世界尺寸缩放（`size×0.09`），海床增加细节起伏。
- **云影（v1.3）**：地形与水面共用同一套低频 fbm 漂移云（4 次 vnoise），直射光最多压暗 30%——大场景俯瞰时地面/海面有随风移动的大块明暗层次，跨地形/海面连续。
- **高度场量纲**：水位 = 0，最高峰 ≈ 0.8（归一化），海底 ≈ -0.34；`_generate()` 里按 `heightScale / maxRaw` 缩放后，再做热力侵蚀（talus 阈值 + 物料分摊，防止过冲震荡）与一轮加权平滑。
- **山体形态（v1.5.0 调平）**：`relief = 0.20 + 0.34·hills + 0.55·pow(rid,2.2)·mmask + 0.12·rid·mmask + 0.09·rid2·mmask + 0.035·rid3·mmask + 0.085·detail`，其中 `rid` 为 Musgrave ridged multifractal（**4 层**，v1.5.0 由 5 层降下来，第 5 层 18m 波长在 2000m 视距下欠采样成梳齿）、mmask 为低频山脉分布遮罩；rid2 = pow(1−|fBm 2 层 f0×1.7|, 2.2)、rid3 = pow(1−|fBm 1 层 f0×3.1|, 2.0) 提供次级山脊与宽缓起伏；detail 只保留 3 个倍频（高频颗粒感由着色器微法线负责）。侵蚀 12 轮，talus 2.4m，平滑 2 遍；**侵蚀后对高海拔区做 `smoothPeaks` 低通（阈值 0.38×max、4 遍）** 消掉山脊顶点上的单格尖刺；`buildChunkArrays` 法线窗口放大到 6×cell。
- **海岸**：`land = smoothstep(-0.20,0.45,cont) × 径向衰减`，再 `relief·land − 0.34·(1−land)` 做陆地→海床连续过渡，避免岛边缘出现垂直海崖。
- **LOD**：距离阈值 3.5 / 7 / 14 × chunkSize，分块独立索引区间（一个 VAO 装全部 chunk），裙边高度取 3×cell 以覆盖相邻 LOD 一级差产生的 T 型裂缝；4 轮邻块钳制保证相邻差 ≤1。**Geomorphing**：每顶点附加「粗一级网格**实际三角面**重心插值高度」属性（location 2），块中心距离进入升级阈值最后 25% 区间时顶点向粗一级表面插值（uniform `uMorphK`），到达阈值时两套网格完全重合，切换无跳变。
- **反射**：镜像相机 = 视图矩阵左乘「绕 y=水位 的反射矩阵」，地形在反射 Pass 里用 `uClipWater` 丢弃世界 y < 水位的片元，反射纹理半分辨率；水面用屏幕空间 uv + 法线扰动采样，Fresnel `0.28 + 0.72·pow(1−N·V,2.4)`（美术向调参，保证俯视也看得见倒影）。
- **水面波浪（v1.4.5）**：`WAVE_GLSL` 三组自东向西长涌浪（波长 300/190/120 m，主方向 `-x`，幅值 0.50/0.28/0.16）+ 五组短波风浪（仅影响法线与白沫）；顶点位移与片元解析梯度共用同一套函数。水面网格非均匀（中心 15.6m / 近岸 ~30m / 远海 136m，覆盖 ±8000m），全图起伏。**向岸涌高** `waveShoal = mix(2.60, 0.85, smoothstep(0,42,depth))`（越近岸起伏越大）。
- **近岸浪花（v1.4.5）**：按水平距岸距离 `waveShoreDist = depth/|∇depth|` 取 `shoreBand = 1−smoothstep(0.5,26,fd)`，叠加向岸推进的破碎浪线、浅水波峰破碎与远海白浪；噪声尺度 16m/5m 使中远距离成片可见；地图边界外侧屏蔽，避免方形白边。
- **水线锯齿（v1.4.5）**：水面片元按双线性水深 `edge = smoothstep(0.02, 0.50, depth)` 做 alpha 羽化并开启混合，可见水线为平滑等值线而非地形三角网硬交线；高度图为 `R16F + LINEAR`。
- **地形着色细节（v1.2）**：近距离（< 0.6×雾距）启用两段开销可控的增强——① **谷地 AO**：中心 + 四方向采样高度图（R16F 线性过滤纹理），比四周低则压暗环境光与漫反射，谷底不再均匀亮；② **细节微法线**：高频噪声有限差分扰动法线（雪面减半），近处地表不再「塑料感」。着色层新增岩壁水平层理条纹（±10% 正弦调制）、中海拔缓坡草斑、水线湿沙变暗；三者均用噪声扰动边界。
- **山顶锯齿修复（v1.5.0）**：近景山脊上的 V 形「梳齿」并非高度场锯齿（node 探针确认脊线处高度/顶点坡度平滑），而是雪线与岩壁掩码在陡坡上的窄阈值带被亚像素采样：原 `snowMask = smoothstep(0.64,0.84,alt) × smoothstep(0.60,0.26,slope)` 在 5:1 陡坡上水平带宽只有 3–6m（≈1–2 像素），边界沿脊线两侧的坡向抖动形成齿。修复：雪带加宽至 `smoothstep(0.62,0.86,altB+n1*0.06) × smoothstep(0.90,0.46,slope)`（允许陡坡挂雪、减少沿脊线的空白断裂），岩壁带加宽至 `smoothstep(0.30,0.82,slope+n1*0.05)`，去掉高频 n2 对掩码的扰动；配合高度场降高频与 `smoothPeaks`，雪顶连成平滑雪帽。对比图：`review/screenshots/peak-close-before.png` → `review/screenshots/peak-close-a8.png`、`review/screenshots/a8-ridge-zoom.png`（排查过程见第 7 节）。
- **预制地形模板（v1.5.2 真实高程）**：`templates-data.js` 内嵌 4 个模板的 320×320 高程网格（Mapzen Terrarium z=6 瓦片离线采样；高度 uint16 LE 量化 `h = -0.30 + q·1.30/65535`、detail uint8；海 -0.30..-0.02、陆 0..1 经 gamma 映射、边缘盒式 falloff `edge=(0.045,0.11)` 平滑入海）；`templates.js` 提供 `height(u,v)`、`detail(u,v)`（由坡度/局部起伏导出）双线性采样，不依赖 DOM/网络，浏览器 `<script>`、Worker `importScripts`、Node vm 均可加载。`terrain.js` `_rawHeight` 模板分支**不做域扭曲**，直接取 `macro = height(u,v)`、`det = detail(u,v)·smoothstep(0,0.08,macro)`，再叠加很轻的程序化微纹理 `hTpl = clamp(macro + det·0.07·(reliefT − 0.08), −0.34, 1.0)`；权重 100% 时完全采用 `hTpl`（与真实地形一致），0% 退回纯噪声 `hBase`，中间为逐点线性混合 `h = hBase + (hTpl−hBase)·w`。`cacheKey`、Worker field 消息、`APP.regen`、`?template=`/`?tplw=` 全链路带 `template` / `templateWeight`。数据来源见第 11 节。
- **面板数值输入与延迟应用（v1.5.0 → v1.5.2）**：`FIELDS` 规格表统一声明每个参数的 min/max/step，`snapField` 把输入吸附到滑条步长网格；数字框非法或空串时标红且不写状态，失焦/回车恢复；滑条 `input` 事件同步刷新数字框与数值 span（不等防抖）。**v1.5.2 起面板改动只暂存**：`applyValue` 只更新控件与显示并 `markPending()`（橙色「重新生成地形」按钮 + 提示条），点击按钮才 `applyPending()`（`readPanel` → 水位/灯光即刻应用）后 `buildWorld()`；`APP.regen()`/`APP.setTemplate()` 等程序接口仍立即生效。
- **按距离分级着色**：AO（5 次纹理采样）与微法线（3 次 vnoise）都包在 `dist < 0.6×fogFar` 分支内，远景直接跳过——瓶颈在片元，这一条把增强的代价限制在近景。
- **雾**：`1 − exp(−pow(dist/fogFar·1.15, 2))`，颜色取天空地平线色，地形与水面共用同一公式，地平线不出缝。
- **昼夜**：`dayK = smoothstep(-0.12,0.14,elev)` 驱动太阳色/环境光/天空色；太阳仰角 ×0.70 避免正午顶光过曝；入夜时 `uNight = 1 − smoothstep(0.02, 0.30, dayK)` 平滑渐显三层程序化哈希星点（`hash31` + `starLayer`，不同密度/大小/色温/闪烁，无贴图），星点随 `dir.y` 在贴地平线处淡出。
- **移动端与界面（v1.5.2 追加）**：`camera.js` 新增触摸手势（单指拖拽旋转/转视线、双指捏合缩放，`_touchTime` 抑制合成鼠标事件）；`body.touch` 检测触屏，漫游模式显示右下 `#touchPad` 触摸键盘（W/A/S/D、Space、C、Shift）；`#hintBar` 底部操作提示可折叠并记忆到 localStorage（触屏默认折叠、桌面默认展开）；窄屏 ≤720px 提供左上「参数面板」开关，面板默认收起、HUD 自动换行，打开面板时隐藏触摸键盘；`#glcanvas` 设置 `touch-action:none` 与 `overscroll-behavior:none` 防止页面滚动/双击缩放干扰。

教材章节对应（Angel & Shreiner, 8th ed.；以下为 Assigned Projects 之外的知识点声明，每条均有实现依据）：

- **Ch10 程序化建模方法（首要）**：2D Simplex 噪声、fBm、ridged multifractal、域扭曲（`src/noise.js`、`src/terrain.js`）、热力侵蚀与平滑、DEM 模板融合（`src/templates.js`）。
- **Ch8 帧缓冲与离屏渲染**：镜像相机平面反射 FBO 双 Pass（半分辨率 RGBA8 + 深度）、高度图 R16F 纹理、水线 alpha 羽化混合（`src/main.js`、`src/shaders.js`、`src/water.js`）。
- 其余为课程常规内容（Ch6/Ch7 光照与着色器、Ch4/Ch5 变换与观察、Ch2/Ch3 WebGL 管线），不作为 Assigned Projects 之外的额外知识点声明；LOD 由本项目自写实现，不声称覆盖 Ch12/Ch9。

---

## 5. 调试参数（URL 查询串）

`index.html?...` 可带以下参数（截图/排错用）：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `seed` / `octaves` / `freq` | 1 / 5 / 0.0045 | 高度场参数（面板名：种子 / 细节层数 / 地貌密度；URL 参数名保持不变） |
| `height` / `snow` / `water` / `fog` | 130 / 0.70×height / 0 / 2610 | 高度缩放、雪线、水位、雾距（滑条步长 20，默认 2610） |
| `template` | `none` | 地形模板：`none`（默认群岛）/ `china` / `japan` / `alps` / `rockies` |
| `tplw` | 100 | 模板权重（0–100 百分比）：`0` = 纯噪声地形，`100` = 完全按模板，中间值为两者混合；`template=none` 时无效果 |
| `time` / `auto` | 0.34 / 0 | 昼夜时间（0.25 日出、0.5 正午、0.75 日落）/自动循环 |
| `preset` | — | `overview` `alpine` `coast` `shore` `peak` `sunset` |
| `mode` + `az/pol/dist/target` 或 `eye/yaw/pitch` | — | 自定义机位（az 乘 π，yaw/pitch 为弧度） |
| `size` / `res` / `chunks` | 2000 / 1280 / 16 | 世界尺寸、网格分辨率、分块数 |
| `debugLod=1` / `lodBias` / `cull=0` | — | LOD 着色 / LOD 距离缩放 / 关剔除 |
| `waterOn=0` / `reflect=0` | — | 关水面 / 关反射 Pass |
| `capture=1` / `ui=1` | — | 截图模式（隐藏 UI，3 帧后置 `__READY__`）/ 截图时保留 UI |

浏览器控制台可用 `window.__APP__`：`stats()`、`regen(opts)`、`setTime(t)`、`setCamera(pose)`、`applyPreset(name)`、`setTemplate(id)`、`setDebug(bool)`、`setReflection(bool)`（仅开关反射通道，水面保留）、`setWater(bool)`（仅开关水面）、`setCull(bool)`、`setLodBias(v)`、`camStep(dir, dt)`、`getTerrain()`、`terrainInfo()`、`terrainDiff(other)`、`frameCount()`、`bench(frames)`、`captureMode`。

---

## 6. 性能现状

### 6.1 真实 GPU 实测（v1.5.2，`tools/bench-gpu.py` 可复现，输出 `review/bench-gpu.json`）

测试环境：NVIDIA GeForce RTX 4070 Laptop GPU（ANGLE Direct3D11，Chromium 无头模式启用 GPU：`--use-angle=d3d11 --ignore-gpu-blocklist --enable-gpu`），1600×900，默认质量（`res=1280`、`chunks=16`），每配置 180 帧（首帧预热不计）。

口径：**主画面三角形 = 地形 + 水面**（水面网格 288×288 = 164,738 个三角形）；**反射 Pass 只画地形**（不计水面）；**合计 = 主画面 + 反射 Pass 的二次绘制**；绘制调用 = 主画面 + 反射 Pass 的 draw call 数。60 FPS 为 vsync 帧率封顶（平均帧耗时 16.67 ms）；1% low = 最慢 1% 帧的平均 FPS。

| 配置 | 平均 FPS | 1% low FPS | 主画面三角形（地形+水面） | 反射 Pass 三角形 | 合计（含反射两遍） | 绘制调用 | 构建耗时 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 默认俯瞰（反射 + 水面 + LOD + 剔除） | 60 | 55.1 | 369,858（地形 205,120 + 水面 164,738） | 221,760 | 591,618 | 491 | 917 ms | 基准 |
| 关闭反射 Pass（`setReflection(false)`） | 60 | 54.5 | 369,858 | 0 | 369,858 | 244 | — | 水面保留 |
| 关闭水面（`setWater(false)`） | 60 | 54.9 | 205,120 | 0 | 205,120 | 243 | — | 水面与反射均不画 |
| 近水视角 shore | 60 | 54.1 | 512,058（地形 347,320 + 水面 164,738） | 347,320 | 872,818 | 462 | — | 高片元压力视角 |
| 中国模板 100%（`template=china`） | 60 | 54.8 | 378,258 | 221,080 | 599,338 | 493 | 1017 ms | 场景三角形随地形起伏略变 |

结论：在 RTX 4070 Laptop 上 1600×900 默认配置稳定 60 FPS（vsync 封顶），1% low 54–55 FPS；默认场景约 59 万三角形（含反射 Pass 二次绘制），绘制调用约 491 次。水面 + 反射是主要片元开销（关水面后主画面三角形 369,858 → 205,120），反射 FBO 采用半分辨率、远处波法线趋平、AO/微法线按距离分支；低端机可降 `res`（640/960）、`chunks` 或反射分辨率。

### 6.2 软件渲染相对比较（SwiftShader，旧版数据，仅相对参考）

`tools/bench.py` 用无头 Chromium + SwiftShader（**CPU 软件渲染，容器环境**）测得（旧版 1280×720、旧 LOD 参数）；三角形口径已在 6.1 统一，下表**只保留相对耗时**，不作为真机帧率依据：

| 配置 | 平均帧耗时 | 备注 |
| --- | --- | --- |
| 默认（反射 + 水面 + LOD + 剔除） | ~590 ms | 旧版 1280×720；构建 2.2s（Worker 池并行，不冻结） |
| 关闭反射 Pass | ~504 ms | 反射开销与测量噪声同量级（软渲染下反射 Pass 丢水下片元，FBO 采样省回片段） |
| 关闭水面（含反射） | ~333 ms | **水面 + 反射约占 35%**，是开销大头 |
| 关闭视锥剔除 | ~586 ms | 256 块全画 |
| LOD 全部细则 | ~2235 ms | 极端对比 |
| LOD 全部粗级 | ~861 ms | 极端对比 |
| 近水视角 shore | ~1335 ms | 高片元压力视角 |

**构建性能（v1.4 重构 + v1.4.1 Worker 池并行）**：噪声采样按行分段、网格构建按块分段，分发到 K 个 Worker（核数-1，上限 4）并行执行，主线程只做组装与 GPU 上传——滑条调整**全程不掉帧、不冻结**，旧场景保持可见，顶部指示条显示进度百分比。高度缩放滑条命中原始场缓存（免重算噪声）。软渲染容器实测（渲染争抢 CPU 的最坏情况）：初始构建 5.2s → 2.2s、高度缩放 15.4s → 5.6s、倍频程重建 26.4s → 7.9s；真实 GPU 机器上更快。池化结果与单线程逐元素一致（1,640,961 采样 maxDiff=0）。file:// 直接双击打开自动回退主线程同步构建。

---

## 7. 踩过的坑（精选）

> 答辩/现场演示常被问到两个「看起来像 bug」的现象：山顶锯齿（梳齿）与水线锯齿。下面按「现象 → 排查 → 根因 → 修复 → 教训」记录，完整修复史见 `CHANGELOG.md`。

### 7.1 山顶锯齿（雪线/山脊上的 V 形梳齿）

- **现象**：近景雪线与山脊边缘出现一排细小的 V 形锯齿，像齿轮/梳齿（修复前：`review/screenshots/peak-close-before.png`）。
- **排查过程**：
  1. 先怀疑高度场高频噪声 → 用 `tools/probe-height.mjs` 打印脊线处的高度剖面与顶点坡度，确认**几何高度与坡度都是平滑的**；
  2. 再怀疑法线 → 把法线差分窗口从 3.5×cell 放大到 6×cell 后，齿仍存在；
  3. 把片元着色器临时改成只输出 `snowMask` 灰度（调试图）→ **齿在掩码里就出现了**；
  4. 用 `?snow=220` 关掉雪 → 几何轮廓本身没有齿，确认**不是网格/高度场问题**。
- **根因**：不是几何锯齿，而是**雪线/岩壁掩码的阈值带在陡坡上太窄**。原公式 `snowMask = smoothstep(0.64, 0.84, alt) × smoothstep(0.60, 0.26, slope)`：在 5:1 的陡坡上，沿高度方向的窄带投影到水平面只有 3–6 m（约 1–2 像素）；脊线两侧的坡向/高度在亚像素尺度抖动，采样结果便在脊线上抖成 V 形齿。岩壁掩码同样是一个窄阈值带，只是不如雪线抢眼。
- **修复**：
  - 雪带加宽并允许陡坡挂雪：`snowMask = smoothstep(0.62, 0.86, altB + n1*0.06) × smoothstep(0.90, 0.46, slope)`（`src/shaders.js`）；
  - 岩壁带加宽为 `rockMask = smoothstep(0.30, 0.82, slope + n1*0.05)`，去掉高频 `n2` 对掩码的扰动；
  - 配合高度场降高频（`_ridged` 5→4 层、`rid2`/`rid3` 降层与细化权重）与 `smoothPeaks` 低通、法线窗口 6×cell，雪顶连成平滑雪帽；
  - 结果对照：`review/screenshots/peak-close-before.png` → `review/screenshots/peak-close-a8.png`、`review/screenshots/a8-ridge-zoom.png`。
- **教训**：视觉锯齿未必是几何问题。先把「几何 / 法线 / 着色掩码」分离验证（探针 + 调试着色器），再改参数；窄阈值带在陡坡上等于亚像素锯齿。

### 7.2 水面锯齿（岸线硬交线）

- **现象**：水面与地形交界处呈波浪/阶梯状硬边，岸边线不是平滑等值线，而是沿地形三角面边界走的折线（修复前：`review/screenshots/before-coast-zoom.png`）。
- **排查过程**：
  1. 锯齿沿地形三角面边界走 → 判断是**水面平面（y=0）与高度场三角网硬相交**的交线走样，而不是水面法线/波浪问题；
  2. 高度图纹理早期用 `R32F + NEAREST`，水深/近岸泡沫按 texel 块状采样，放大了锯齿 → 先改为 `R16F + LINEAR`（`src/terrain.js:579-580`），可见水线变平滑，但硬交线仍在；
  3. 直接加密地形网格或对交线做裁剪成本高、且受动态 LOD 影响，不适合本项目；于是改从「可见边界」的判定方式入手。
- **根因**：只要水面不透明，可见水线就由「水面几何面与地形三角网相交」的几何交线决定，交线必然随三角面边缘折线走；高度图的最近邻采样又让水深/浪花边缘呈块状，两者叠加成明显的锯齿。
- **修复**：让水线由**平滑的水深标量场**决定，而不是几何交线：
  - 片元着色器按双线性水深 `depth` 做 alpha 羽化：`edge = smoothstep(0.02, 0.50, depth)`（`src/shaders.js:498`）；
  - 水面绘制开混合：`gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)`（`src/water.js:102-105`），使水线成为平滑等值线；
  - 高度图 `R32F → R16F + LINEAR`（`src/terrain.js:579-580`），让水深采样连续；
  - 近岸浪花带按水平距岸距离 `waveShoreDist = depth/|∇depth|` 分布，白色泡沫进一步盖住交界；地图边界外侧把 `waveShoreDist` 返回大值，避免方形水面边缘出现白边；
  - 结果对照：`review/screenshots/before-coast-zoom.png` → `review/screenshots/w10-coast-zoom.png`、`review/screenshots/w10-shore.png`。
- **教训**：硬交线类锯齿与其在几何上修（加密/裁剪），不如用 alpha 羽化把可见边界交给平滑标量场（水深等值线）；同时注意纹理过滤模式——`R32F` 不能线性过滤，会引入块状锯齿。

---

## 8. 已知问题 / 下一步（v1.4 → v1.5）

1. ~~构建耗时 ~2.5s（页面冻结）~~：v1.4 移入 Web Worker、v1.4.1 升级为 **Worker 池并行**（`src/terrain-worker.js`，噪声按行分段 / 网格按块分段，K=核数-1 上限 4），滑条改为 `input` + 220ms 防抖，忙时只保留最新请求；生成期间旧场景持续渲染、进度条提示，完成后一帧内换装。**高度缩放走缓存快速路径**（seed/倍频程/基频不变时复用噪声原始场）。池化与单线程结果逐元素一致。
2. **岩壁近观仍有低频台阶感**：cell ≈ 1.56m 已较细，但贴脸看岩壁仍有插值棱面；可加法线贴图或按高度图预计算坡向细节。
3. **LOD 分界极端角度下仍有轻微折边**：geomorphing + 裙边已覆盖绝大多数视角；进一步可做基于坡度的分级修正。
4. **白浪为美术化判定**（解析波梯度阈值 + 噪声分片 + 向岸涌高近似），非物理风场/破碎波模型；可引入 Gerstner 波与风场。
5. **侵蚀参数未暴露到面板**（迭代数 / talus / 强度）；可加入高级参数区。
6. ~~图集/README/答辩 PPT/5 分钟演示脚本~~：已完成（图集 + `docs/defense/` 答辩 deck + `docs/demo-script.md`）。
7. ~~公网部署~~：已部署，URL 见「公网访问」。
8. ~~重跑 bench~~：已完成（第 6 节，2026-12-11 容器软渲染环境）。
9. **地形模板为真实 DEM 的简化重采样**：`templates-data.js` 是 z=6 Terrarium 瓦片重采样到 320×320 再量化的结果（高度 uint16、detail uint8），配合 2000m 方形世界与 130m 高度缩放、gamma 映射后，地形格局与现实一致但并非测绘级精度（尖峰被 320 网格平均化：如珠峰 ~0.94、马特洪 ~0.73、大格洛克纳 ~0.66）；bbox 边缘区域（如中国模板的蒙古/西伯利亚/印度方向）以盒式 falloff 平滑降入海，邻国陆地只作背景过渡；湖泊/水库在 DEM 中按陆地低地处理，水面仅海。模板与噪声切换时整场重建约 0.9–1.0 s（RTX 4070 Laptop 实测：默认构建 917 ms、中国模板 1017 ms）。
10. **山顶轮廓极近景仍有轻微折线**：几何为 1280² 高度网格 + 4 级 LOD，贴脸看脊线仍有网格折线；已通过降高频 + `smoothPeaks` + 法线窗口缓解，进一步可做几何细分/位移贴图。

---

## 9. 组内分工（3 人）

完整说明见 `docs/组内分工.md`（姓名、学号、负责文件、工作量占比、答辩主讲题与共同工作）；下表为摘要：

| 成员 | 学号 | 负责模块 | 工作量 | 答辩重点 |
| --- | --- | --- | --- | --- |
| 宗嘉宁 | 2406100334 | **地形生成与 LOD 性能核心**：`noise.js`、`terrain.js`、`terrain-worker.js`、`templates.js`、`templates-data.js` | 约 45% | 噪声叠加公式、ridged 山脊、模板融合与权重、侵蚀与 `smoothPeaks`、LOD 阈值与 geomorphing 三角面插值、三路等价 |
| 杨灿 | 2406100425 | **渲染、着色与水体光照**：`shaders.js`、`water.js`、`lights.js`、`main.js` 中反射 Pass 与渲染主循环 | 约 30% | 着色分层与雪/岩掩码、反射矩阵与 FBO 双 Pass、Fresnel、雾/天空、昼夜插值 |
| 解佳芮 | 2406100310 | **漫游交互、界面与验证交付**：`camera.js`、`main.js` 中面板/HUD/参数编排、`index.html` | 约 25% | 六自由度漫游与碰撞、面板延迟生效取舍、基准方法（平均 FPS 与 1% low）、回归与打包 |

共同：交叉验收（杨灿 / 解佳芮目视验收 LOD 过渡与接缝，宗嘉宁功能走查水面与交互）、答辩抽问按模块轮转、最终提交三人共同确认。

---

## 10. 版本记录

- **提交版文档补充**（2026-12-20）：README 新增第 7 节「踩过的坑（精选）」（山顶锯齿、水面锯齿），原第 7–10 节顺延为第 8–11 节；对比图改用随包 `review/screenshots/` 路径；其余内容与提交 zip 一致。
- **v1.5.2 追加更新**（2026-12-17）：① **夜间星空哈希化**：`src/shaders.js` 新增 `hash31` / `starLayer`，`SKY_FS` 用三层方向哈希生成程序化星点（260 / 260+offset / 460 尺度，不同密度、尺寸、色温、闪烁），`src/main.js` 中 `uNight = 1 − smoothstep(0.02, 0.30, dayK)` 平滑渐显（替换原 `dayK<0.35 ? 1 : 0` 硬切），星点贴地平线 `smoothstep(0,0.010,dir.y)` 淡出；② **操作提示可折叠**：`index.html` 新增 `#hintBar` / `#hintToggle`，`css/style.css` 折叠样式，`main.js` `initHintToggle()` 记忆 `localStorage['terrain.hintCollapsed']`（触屏默认折叠、桌面默认展开），提示文案补充双指缩放与手机操作；③ **移动端触控交互**：`camera.js` 新增 touchstart/move/end/cancel（单指轨道旋转/漫游转视线、双指捏合缩放、`_touchTime` 防合成鼠标事件），`main.js` 新增 `initPanelToggle()` / `initTouchControls()`，`index.html` 新增 `#panelToggle` 与 `#touchPad` 触摸键盘，CSS 窄屏响应式（≤720px 面板收起、HUD 换行、触摸键盘显示/隐藏、`touch-action:none`）；④ **验证**：新增 `tools/probe-mobile.py`（390×844 DPR2、CDP 真实触摸事件）全部通过（提示折叠、单指旋转、双指缩放、漫游触摸键盘 W 移动 + 拖拽转向、面板开关、0 错误）；`node --check src/*.js` 全部通过；更新夜景图集 `docs/screenshots/05-night.png`、`docs/defense/assets/05-night.png` 并新增 `07-mobile-night.png`、`08-hint-collapsed.png`。详见 `CHANGELOG.md`。
- **v1.5.2 提交版**（2026-12-16）：按 `RECTIFICATION.md` 逐项整改——**A1** geomorphing 形变目标改为粗一级网格**实际三角面**重心插值（`coarseMeshHeight` + `test-geomorph.mjs`，最大偏差 1.6e-5 以内、旧直采目标约 11.7 m）；**A2** `APP.setReflection(false)` 只关反射通道、水面保留，新增 `APP.setWater` 与面板「水面 / 水面倒影」复选框；**A3** HUD FPS 改用原始帧时间计算；**C4** 补真 GPU 基准（`tools/bench-gpu.py`，RTX 4070 Laptop，`review/bench-gpu.json`）；**C1/C2/C3** 回归补测（`probe-fly.py` 19 项、`test-geomorph.mjs` 4 组、`probe-switches.py` 开关矩阵）；**C5** 手动回归截图留档（`tools/capture-c5.py` → `review/screenshots/c5-*.png`）；**B1–B8** 文档统一（法线 6×cell、R16F+LINEAR、三角形口径、延迟生效表述、雾距 2610、真实 GPU 数据、章节收紧为 Ch10+Ch8、引用补全）；**D1–D3** 新增 `docs/开题报告.md`、`docs/引用与许可.md` 与干净源码 zip。详见 `CHANGELOG.md`。
- **v1.5.2**（2026-12-16）：模板改用真实高程数据（Mapzen/AWS Terrain Tiles Terrarium z=6，320×320，`src/templates-data.js` + 重写 `src/templates.js` + `tools/fetch-dem.py`）；`terrain.js` 模板分支去掉域扭曲、噪声微纹理幅度 0.26→0.07 并 clamp 到 [−0.34, 1.0]，权重 100% 时地形与现实一致；面板改动改为**延迟生效**（只暂存 + 提示，点击「重新生成地形」后重建/应用，按钮橙色高亮；`APP.regen`/URL 仍立即生效）；Worker / Node 工具加载 `templates-data.js`（`importScripts` 顺序、vm 注入 `atob`/`Buffer`）；文档升级。详见 `CHANGELOG.md`。

- **v1.5.1**（2026-12-16）：参数易读化与模板权重——面板「倍频程 octaves」改名「细节层数」、「基频 frequency」改名「地貌密度」（tooltip 解释含义，内部 id / URL 参数 / APP 键保持不变）；新增「模板权重」0–100% 滑条+数字输入：`h = hBase + (hTpl − hBase)·w`，0% 等同默认群岛纯噪声地形、100% 完全按模板、中间为平滑混合，`?tplw=` URL 参数、Worker 分段与主线程结果一致。详见 `CHANGELOG.md`。
- **v1.5.0**（2026-12-16）：面板交互与地形内容专项——每个数值参数增加键盘数字输入框并与滑条双向同步（夹取/吸附步长/非法标红/回车失焦提交），拖动滑条即时刷新数值显示（不等 220ms 重建）；新增 4 个预制地理模板（中国大陆 / 日本列岛 / 阿尔卑斯 / 落基山）及下拉菜单、模板与噪声融合链路、Worker 同步加载 `templates.js`，`APP.setTemplate`/`?template=` 支持；修复山顶锯齿（雪/岩掩码阈值带加宽允许陡坡挂雪 + 高度场降高频 + `smoothPeaks` 低通 + 法线窗口 6×cell）；新增 `?template=` 与 `tools/template-preview.mjs`。详见 `CHANGELOG.md`。
- **v1.4.5**（2026-12-15）：水面专项——水线 alpha 羽化修复岸线锯齿；三组自东向西长涌浪 + 五组短波风浪，全海面（非均匀网格 ±8000m）起伏；向岸涌高（深水 0.85 → 近岸 2.60）；近岸白色浪花带（距岸距离 + 向岸破碎浪线 + 浅水波峰破碎 + 远海白浪）、噪声尺度放大、地图边界屏蔽；高度图 R16F 线性过滤。详见 `CHANGELOG.md`。
- **v1.4.4**（2026-12-15）：第一人称漫游移动轴向修正——建立视角局部坐标轴（x=当前视线方向含俯仰、y=视角左方、z=世界上方）：`W/S` 沿视线方向前后（俯仰即升降）、`A/D` 改为左右平移（修正原 A/D 反向）、`Space` 上升、`Ctrl`（保留 `C` 别名）下降；改为六自由度自由飞行（不按键不自动落地，地形碰撞不穿地、600m 封顶）；更新提示条、README、CHANGELOG 与 `probe-fly.py` 回归用例。详见 `CHANGELOG.md`。
- **v1.4.3**（2026-12-14）：已知 bug 清零——漫游出生点自动寻陆（不再落在海床）、按钮聚焦时 Space 不再误触发生成、死代码清理；探针脚本收进 `tools/`（`probe-fly.py`、`verify-equivalence.mjs`）。详见 `CHANGELOG.md`。
- **v1.4.2**（2026-12-14）：漫游自测自纠——下降键 Ctrl→C（避免 Ctrl+W 关标签页）、面板控件焦点隔离、海拔 600m 封顶、指针锁定失败回退拖拽、点击锁定加位移阈值、切回轨道清理残留状态、锁定提示条；基础速度 45→20 m/s、升降 16→12 m/s。详见 `CHANGELOG.md`。
- **v1.4.1**（2026-12-12）：构建升级 **Worker 池并行**（噪声按行分段 / 网格按块分段，初始 5.2s→2.2s、高度缩放 15.4s→5.6s、倍频程 26.4s→7.9s，软渲染最坏情况实测）；修复 file:// 打开时 Worker 加载失败导致初始地形永不生成的严重 bug；去掉每样本对象分配的 GC 压力；进度条显示百分比。详见 `CHANGELOG.md`。
- **v1.4**（2026-12-11）：加载性能与漫游体验专项——地形生成全部移入 Web Worker（滑条零冻结、旧场景持续渲染、异步换装），高度缩放走噪声原始场缓存快速路径；漫游重做：指数平滑加减速、鼠标视角平滑、Shift 疾跑 + FOV 拉伸、Space/Ctrl 自由升降（不穿地形）、入水减速 + 水下蓝色滤镜与浓雾（出水淡出）；修复重建世界时的 GPU 资源泄漏（新增 `dispose`）。详见 `CHANGELOG.md`。
- **v1.3**（2026-12-11）：世界再放大 2000m（面积 ×25 / 体积 ×125，陆地约 68 万 m²）、分辨率 1280² / 256 分块、高度缩放 130m；总览机位抬升（眼高 ~780m）俯瞰全岛；新增地形/水面云影系统；修复大世界下坡面「灯芯绒」色带（detail 倍频 / 岩壁阈值 / 法线窗口 / 侵蚀 talus 重调）；色板微调。详见 `CHANGELOG.md`。
- v1.2（2026-12-11）：世界放大 3×3（1200m，面积 ×9 / 体积 ×27）、分辨率 768² / 144 分块；地形着色精修（谷地 AO、细节微法线、岩壁层理、草斑、湿沙）；水面白浪 + 漂移噪声精简；按距离分级着色控制开销；重跑性能基准。详见 `CHANGELOG.md`。
- v1.1（2026-12-10）：山体形态优化（三级山脊 + 岩壁阈值）、水面波纹去条纹、LOD geomorphing；重跑性能基准；公网部署；新增答辩 deck 与 5 分钟演示脚本。详见 `CHANGELOG.md`。
- v1.0（2026-12-05）：重写渲染与地形管线，冻结给组内评审。
- v0.1（AP-TEAM 交接版）：原型，水面仅 alpha 混合、昼夜仅手动滑杆、LOD 只有空骨架。

## 11. 许可 / 引用

本项目为课程作业，除下列引用外，代码与 GLSL 为组内自写（完整来源、链接与修改说明见随包 `docs/引用与许可.md`）：

- **教材**：E. Angel, D. Shreiner, *Interactive Computer Graphics: A Top-Down Approach with WebGL*, 8th ed.，课程参考教材（章节映射见第 4 节）。
- **Simplex 噪声**：算法思路来自 Stefan Gustavson《Simplex noise demystified》(2005) 的公开参考实现（作者于 2011 年 2 月将该实现置于公有领域；<https://www.itn.liu.se/~stegu76/simplexnoise/DSOnoises.html>，论文 <http://www.itn.liu.se/~stegu/simplexnoise/simplexnoise.pdf>）。本项目 `src/noise.js` 为自写 JS 实现，仅沿用算法步骤：置换表用 mulberry32 + Fisher-Yates 按种子重建，渐变表为固定 12 方向；未直接复制原实现代码。
- **矩阵与着色器封装**：`src/camera.js` 的 `Mat4`（透视 / 观察 / 乘法 / 求逆 / 反射 / 视锥平面）与 `src/shaders.js` 的 GLSL 编译封装，由本组课程实验 AP3（`AP3/src/mat.js`、`AP3/src/camera.js`、`AP3/src/shaders.js`）的自写工具演进、精简而来；矩阵沿用 AP3 的列主序 / OpenGL 约定（与教材配套 `MV.js` 一致），未直接引入或调用 `MV.js` 代码；GLSL 全为自写。
- **地形模板数据（DEM）**：来源 Mapzen / Tilezen **Terrain Tiles**（Tilezen/Joerd 管线），托管于 **AWS Open Data**（`s3://elevation-tiles-prod`，`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`），采用 Terrarium 编码 `elevation(m) = R·256 + G + B/256 − 32768`；本项目使用 z=6 瓦片离线采样为 320×320 网格（`tools/fetch-dem.py` 可复现）。Terrain Tiles 采用 CC-BY 4.0 及其数据源条款，数据派生自 **SRTM**（NASA）、**ETOPO1**（NOAA）、**USGS NED/3DEP**、**GMTED2010**、**GEBCO** 等公开高程数据源；署名与许可说明见 `docs/引用与许可.md`，官方署名页 <https://github.com/tilezen/joerd/blob/master/docs/attribution.md>。仅使用高程数值，未使用瓦片影像。
