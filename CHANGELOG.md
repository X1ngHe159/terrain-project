# CHANGELOG · 程序化地形

## v1.5.2 追加更新 — 2026-12-17（夜间星空 · 提示折叠 · 移动端触控）

保持版本号 v1.5.2 不升级，本次为三项体验追加更新：

### 1. 夜间星空（哈希生成）
- `src/shaders.js`：新增 `hash31()` 与 `starLayer()`，`SKY_FS` 用三层方向哈希（尺度 260 / 260+offset / 460，不同密度、尺寸、色温、闪烁）生成程序化星点，不依赖贴图；星点随 `uNight` 渐显，并在 `dir.y` 贴地平线处淡出。
- `src/main.js`：`drawSky()` 中夜间系数改为 `uNight = 1 - Math.smoothstep(0.02, 0.30, dayK)` 平滑过渡，替代原来 `dayK < 0.35 ? 1 : 0` 的硬切。

### 2. 底部操作提示可折叠
- `index.html`：新增 `#hintBar` / `#hintToggle` 按钮，提示文案补充双指缩放与手机操作。
- `css/style.css`：新增折叠样式与触屏/窄屏适配。
- `src/main.js`：`initHintToggle()` 切换折叠并写入 `localStorage['terrain.hintCollapsed']`；触屏设备默认折叠、桌面默认展开。

### 3. 移动端触控交互
- `src/camera.js`：新增 `touchstart/touchmove/touchend/touchcancel` 手势——单指拖拽旋转/漫游转视线、双指捏合缩放，`_touchTime` 抑制合成鼠标事件，`isTouch` 标记触屏。
- `src/main.js`：新增 `initPanelToggle()` 与 `initTouchControls()`；触屏 `body.touch` 标记；漫游模式显示右下触摸键盘。
- `index.html`：新增 `#panelToggle`（窄屏收起/展开参数面板按钮）与 `#touchPad`（前/后/左/右/升/降/疾跑 按钮）。
- `css/style.css`：窄屏 ≤720px 面板默认收起并可由左上按钮开关，HUD 自动换行，底部提示触屏默认折叠，面板打开时隐藏触摸键盘，`#glcanvas` 设 `touch-action:none`、`overscroll-behavior:none`。
- `tools/probe-mobile.py`：新增回归探针（390×844 DPR2、CDP 真实触摸事件）全部通过，输出 `review/screenshots/mobile-regression.png`。

### 4. 文档与图集同步
- `README.md`：版本行、操作表（触屏/提示折叠/手机窄屏）、必做表、目录结构（新增 `probe-mobile.py`、`demo-video-script.md`、新截图）、LOD geomorphing 表述更正、昼夜与移动端技术要点、版本记录。
- `docs/screenshots/05-night.png` 与 `docs/defense/assets/05-night.png` 更新为 `shots/night-stars-v152.png`；新增 `07-mobile-night.png`、`08-hint-collapsed.png`；`02-overview-ui.png` 重生成显示新提示栏。
- `docs/开题报告.md`、`docs/组内分工.md`、`docs/demo-script.md`、`docs/demo-video-script.md`、`docs/defense/defense.html`、`VERSION.txt` 同步三项改动与验证工具。

### 5. 验证
- `node --check src/*.js` 全部通过。
- `python tools/probe-mobile.py` → **MOBILE REGRESSION ALL OK**（提示折叠、单指旋转、双指缩放、面板开关、漫游触摸键盘移动与转向、0 错误）。
- 既有回归（`verify-equivalence.mjs`、`test-geomorph.mjs`、`probe-fly.py`、`probe-switches.py`）复跑通过。

## v1.5.2 提交版 — 2026-12-16（RECTIFICATION 整改）

按 `RECTIFICATION.md` 完成代码正确性、文档一致性、测试证据与提交材料整改；组内分工真实信息与公网部署按主人要求暂缓、本次未操作。

### 代码正确性
1. **A1 geomorphing 形变目标**（`src/terrain.js`）：新增 `coarseMeshHeight()`，按 XZ 所在粗网格三角形做重心插值，取代「直接调用粗步长 `hAtLevel()` 双线性」；新增 `tools/test-geomorph.mjs` 4 组参数单测，形变系数=1 时最大偏差 ≤7.63e-6 m（旧实现 11.674 m，容差 0.001 m）。
2. **A2 反射开关**（`src/main.js`、`index.html`）：`APP.setReflection(false)` 只切 `params.reflect`（水面保留、倒影消失），新增 `APP.setWater()` 与面板「水面」「倒影」复选框；`syncPanel` 同步；新增 `tools/probe-switches.py` 开关矩阵回归（含像素差校验）。
3. **A3 HUD FPS**（`src/main.js`）：FPS 用原始帧时间 `rawDt` 计算，仅动画/相机步进使用截断后的 `dt = min(rawDt, 0.05)`；`APP.stats` 增 `drawCalls` / `mainDraws` / `reflectDraws`；`APP.bench` 增 1% low。

### 文档一致性
- `docs/demo-script.md`：法线窗口改为 6×cell；geomorphing 改为实际三角面重心插值；性能台词改为真 GPU 实测数字；模板演示注明 DEM 与「点击重新生成生效」。
- `docs/defense/defense.html`：高度图改为 R16F + LINEAR；「贴地飞行」→ 自由飞行；「4 向波」→ 三组长涌浪 + 五组短波；性能表换为 RTX 4070 Laptop 实测；交付物/分工说明更新。
- `README.md`：种子/延迟应用描述、目录树根名 `terrain-project-v1.5.2/`、雾距默认 2610（步长 20 吸附）、高度图 R16F、峰顶/陆地统计（默认群岛 land 17.0%、max 113.9m、maxStep 13.01m/cell）、章节映射收紧为 Ch10（首要）+ Ch8、第 6 节改为真 GPU 实测表 + 旧软渲染仅作相对耗时、重建时间 0.9–1.0s、引用节补全；版本记录新增提交版条目。
- `src/main.js:31`、`index.html` 雾距默认 2600→2610，与界面步长吸附一致。
- 章节映射：Ch10 程序化方法（Simplex / fBm / ridged / 域扭曲 / 热力侵蚀 / DEM 模板）+ Ch8 帧缓冲与离屏渲染（反射 FBO 双 Pass、高度图纹理、alpha 混合）；不再声称 Ch9/Ch12。

### 测试与证据
- C1 `python tools/probe-fly.py`：**FLY REGRESSION ALL OK**（19 项，pageErrors 空）。
- C2 `node tools/test-geomorph.mjs`：**GEOMORPH ALL OK**（4 组参数，最大偏差 ≤1.9e-5 m）。
- C3 `python tools/probe-switches.py`：**SWITCHES REGRESSION ALL OK**。
- C4 `python tools/bench-gpu.py --frames 180`（ANGLE D3D11，NVIDIA GeForce RTX 4070 Laptop GPU，1600×900，真实 GPU）：默认俯瞰 60.0/55.1 FPS，主画面 369,858 三角形 + 反射 221,760 = 591,618，drawCalls 491；shore 60.0/54.1、872,818；中国模板 100% 60.0/54.8、599,338；数据 `review/bench-gpu.json`。
- C5 `python tools/capture-c5.py`：`review/screenshots/c5-*.png` 留档（种子待应用→已应用、水面/倒影、昼夜 3 张、地形碰撞、水下减速、雾效、模板），与 JSON 结论。
- 基线复跑：`node --check src/*.js` 全部通过；`node tools/verify-equivalence.mjs` **ALL OK**（同步 / computeBuild / Worker 池，最大差值 0）。

### 提交材料
- D1 新建 `docs/开题报告.md`（选题、要求对照、Ch10+Ch8 章节映射、技术路线、结构、模块级分工（姓名/学号待填）、进度、风险、验收、交付、暂缓项）。
- D2 提交 zip：`terrain-project-v1.5.2-submit.zip`（源码 + README + CHANGELOG + VERSION + docs 含开题报告/引用与许可/licenses/defense/demo-script/screenshots + tools + 基准数据；剔除 `review/screenshots/` 调试图、`shots/`、`__pycache__` 与内部整改/审核文档）。
- D3 新建 `docs/引用与许可.md` 与 `docs/licenses/CC-BY-4.0.txt`（Simplex 公有领域参考与修改说明、AP3 自写工具来源、Mapzen/Tilezen Terrain Tiles CC-BY 4.0 署名与修改说明）。
- 暂缓项（未操作）：组内分工真实姓名/学号填写、公网部署更新。
- 文档补充（2026-12-20）：`README.md` 新增第 7 节「踩过的坑（精选）」（山顶锯齿、水面锯齿），原第 7–10 节顺延为第 8–11 节；`review/screenshots/` 新增 `before-coast-zoom.png` 作为水线锯齿修复前对照；重新打包 `terrain-project-v1.5.2-submit.zip` 并推送 GitHub Pages。

### 组内分工同步（2026-12-16 补，2026-12-17 补学号）
- 按 `docs/组内分工.md`（3 人）同步 `README.md` 第 9 节、`docs/开题报告.md` 第 6 节与答辩 deck 第 14 页（`docs/defense/defense.html`）：宗嘉宁（2406100334，地形生成与 LOD 核心，约 45%）、杨灿（2406100425，渲染/着色/水体光照，约 30%）、解佳芮（2406100310，漫游交互/界面/验证交付，约 25%）。

### 提交与公网部署（2026-12-17）
- `docs/开题报告.md` 指导教师 → 王晓川、吴晓群。
- 上传 GitHub 仓库：<https://github.com/X1ngHe159/terrain-project>（`main` 分支，项目根目录为仓库根，含 `index.html`、`css/`、`src/`、`docs/`、`tools/`、`review/`、README/CHANGELOG/VERSION）。
- 开启 GitHub Pages（`main` 分支根目录）：主页 <https://x1nghe159.github.io/terrain-project/>，答辩 deck <https://x1nghe159.github.io/terrain-project/docs/defense/defense.html>；README「公网访问」更新为同版地址，旧 traesite 地址保留为历史参考。

## v1.5.2 — 2026-12-16（真实高程模板 + 延迟应用版）

### 新增 / 改进
1. **面板改动延迟生效（点击「重新生成地形」才应用）**：参数面板所有滑条 / 数字输入 / 下拉（种子、地形模板、模板权重、细节层数、地貌密度、高度缩放、雪线、水位、雾距）改动时只**暂存并即时刷新显示**——`applyValue` 只写控件与显示、`markPending()` 让「重新生成地形」按钮变橙并显示「参数已修改，点击『重新生成地形』后生效」提示条；点击按钮才 `applyPending()`（`readPanel` → `water.setLevel` / `lights.setTime` 即时类参数一并应用）并 `buildWorld()` 重建。`APP.regen(opts)` / `APP.setTemplate(id)` / URL 参数等程序接口仍立即生效；`?capture=1` 截图链路不受影响。
2. **地形模板改用真实高程数据（DEM）**：新增 `src/templates-data.js`（约 1.6MB，4 个模板各 320×320 网格、base64 内嵌，含 bbox/gamma/edge/attribution 元数据），重写 `src/templates.js` 为真实高程双线性采样 + detail 遮罩（由坡度/局部起伏导出），接口与模板名称不变；新增 `tools/fetch-dem.py` 从 Mapzen / AWS Open Data Terrain Tiles（Terrarium 编码，z=6）离线下载拼接、重采样、量化生成数据文件（可复现）。区域：`china`（69–139°E, 12–59°N，含台湾/海南/渤海/东北）、`japan`（127–148°E, 29–47°N）、`alps`（3–19°E, 42.5–49.5°N）、`rockies`（−128..−97°E, 29–51°N）；世界边缘盒式 falloff `edge=(0.045,0.11)` 平滑入海。
3. **权重 100% 时与现实地形一致**：`terrain.js` `_rawHeight` 模板分支去掉域扭曲（`uw=x/size+0.5`、`vw=z/size+0.5` 直接采样），噪声细节幅度 0.26→0.07，并 clamp 到 `[−0.34, 1.0]`：`hTpl = clamp(macro + det·0.07·(reliefT−0.08), −0.34, 1.0)`；`w=1` 直接返回 `hTpl`，`w=0` 与 `template=none` 完全一致（验证 maxDiff 0），中间值线性混合 `h = hBase + (hTpl−hBase)·w`。
4. **加载链路**：`index.html` 在 `templates.js` 前加载 `templates-data.js`；`terrain-worker.js` `importScripts('noise.js','templates-data.js','templates.js','terrain.js')`；`tools/probe-height.mjs`、`tools/verify-equivalence.mjs` 加载数据文件并在 Node vm 注入 `atob`/`Buffer`。
5. 文档版本升级：README / VERSION / CHANGELOG / 根 README 更新为 v1.5.2（目录名沿用 `terrain-project-v1.4.3/`）。

### 验证
- `node --check` 全部通过；`node tools/verify-equivalence.mjs` **ALL OK**（模板 / 权重 0.5 / 权重 0 等价场景均 maxDiff 0）；`python tools/probe-fly.py` **FLY REGRESSION ALL OK**（pageerrors 空）。
- 延迟应用 Playwright 用例 PASS（pageErrors 空）：滑条/数字框/模板下拉/dayTime 改动只改显示与暂存状态、地形 `template/tw/maxH/snow/freq` 与 `lastBuildMs` 不变；点击 `#regen` 后全部生效并清除 pending；`APP.regen({template:'alps',templateWeight:100,seed:7})` 立即生效。截图 `shots/v152-staged-ui.png`、`shots/v152-pending-ui.png`。
- DEM 模板统计（probe-height，N=1281）：china land 58.8% max 128.1 maxStep 11.51；alps land 59.4% max 122.6；日本/落基山渲染正常。3D 截图 `shots/dem-china-ov.png`、`dem-china-map2.png`、`dem-japan-ov.png`、`dem-alps-ov.png`、`dem-rockies-ov.png`；模板 hillshade 预览 `shots/tpl-*.png`、`shots/tpl-stats.json`。

## v1.5.1 — 2026-12-16（参数易读化 + 模板权重版）

### 新增 / 改进
1. **参数改名（更易理解）**：面板「倍频程 octaves」→ **细节层数**（噪声叠加层数：越多山体细节越丰富、生成略慢；越少越平滑）；「基频 frequency」→ **地貌密度**（数值越大山峦沟壑越密集细碎，越小越开阔舒缓）；两者都加 `title` 悬停解释。内部 id（`octaves` / `frequency`）、URL 参数（`octaves` / `freq`）、`APP.regen` 键保持不变，兼容旧脚本与链接。
2. **模板权重（0–100%，可自由调节模板影响力）**：面板地形模板下拉之后新增「模板权重」滑条 + 数字输入框（`templateWeight` 0–100 step 1，默认 100，显示 `NN%`，`?tplw=50` URL 参数）；语义：`0%` = 不使用模板（纯噪声群岛地形，结果与 `template=none` 完全一致）、`100%` = 完全按模板宏观格局（原行为不变）、中间值 = 模板地形与纯噪声地形逐点线性混合 `h = hBase + (hTpl − hBase)·w`。`_rawHeight` 重构为共用噪声 + 两套高度（hBase / hTpl）平滑插值；`terrainOpts` / `cacheKey` / Worker 分段 field 消息 / 主线程同步构建 / `APP.terrainDiff` / `APP.regen` 全链路带 `templateWeight`；`tools/probe-height.mjs` 新增 `--tpl-weight=<0..100>`。
3. 文档版本升级：README / VERSION / CHANGELOG 更新为 v1.5.1（目录名沿用 `terrain-project-v1.4.3/`）。

### 验证
- `node --check` 全部通过；`node tools/probe-height.mjs --template=china --tpl-weight={0,50,100}`：0% → land 17.0% / max 113.9 / maxStep 13.01（与 `--template=none` 一致）；50% → land 32.3% / max 126.3 / maxStep 9.82；100% → land 46.4% / max 128.8 / maxStep 12.65。
- `node tools/verify-equivalence.mjs` ALL OK（含 `templateWeight=0.5` 场景 maxDiff 0）；`python tools/probe-fly.py` FLY REGRESSION ALL OK。
- 截图：`shots/v151-overview.png`（默认群岛）、`shots/v151-china-100.png`、`shots/v151-china-50.png`、`shots/v151-ui.png`（面板：细节层数 / 地貌密度 / 模板权重）。

## v1.5.0 — 2026-12-16（数值输入 · 地形模板 · 山顶锯齿修复版）

### 新增 / 改进
1. **每个数值参数可直接键盘输入**：在原有滑条旁为每个数值参数增加数字输入框（`octavesNum` / `frequencyNum` / `heightScaleNum` / `snowLineNum` / `waterLevelNum` / `fogFarNum` / `dayTimeNum`；`seed` 原为数字框），与滑条双向同步。输入值夹取到范围并吸附到滑条步长网格（滑条 / 数字框 / params 三者始终一致；`fogFar` 最大网格值 3990、`dayTime` 步长 0.005）；空串 / 非法值标红、不破坏当前状态，失焦或回车时恢复/规范化；支持 Enter 提交、上下箭头与滚轮；`heightScale` 与 `snowLine` 的 0.70 联动同步到数字框；`APP.regen` / `syncPanel` / URL 覆盖参数同步更新数字框。改动：`index.html`、`css/style.css`、`src/main.js`（统一 `FIELDS` 规格表 + `applyValue` / `onNumInput` / `commitNum`）。面板宽 236→260px。
2. **拖动滑条即时显示数值**：滑条的 `input` 事件里立即更新 params、数字框与数值 span，不再等 220ms 防抖重建后的 `readPanel`；重建类（seed/octaves/frequency/heightScale）仍走 220ms 防抖 + Worker 池异步构建，即时类（snowLine/waterLevel/fogFar/dayTime）立即生效（dayTime 拖拽取消自动循环）；自动昼夜同步时滑条/数字框/span 统一取 0.005 吸附值，避免之前 range 吸附与数字框不一致。
3. **预制地形模板（下拉菜单拟合地理特征）**：新增 `src/templates.js`（纯解析基元、无 DOM、无随机、无分配，可在 Worker 运行），提供 4 个模板：
   - `china` 中国大陆（东亚大陆）：西高东低、青藏高原、塔里木/准噶尔盆地、天山/昆仑/阿尔泰、内蒙古高原、黄土高原、东北/华北/长江中下游平原、四川盆地、云贵高原、东南丘陵、台湾岛、海南岛、东/南海海岸特征；
   - `japan` 日本列岛：东北—西南弧状列岛（北海道/本州/四国/九州）、本州中央山脉、富士山、关东平原、濑户内海；
   - `alps` 阿尔卑斯山区（欧洲）：东西向弧形高山带、主脊多峰、北侧前陆、南侧波河平原、湖泊/谷地、四周为海；
   - `rockies` 北美西部（落基山与大平原）：西海岸、大盆地盆岭、落基山多峰、东部大平原、四周海。
   世界边缘用盒式 falloff 平滑回到海面以下（最外 5% 严格为海）。`terrain.js` `_rawHeight` 新增模板分支：宏观高程 `height(u,v)` + 细节遮罩 `detail(u,v)` × 噪声山脊/丘陵（幅度 0.26，保持宏观格局可辨）；`terrain-worker.js` 加载 `templates.js`；`index.html` 新增 `#template` 下拉（默认群岛 + 4 模板）；`main.js` `params.template` / `terrainOpts` / `cacheKey` / Worker field 消息 / `syncPanel` / `readPanel` / `APP.regen({template})` 全链路支持；URL `?template=china` 可用。模板与噪声分段 Worker 结果与主线程逐元素一致（实测 `maxDiff: 0`）。
4. **山顶锯齿修复**：定位为雪线/岩壁掩码在山脊薄带上的亚像素锯齿（snowMask 调试通道显示白色 V 形梳齿；高度场本身平滑）。修复：`TERRAIN_FS` 雪带加宽并允许陡坡积雪（`smoothstep(0.62,0.86,altB+n1*0.06) × smoothstep(0.90,0.46,slope)`）、岩壁阈值带加宽（`smoothstep(0.30,0.82,slope+n1*0.05)`）、去除 5m 高频 n2 对掩码的扰动；同时降低高度场高频：`_ridged` 5→4 层、`rid2` 3 层 f0×2.2→2 层 f0×1.7、`rid3` 2 层 f0×4.8→1 层 f0×3.1；侵蚀后新增 `smoothPeaks`（高原/山脊低通，阈值 0.38 高度、4 遍）；`buildChunkArrays` 法线窗口 3.5→6×cell。截图中雪顶连成平滑雪帽，梳齿基本消失；验证图 `shots/peak-before.png` / `peak-close-before.png` → `shots/peak-close-a8.png` / `a8-ridge-zoom.png`。
5. **测试/工具**：`tools/probe-height.mjs` 支持 `--template=<id>`（加载 templates.js 并打印模板名）；新增 `tools/template-preview.mjs`（模板 hillshade 预览）。面板输入/即时显示 Playwright 用例 60 项全过；`probe-fly.py` 19 项回归 ALL OK（pageerrors 空）；模板切换重建 + `APP.terrainDiff()` `maxDiff: 0`。
6. 文档版本升级：README / VERSION / CHANGELOG 更新为 v1.5.0（目录名沿用 `terrain-project-v1.4.3/`）。

### 验证
- `node --check` 全部通过；`python tools/shot.py ...` 截图 `ok: true`、`consoleErrors: []`、`pageErrors: []`。
- 关键截图：`shots/ui-inputs.png`（面板数字框 + 滑条）、`shots/ui-template.png`（模板下拉 + 中国模板）、`shots/tpl3d-china.png` / `tpl3d-japan.png` / `tpl3d-alps.png` / `tpl3d-rockies.png`（模板 3D 预览）、`shots/peak-close-a8.png` + `a8-ridge-zoom.png`（山顶修复）。

## v1.4.5 — 2026-12-15（海岸浪花与向岸涌浪版）

### 新增 / 改进
1. **水线锯齿修复**：水面片元按双线性水深 `edge = smoothstep(0.02, 0.50, depth)` 做 alpha 羽化，并开启 `SRC_ALPHA / ONE_MINUS_SRC_ALPHA` 混合——可见水线不再是地形三角网与水面平面的硬交线（阶梯锯齿），而是一条平滑的水深等值线；数值上 `smoothstep` 让水线交界处无硬断点。
2. **全海面海浪（自东向西）**：`WAVE_GLSL` 新增三组长涌浪（`waveSwell`，波长 300/190/120 m，方向主向西 `-x`，偏角 ±0.1~0.26 rad）+ 五组短波风浪（`waveChop`）；顶点位移与片元解析梯度共用同一套函数，几何起伏与光照一致。水面网格改为**非均匀网格**（中心密 15.6m，近岸约 30m，远海 136m，覆盖 ±8000m），故全图直至地平线都有波面起伏。
3. **向岸涌高**：振幅包络 `waveShoal = mix(2.60, 0.85, smoothstep(0, 42, depth))`——水深越浅（距岸越近）涌浪越大，符合近岸浅水变形规律；深水基准 0.85，近岸约 2.6 倍。
4. **近岸白色浪花**：用高度图估算到海岸的水平距离 `waveShoreDist = depth / |∇depth|`（避免陡岸只剩细线），`shoreBand = 1 − smoothstep(0.5, 26, fd)`（`fd` 叠加 10m 噪声扰动）；再叠加向岸推进的破碎浪线 `breaker`（相位 `fd·0.16 + time·1.5`，随时间向岸推移）、浅水波峰破碎 `breakFoam`（`vCrest` 驱动）、远海白浪 `cap`。浪花带在地图边界 `huv∈(0.02,0.98)` 外屏蔽，避免地图边缘出现方形白边。
5. **浪花噪声尺度**：`vnoise(p*0.060)` / `vnoise(p*0.19)`（约 16m / 5m），中远距离仍可见成片破碎纹理；白浪阈值与梯度随距离同步衰减，远处自然变淡。
6. **高度图纹理升级**：地形高度图从 `R32F + NEAREST` 改为 `R16F + LINEAR`（WebGL2 可线性过滤），水深与岸线泡沫的等值线更连续、无块状锯齿。

### 验证
- `shots/w10-shore.png` / `w10-overview.png` / `w10-coast-zoom.png`：近岸出现成片白沫带，岸线平滑，无方形边界；`w6-close.png`/`w8-close.png` 近距检查浪花带连续性；`shot.py` 输出 `ok: true`、`pageErrors: []`。
- `node --check src/shaders.js` 通过。

## v1.4.4 — 2026-12-15（漫游移动轴向修正版）

### 修复
1. **第一人称漫游移动轴与按键语义**（用户实测反馈）：改为以当前视角建立局部坐标轴——**x = 当前视线方向（含俯仰）、y = 视角左方、z = 世界上方**；`W`/`S` = x±（沿视线方向前后，抬头按 W 会上升、低头按 W 会俯冲）、`A`/`D` = y±（左/右平移）、`Space` = z+（上升）、`Ctrl` = z−（下降）。
2. **A/D 方向反向**：原代码的 `right` 向量实际指向屏幕左方（与 `lookAt` 相机 +x 相反），导致 A 向右、D 向左；现 `left = (cos yaw, 0, -sin yaw)` 已在 `yaw=0` 与各朝向下验证与屏幕左右一致。
3. **W/S 原先被压平到水平面**（忽略俯仰）：现 `fwd = (cos p·sin yaw, sin p, cos p·cos yaw)` 与 `viewMatrix` 注视方向一致，实现真正的视角方向移动。
4. **Ctrl 下降**：按用户要求重新绑定 `Ctrl` → z−（此前 v1.4.2 因 Ctrl+W 关标签页改为仅 C）；同时保留 `C` 为同义别名（`Ctrl+W` 属浏览器级快捷键无法被页面拦截，提示与文档已说明）。keydown 中对 `Ctrl+W/A/S/D` 与 Space/Ctrl 做 preventDefault（可拦截的部分）。
5. **跟随式贴地改为自由飞行**：六自由度模式下不按键不再自动落回地面；改为地形高度场**碰撞钳制**（eye.y 低于 地表+eyeHeight 时抬回，不穿地），海拔上限 600m 不变；velocity 改为三维统一指数平滑（`vel = [vx,vy,vz]`，移除 `climbVel/climbSpeed/_climbing`）。俯仰带来的垂直分量与 Space/Ctrl 叠加后归一化，保证斜向不超速。

### 测试
- `tools/probe-fly.py` 同步重写为 19 项：T1 W 前进 / T1b T1c 俯仰联动（斜率≈tan0.5）/ T2 A 左移 / T2b D 右移 / T3 Ctrl 下降 / T3b C 别名 / T3c 疾跑 / T3d Space 上升 / T4 焦点隔离 / T5 600m 封顶 / T5b 悬停不落回 / T5c 触地钳制 / T6 拖拽回退 / T7 指针锁定 / T8 orbit 残留清理（三维 vel）/ T9 水下减速 / T10 出生寻陆。

## v1.4.3 — 2026-12-14（已知 bug 清零版）

### 修复
1. **fly 出生点落在海床**：固定出生在 target+30（默认世界该处是海域），首次切漫游就在水底走路。现在从 target 环形扫描自动寻陆（高度 >3m 的点贴地出生，朝向岛心），找不到才回退默认点。
2. **按钮聚焦时按 Space 仍会触发生成**：上一版 keydown 守卫先于 preventDefault 早退，点击「重新生成」后按 Space 会再次构建。preventDefault 提前——fly 模式下 Space/Ctrl 始终屏蔽默认行为，Enter 触发生成保留（无障碍）。
3. 死代码清理：`SKIRT` 常量、`hAt` 闭包、`TerrainLOD` 导出、`applyPose._locked` 均无引用。

### 测试资产固化
- 探针脚本收进 `tools/`（不再放临时目录）：`probe-fly.py`（16 项漫游回归，定步长确定性模拟）、`verify-equivalence.mjs`（同步 / computeBuild / Worker 池三路径逐元素一致）。本轮全部通过 + `probe-height.mjs` 统计与历史一致 + overview 截图正常。

## v1.4.2 — 2026-12-14（漫游专项自测自纠版）

### 修复的 bug（用户实测反馈 + 自查定位）
1. **按 Ctrl 下降时按 W 会关闭标签页**：浏览器级快捷键（Ctrl+W）无法被页面拦截。下降键改为 `C`，彻底移除 Ctrl 参与；提示文案同步。
2. **面板滑条聚焦时按 WASD 会"滑条乱跳 + 相机乱动"**：keydown 处理现在忽略来自 INPUT/SELECT/BUTTON/TEXTAREA 的按键。
3. **无高度上限**：Space 长按 eye 无限上升（超远裁剪面后天空异常）。海拔 600m 封顶。
4. **指针锁定被拒时无法转视角**（iframe / 浏览器策略）：新增拖拽转视角回退；`requestPointerLock` 加 try/catch + Promise catch，拒绝时静默降级。
5. **拖拽结束后误触发指针锁定**：click 只在位移 <6px 的"真实点击"时才请求锁定。
6. **切回轨道模式残留漫游状态**（速度/疾跑 FOV/升降速度）：setMode('orbit') 统一清理；applyPose 改为走 setMode（原来直接改 mode 字段绕过了清理）。
7. **锁定后面板不可点却无提示**：新增 `body.pointer-locked::after` 提示条「已锁定鼠标 · ESC 退出漫游」。

### 手感调整
- 漫游基础速度 45 → **20 m/s**（原来贴地行走像低空飞行，容易撞山抖动），疾跑 ×2.6 ≈ 52 m/s 不变；升降 16 → 12 m/s；速度响应 k 8 → 10（起步更跟手）。

### 完整测试（17 项全过，定步长确定性模拟 + 真实事件）
新增 `APP.camera / APP.camStep / APP.getTerrain` 测试钩子（移动逻辑不受软渲染帧率影响，可确定性验证）：
W 前进方向 / A 左移 / C 下降 / Ctrl 不参与 / Shift 疾跑加速 / 滑条焦点隔离（按键不进相机、不改值）/ 海拔 600m 封顶 / 高空松手贴地 / 未锁定拖拽转视角 / 点击锁定 / 锁定鼠标转视角 / 退出锁定清键 / 提示条联动 / orbit 残留清理（fov/vel/climbVel）/ 水下减速（实测 52%）/ 漫游视角截图 / 0 pageerror。
测试基建教训：capture=1 模式 CSS 隐藏面板导致 `page.focus` 落空（隐藏元素不可聚焦）；无头浏览器合成 Escape 不触发浏览器层指针锁定退出（用 `document.exitPointerLock()` 走同一 pointerlockchange 链路验证）。

### 回归
- 同步 Terrain / computeBuild / Worker 池三路径逐元素一致（ALL OK，含快速路径）；`probe-height.mjs` 统计与历史一致（min -59.3 / max 117.9 / land 17.1%）。

## v1.4.1 — 2026-12-12（Worker 池并行 + 自测自纠版）

### 加载速度再提速（Worker 池并行）
- **单 Worker → Worker 池**：`navigator.hardwareConcurrency-1`（上限 4）个 Worker 并行构建。噪声采样按**行分段**（各 Worker 用相同 seed 重建置换表，Simplex 噪声是纯函数，分段结果与单线程逐元素一致）、网格构建按**块区间分段**（indexOffset 始终按全局块号，拼装后逐字节一致）。主线程三阶段状态机编排：field（并行）→ erode（单 Worker，代价可忽略）→ mesh（并行），每阶段回报进度百分比到顶部指示条。
- 软渲染容器实测（渲染与构建争抢 CPU 的最坏情况）：初始构建 5.2s → **2.2s**，高度缩放快速路径 15.4s → **5.6s**，倍频程全量重建 26.4s → **7.9s**；真实 GPU 机器上渲染不占 CPU 核，提速幅度更大。
- **等价性校验**：K=4 分段模拟 + 浏览器内 `APP.terrainDiff()`（池化结果 vs 主线程单线程 computeBuild，1,640,961 采样 maxDiff=0，多参数组合）；分段一致性（field 半分/整分、mesh 四级 pos/nor/coar/idx）60 项全部 maxDiff=0。

### 自测自纠修复
- **严重：file:// 双击打开时初始地形永不生成**——`new Worker` 构造成功但脚本加载失败（file 协议禁止），旧代码的 onerror 只置空 Worker 不重发请求，页面永远只有天空。修复：Worker 失败（加载失败 / 运行出错）即整体放弃 Worker 路径并立即回退主线程同步构建；playwright file:// 实测回退正常。
- `Terrain._rawHeight` 每样本分配 `_lastTerms` 对象（百万级采样下纯 GC 压力）→ 改为探针显式开启（`_termsEnabled`）才记录。
- 上一版遗留：Worker 消息字段名 `m.res` 与主线程 `resolution` 不一致导致 Worker 静默按 res=256 构建的 bug 已在本轮重构中从根上消除（两端共用同一份 `terrainOpts()` 序列化）。
- `fromCache` 判定时机修正（phase 在发消息前已变更导致永远 false）。

### 一致性回归保障
- `tools/probe-height.mjs`（同步路径）、`/tmp` 校验脚本（computeBuild / 池化 / 快速路径三套）全部通过；`probe-height` 统计与 v1.3 完全一致（min -59.3 / max 117.9 / land 17.1%）。
- 全机位视觉 QA：overview / alpine / shore / coast / sunset / peak / night / LOD 调试图逐张检查，与 v1.3 视觉一致（本轮不动着色与地形函数）。

## v1.4 — 2026-12-11（异步构建 + 漫游精修版）

### 加载性能（对应滑条调整冻结 UI 的问题）
- **Web Worker 异步生成**（新增 `src/terrain-worker.js`）：高度场噪声采样、热力侵蚀、平滑、4 级分块网格数组构建全部移出主线程；主线程只做 bounds 扫描 + GPU 上传（`Terrain` 构造器接受 `precomputed` 数据，`_buildChunks` 拆分为纯计算 `buildChunkArrays` + GL 上传 `_uploadChunks`）。生成期间旧场景持续渲染，完成后一帧内换装，顶部「生成地形中…」指示条提示。
- **高度缩放快速路径**：Worker 缓存噪声原始场（key = seed/octaves/frequency/size/res），拖动高度缩放只做重缩放 + 重侵蚀 + 重建网格，跳过每顶点 15+ 次噪声采样；倍频程 / 基频 / 种子变更仍全量重算。
- **滑条交互**：seed/octaves/frequency/heightScale 从 `change` 改为 `input` + 220ms 防抖——拖动时数值实时刷新，停顿即开始异步构建；Worker 忙时主线程只保留最新请求（合并排队，不做无谓的中间版本计算）。
- **等价性校验**：Worker 纯计算路径与同步构造路径的高度场 / min/max / 各级 pos/nor/coar/idx 逐元素一致（maxDiff=0，多组参数交叉验证）；无 Worker 环境自动回退主线程同步构建（`Terrain.computeBuild` 同一份代码）。
- **修复显存泄漏**：每次重建世界时旧地形 VAO/VBO/纹理未释放，新增 `Terrain.dispose()`，换装时释放。
- 顺带：水面网格只在首次创建（水位变化走 `setLevel`），不再每次重建。

### 第一视角漫游（`src/camera.js`）
- **平滑加减速**：移动速度指数趋近目标（k≈8/s），按键立即响应、松手自然滑行；不再瞬发瞬停。
- **鼠标视角平滑**：mousemove 写入目标 yaw/pitch，update 里以 k≈22/s 指数逼近——高响应、无抖动。
- **自由升降**：`Space` 上升 / `Ctrl`(或 C) 下降（Shift 同按 ×1.8），脱离地表飞行但永不穿入地形；松开后平滑落回贴地（向下快吸附、向上缓抬升的原有逻辑保留）。
- **疾跑视野拉伸**：Shift 移动时 FOV 60° → 67° 平滑过渡，强化速度感。
- **水下体验**：入水后移速 ×0.55；地形雾距压到 ≤260m + 蓝绿色调（`uTint`/`uFogFar`），CSS 蓝色滤镜叠层淡入淡出（`#uwOverlay`）；水下跳过平面反射 Pass（镜像相机在水下失真）。
- 漫游时 `Space`/`Ctrl` 不再触发页面滚动 / 面板按钮。

### 工具 / 文档
- `probe-height.mjs` 兼容性保持（同步构造路径未变）；截图工具 `__READY__` 门控改为「地形真正构建完成」（适配异步构建）。
- 重跑 bench（数据与 v1.3 持平——渲染路径未动）、探针验证（快速路径命中 / 任务合并 / 升降回落 / 水下滤镜）、重新部署。

### 教训
- Worker 消息字段名与主线程不一致（`m.res` vs `resolution`）导致 Worker 静默回退到默认 res=256，与主线程 1280² 的 bounds/LOD 错位，画面只剩水面——两端共用一个 `terrainOpts()` 序列化函数可从根上避免。
- SwiftShader 软渲染下 `page.screenshot` 会阻塞渲染主线程数秒，自动化探针在截图后立刻读动画状态会拿到旧值，需在截图前采样或等待 rAF。

## v1.3 — 2026-12-11（超大世界 + 云影精修版）

### 世界再放大
- **尺寸 5×5（相对 v1.0）**：1200m → 2000m（面积 ×25、体积 ×125，陆地约 70 万 m²），分辨率 768² → 1280²（cell 保持 ≈1.56m），分块 12×12 → 16×16（256 块），高度缩放 110 → 130（峰顶 ≈117m），雾距 2000 → 2600，远裁剪面 6000 → 8000，滚轮上限 3000 → 4000。
- **视角抬升**：总览/日落机位 dist 900 → 1550、pol 0.50（眼高约 780m），一张画面可俯瞰全岛；默认相机距离同步 1550。

### 建模精修
- **色板微调**：沙更暖、草地分层更自然、岩色提亮（去闷棕）；岩壁层理改为长波长低幅度（±4.5%），只留沉积感。
- **云影系统**：地形与水面共用同一套低频 fbm 漂移云（4 次 vnoise，随时间漂移），直射光最多压暗 30%——大场景俯瞰时地面/海面有移动的大块明暗层次，跨地形/海面连续。
- **「灯芯绒」色带排查与修复**（本次主要教训）：大世界 + 高山体下坡面出现规则色带条纹。逐项排除（AO ✗、微法线 ✗、侵蚀 ✗、rid4 ✗、山体阴影图证明几何平滑 ✗）后定位为：`detail` 最高频倍频的坡度振荡让坡面反复穿越草地/岩壁色阈值。修复：detail 减到 3 个倍频、岩壁阈值 0.38/0.70 → 0.45/0.75、顶点法线采样窗口 2.5 → 3.5×cell；曾试加的四级山脊 rid4 也会产生均匀锯齿褶皱，最终移除。
- **侵蚀重调**：talus 1.0 → 2.4（陡坡才滑移，消除低阈值在 130m 山体上铺出的回息坡台阶），12 轮 + 平滑 2 遍。

## v1.2 — 2026-12-11（大世界 + 精细着色版）

### 世界放大
- **尺寸 3×3**：默认世界 400m → 1200m（面积 ×9，体积 ×27），分辨率 256² → 768²（cell 保持 ≈1.56m），分块 8×8 → 12×12（144 块，cellsPerChunk=64，stride 1/2/4/8 兼容），高度缩放 55 → 110，雾距 850 → 2000，远裁剪面 1600 → 6000，滚轮上限 1200 → 3000，漫游速度 30 → 45。
- **地形函数随尺度适配**：域扭曲幅值/频率从硬编码 (46, 0.0041) 改为 `size×0.09 / 0.0033`，随世界缩放；海床增加 `0.06×detail` 细节起伏（大场景下海底不再平板）；热力侵蚀 10 → 12 轮。

### 地形着色精修（`TERRAIN_FS`，新增 uniforms：`uHeightMap`/`uTerrainSize`/`uHeightTexel`）
- **谷地 AO**：中心 + 四方向采样高度图，比四周低则压暗（`clamp(1−(avg−h)×0.08, 0.55, 1)`），乘入环境光与漫反射 —— 谷底不再均匀亮。
- **细节微法线**：高频噪声有限差分扰动法线（雪面减半），近处地表脱离「塑料感」。
- **岩壁水平层理**：`0.5+0.5·sin(h×1.6+n1×4.0)` 正弦调制岩色 ±10%，沉积岩条纹感。
- **草斑 / 湿沙**：低频噪声控制的中海拔缓坡草斑（打破大面积单色草地）；水线附近沙滩变暗 ×0.6（浸湿感）。
- **按距离分级**：AO（5 次纹理采样）与微法线包在 `dist < 0.6×fogFar` 分支内，远景跳过省算力。

### 水面（`WATER_FS`）
- **白浪**：解析波梯度模长 > 0.13–0.17 判定波峰翻卷，低频噪声分片调制让白浪成片出现；漂移噪声不计入判定（其幅值 ~0.5 远超解析波上限 ~0.19，计入导致全海面泛白——实测教训）；白浪随距离衰减同步变淡。
- **性能**：漂移扰动从 2 次 fbm2（8 次 vnoise）改为两层倍频混合（4 次 vnoise）。
- **修复**：漂移噪声梯度强度回调（0.67 → 0.38），消除过强法线引起的孤立镜面高光白点。

### 机位 / 文档
- 6 套机位预设按世界尺度重调（overview dist 330→900、target 抬升等）；`probe-height.mjs` 默认参数同步为 1200/768/110/0.0045。
- 重跑 bench、重截图集（README/deck 同步覆盖）、重新部署。

## v1.1 — 2026-12-10（答辩候选版）

### 优化（对应 v1.0 已知问题）
- **山体形态**：`terrain.js` 新增三级山脊 `rid3`（f0×4.8，权重 0.06），破碎山脊 `rid2` 权重 0.07→0.10 —— 远景轮廓不再圆包；`shaders.js` 岩壁坡度阈值 0.46/0.82 → 0.38/0.70（更多坡面露岩），雪线过渡带 0.60–0.86 → 0.64–0.84。
- **水面波纹**：`WATER_FS` 波频率改非整数倍（0.171/0.313/0.527/0.941）并各带相位偏移，再叠加低频 fbm 漂移扰动梯度 —— 消除俯视斜向条纹。
- **LOD geomorphing**：`terrain.js` 每顶点新增 location 2 属性「粗一级网格面的双线性插值高度」，`draw()` 按块中心距离计算 `uMorphK`（升级阈值最后 25% 区间 0→1）；`TERRAIN_VS` 据此插值 Y —— LOD 切换不再跳变。

### 工具 / 文档
- `tools/shot.py` 截图超时放宽至 120s（SwiftShader 软渲染下页面合成慢）。
- 重跑 `tools/bench.py`（容器软渲染环境），数据与结论更新至 README 第 6 节。
- 新增 `docs/defense/`（15 页答辩 deck，HTML）与 `docs/demo-script.md`（5 分钟演示脚本 + 抽问预案）。

### 修复 / 教训
- Windows zip 用反斜杠路径分隔符，`unzip` 解包失败；改用 Python zipfile 归一化路径。
- 软渲染环境下 Playwright `page.screenshot` 默认 30s 超时不够 —— 与页面 FPS 无关，是合成管线慢，放宽 timeout 即可。

## v1.0 — 2026-12-05（组内分享冻结版）

从 AP-TEAM 交接的 v0.1 原型重写而来。核心变化：

### 重写
- **渲染管线**：`shaders.js` 全量重写。天空改为全屏射线渐变 + 太阳盘/光晕 + 夜间星空；地形按高度/坡度分 6 层（沙滩/草地/岩/雪）并加噪声抖动；水面 4 向波法线 + 深浅水 + Fresnel + 屏幕空间反射 + 泡沫；地形与水面共用同一指数平方雾公式。
- **高度场**：`terrain.js` 改为「域扭曲 → 岛屿遮罩 → 丘陵 fBm → Musgrave ridged 山脊 → 次级山脊 → 细节」，再做热力侵蚀（talus + 四邻居分摊，防止过冲）与加权平滑；量纲统一为水位 0 / 峰 ≈0.8 / 海底 -0.34，按 `heightScale/maxRaw` 归一化。
- **分块 LOD**：8×8 分块、4 级 stride（1/2/4/8）、一个 VAO/级、垂直裙边（3×cell）、4 轮邻块 LOD 钳制（相邻差 ≤1）、AABB 视锥剔除；HUD 显示分级分布。
- **水面反射**：新增镜像相机 Pass（半分辨率 FBO + 深度），地形在反射 Pass 中 discard 水下片元；Fresnel 改为美术向 `0.28 + 0.72·(1−N·V)^2.4`，俯视也能看到倒影。
- **昼夜**：`lights.js` 全量重写，太阳方位/仰角、太阳色、环境光、天空色随时间插值；自动循环；夜间星空。
- **相机**：轨道 + 第一人称两种模式，fly 模式贴地平滑、边界限制；`Mat4` 增加 invert/reflectY/frustumPlanes/aabbVisible。
- **入口**：URL 参数（seed/time/preset/capture/…）、6 套机位预设、HUD、`window.__APP__` 调试 API、截图就绪信号 `__READY__`。

### 新增工具
- `tools/shot.py`：Playwright 无头截图（自动起本地 HTTP 服务、SwiftShader 参数、收集 console/page error）。
- `tools/bench.py`：多配置性能基准，输出 JSON。
- `tools/probe-height.mjs`：Node 侧加载 `noise.js`/`terrain.js`（用 vm + 假 gl）打印高度统计、ASCII 高度图、坡度统计、最大坡度处邻域。
- `tools/probe-hillshade.py`：把高度场渲染成山体阴影图，用 np.interp 做高度色带。

### 修复 / 教训
- PowerShell `Get-Content | Set-Content` 往返改文件会破坏 UTF-8（中文变乱码、插入字面量反引号），导致脚本不执行 —— 之后所有文本改动改用编辑工具。
- 侵蚀最初把过量物料全给最低邻居且强度 0.6，迭代越多地形越陡（过冲震荡）；改为四邻居各分摊高差的 1/4 后稳定。
- 顶点法线原先随 LOD 用不同差分步长，分级接缝处法线跳变；改为固定 2.5×cell。
- LOD 裙边曾设为 0.85×高度（约 76m），在分界处露出巨大垂直墙面；回退为 3×cell 并配合邻块钳制。

### 已知问题（v1.1 目标）
山体远景偏圆包、水面波纹偏规则、LOD 分界偶有折边、README/图集/PPT/部署未完成。详见 `README-v1.0.md` 第 7 节。
