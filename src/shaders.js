// WebGL2 (GLSL ES 3.00) 着色器源码与编译封装。
// 三套程序：天空（全屏三角形 + 逆视投影求射线）、地形（高度/坡度着色 + 指数雾 + 水面裁剪）、
// 水面（多方向波法线 + Fresnel + 平面反射采样 + 深浅水渐变 + 太阳高光）。
// 来源：GLSL 与编译封装为组内自写，编译封装风格沿用本组课程实验 AP3 的 src/shaders.js / gl-utils.js，
// 未复制第三方着色器模板代码。
(function (global) {
  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      console.error('Shader compile error:', log, src.split('\n').slice(0, 6).join('\n'));
      throw new Error('shader compile failed: ' + log);
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      console.error('Program link error:', log);
      throw new Error('program link failed: ' + log);
    }
    return prog;
  }

  // ---------------------------------------------------------------- 公共函数
  const GLSL_COMMON = `
    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    // 三维整点哈希：用于方向空间星点格（3D 方向格点在球面上分布均匀，无极点拉伸）
    float hash31(vec3 p) {
      p = fract(p * 0.1031);
      p += dot(p, p.yzx + 33.33);
      return fract((p.x + p.y) * p.z);
    }
    // 方向空间单层星点：3D 格点内随机位置 + 随机微闪，返回 [0,1] 星点亮暗
    float starLayer(vec3 dir, float scale, float edge, float radius) {
      vec3 p = dir * scale;
      vec3 c = floor(p);
      vec3 f = fract(p);
      float h = hash31(c);
      if (h < edge) return 0.0;
      vec3 sp = 0.22 + 0.56 * vec3(hash31(c + 11.7), hash31(c + 23.1), hash31(c + 37.9));
      float d = length(f - sp);
      float on = 1.0 - smoothstep(0.0, radius, d);
      float tw = 0.72 + 0.28 * sin(h * 91.0);
      return on * tw;
    }
    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }
    float fbm2(vec2 p) {
      float s = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) {
        s += a * vnoise(p);
        p *= 2.03;
        a *= 0.5;
      }
      return s;
    }
  `;

  // ---------------------------------------------------------------- 海浪模型
  // 顶点位移与片元法线共用同一套函数，保证几何起伏与光照一致。
  // 波浪自东（+x）向西（-x）传播：波矢 k 的 x 分量为负 → 等相位面向西移动。
  // 振幅包络 = 深水基准 × 向岸涌高系数（水深越浅/距岸越近越大）；近岸另加白沫。
  const WAVE_GLSL = `
    #define WAVE_G 9.8

    // 水深：地形高度图（R16F 线性过滤）；地图范围外按深海处理。
    float waveBedDepth(vec2 p, float level) {
      vec2 huv = p / uTerrainSize + 0.5;
      if (huv.x < 0.0 || huv.x > 1.0 || huv.y < 0.0 || huv.y > 1.0) return 80.0;
      return max(level - texture(uHeightMap, huv).r, 0.0);
    }

    // 距海岸的水平距离（米）≈ 水深 / |∇水深|（地形高度梯度）。
    // 陡岸与缓岸都能得到一致的「浪花带宽」，避免按水深取带时陡岸只剩一条细线。
    float waveShoreDist(vec2 p, float level) {
      vec2 huv = p / uTerrainSize + 0.5;
      // 地形范围外（或贴近边界）不做环岸浪花：避免地图边缘出现方形白边
      if (huv.x < 0.02 || huv.x > 0.98 || huv.y < 0.02 || huv.y > 0.98) return 5000.0;
      float d = waveBedDepth(p, level);
      if (d <= 0.001) return 0.0;
      float e = 8.0;
      float dx = waveBedDepth(p + vec2(e, 0.0), level) - waveBedDepth(p - vec2(e, 0.0), level);
      float dz = waveBedDepth(p + vec2(0.0, e), level) - waveBedDepth(p - vec2(0.0, e), level);
      float grad = length(vec2(dx, dz)) / (2.0 * e);
      return d / max(grad, 0.02);
    }

    // 向岸涌高：深水 0.85 → 近岸约 2.60（水深 0..42m 渐变，越近岸起伏越大）
    float waveShoal(float depth) {
      return mix(2.60, 0.85, smoothstep(0.0, 42.0, depth));
    }

    // 三组自东向西的长涌浪（同时用于顶点位移与法线）。
    // 返回 vec4(高度, dH/dx, dH/dz, 该点最大包络振幅)。
    vec4 waveSwell(vec2 p, float t, float depth) {
      float shoal = waveShoal(depth);
      // 幅值沿 z 缓慢变化 + 相位扰动：波峰线弯曲，避免整齐平行条纹
      float var = 0.80 + 0.40 * vnoise(p * 0.0038 + vec2(t * 0.010, 2.7));
      float amp = shoal * var;
      // 方向：主体向西（-x），偏角 ±0.1~0.26 rad
      vec2 d0 = vec2(-0.995, -0.100);
      vec2 d1 = vec2(-0.987,  0.160);
      vec2 d2 = vec2(-0.966, -0.258);
      float k0 = 0.02094, k1 = 0.03307, k2 = 0.05236;    // 波长 300 / 190 / 120 m
      float w0 = sqrt(WAVE_G * k0), w1 = sqrt(WAVE_G * k1), w2 = sqrt(WAVE_G * k2);
      float bend = 1.5 * vnoise(p * 0.0026 + vec2(t * 0.006, 5.3));
      float p0 = k0 * dot(d0, p) - w0 * t + bend * 0.55 + 0.3;
      float p1 = k1 * dot(d1, p) - w1 * t + bend * 0.80 + 1.9;
      float p2 = k2 * dot(d2, p) - w2 * t + bend * 1.10 + 4.1;
      float a0 = 0.50, a1 = 0.28, a2 = 0.16;
      float h = amp * (a0 * (sin(p0) + 0.16 * sin(2.0 * p0 + 0.6))
                     + a1 * sin(p1) + a2 * sin(p2));
      vec2 g = amp * (a0 * k0 * d0 * (cos(p0) + 0.32 * cos(2.0 * p0 + 0.6))
                    + a1 * k1 * d1 * cos(p1)
                    + a2 * k2 * d2 * cos(p2));
      return vec4(h, g, amp * (a0 + a1 + a2));
    }

    // 风浪细节（只影响法线与白沫，不参与几何位移）：
    // 五组自东向西的短波 + 低频漂移噪声，保证方向性同时不显机械。
    vec2 waveChop(vec2 p, float t, float depth) {
      float shoal = mix(1.90, 0.95, smoothstep(0.0, 42.0, depth));
      vec2 d[5] = vec2[5](
        vec2(-0.990, -0.140), vec2(-0.985, 0.170), vec2(-0.975, -0.220),
        vec2(-0.992, 0.120), vec2(-0.970, -0.243)
      );
      float k[5] = float[5](0.165, 0.262, 0.419, 0.698, 1.047);
      float a[5] = float[5](0.22, 0.13, 0.075, 0.038, 0.022);
      float ph[5] = float[5](0.0, 1.3, 2.7, 4.1, 5.2);
      vec2 g = vec2(0.0);
      for (int i = 0; i < 5; i++) {
        float w = sqrt(WAVE_G * k[i]);
        float ang = k[i] * dot(d[i], p) - w * t + ph[i];
        g += d[i] * (a[i] * k[i]) * cos(ang);
      }
      vec2 q = p * 0.030 + vec2(t * 0.011, -t * 0.009);
      vec2 w1 = vec2(vnoise(q) - 0.5, vnoise(q + vec2(3.7, 9.1)) - 0.5);
      vec2 q2 = q * 2.03 + 17.0;
      vec2 w2 = vec2(vnoise(q2) - 0.5, vnoise(q2 + vec2(3.7, 9.1)) - 0.5);
      g += (w1 + w2 * 0.5) * 0.16;
      // ×2.2：短波梯度放大，让整片海面都有可见的起伏与镜面闪烁
      return g * shoal * 2.2;
    }
  `;

  // ---------------------------------------------------------------- 天空
  // 全屏三角形：不需要顶点缓冲，用 gl_VertexID 生成 (0,0) (2,0) (0,2)
  const SKY_VS = `#version 300 es
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
    }
  `;

  // 逐像素反投影出视线方向 → 天顶/地平线渐变 + 太阳圆面与光晕 + 夜间星空
  const SKY_FS = `#version 300 es
    precision highp float;
    uniform mat4 uInvViewProj;
    uniform vec3 uCamPos;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uSkyTop;
    uniform vec3 uHorizon;
    uniform vec2 uResolution;
    uniform float uSunDisk;
    uniform float uNight;
    out vec4 fragColor;

    ${GLSL_COMMON}

    void main() {
      vec2 ndc = (gl_FragCoord.xy / uResolution) * 2.0 - 1.0;
      vec4 world = uInvViewProj * vec4(ndc, 1.0, 1.0);
      vec3 dir = normalize(world.xyz / world.w - uCamPos);

      float up = clamp(dir.y, 0.0, 1.0);
      vec3 col = mix(uHorizon, uSkyTop, pow(up, 0.42));
      // 地平线附近压暗一点点，避免与远处雾形成硬边
      col = mix(col, uHorizon * 0.90, pow(1.0 - up, 8.0) * 0.5);

      vec3 L = normalize(uSunDir);
      float sd = max(dot(dir, L), 0.0);
      // 太阳：圆面 + 近处光晕 + 大范围散射
      float disk = smoothstep(0.99935, 0.99975, sd) * uSunDisk;
      float glow = pow(sd, 260.0) * 0.45 + pow(sd, 22.0) * 0.10 + pow(sd, 4.0) * 0.03;
      col += uSunColor * (disk * 2.2 + glow);

      // 夜间星空：方向空间 3D 格点 + hash31 随机星点（三层不同尺度/亮度），
      // 亮度因子 uNight 由主程序按日光系数平滑给出；仅在地平线以上显示。
      if (uNight > 0.001 && dir.y > 0.0) {
        float n1 = starLayer(dir, 260.0, 0.958, 0.30);
        float n2 = starLayer(dir * 0.54 + vec3(0.37, 0.21, 0.63), 260.0, 0.978, 0.38);
        float n3 = starLayer(dir, 460.0, 0.955, 0.26);
        vec3 starCol = vec3(0.82, 0.88, 1.0) * (n1 * 1.35 + n3 * 0.8)
                     + vec3(1.0, 0.95, 0.85) * (n2 * 2.0);
        // 贴近地平线只做轻微淡出，不把整条低空星空裁掉
        float hfade = smoothstep(0.0, 0.010, dir.y);
        col += starCol * hfade * uNight;
      }

      fragColor = vec4(col, 1.0);
    }
  `;

  // ---------------------------------------------------------------- 地形
  // location 2 = aCoarseY：粗一级网格面在本点的高度（geomorphing 目标）。
  // uMorphK 由 Terrain.draw 按块中心距离设置：逼近升级阈值时 0→1，
  // 到阈值时本级网格恰好收敛为粗一级形状，切换 LOD 无跳变。
  const TERRAIN_VS = `#version 300 es
    layout(location=0) in vec3 aPos;
    layout(location=1) in vec3 aNormal;
    layout(location=2) in float aCoarseY;
    uniform mat4 uView;
    uniform mat4 uProj;
    uniform float uMorphK;
    out vec3 vWorldPos;
    out vec3 vNormal;
    void main() {
      vec3 p = vec3(aPos.x, mix(aPos.y, aCoarseY, uMorphK), aPos.z);
      vWorldPos = p;
      vNormal = aNormal;
      gl_Position = uProj * uView * vec4(p, 1.0);
    }
  `;

  // 高度分带（沙滩/草地/岩壁/雪） + Blinn-Phong + 指数平方雾 + 水面裁剪
  // 近距离附加：谷地 AO（高度图采样） + 细节微法线 + 岩壁层理 + 草斑 + 湿沙
  const TERRAIN_FS = `#version 300 es
    precision highp float;
    in vec3 vWorldPos;
    in vec3 vNormal;
    uniform vec3 uCamPos;
    uniform vec3 uLightDir;
    uniform vec3 uLightColor;
    uniform vec3 uAmbient;
    uniform vec3 uHorizon;
    uniform vec3 uTint;
    uniform sampler2D uHeightMap;
    uniform float uWaterLevel;
    uniform float uSnowLine;
    uniform float uFogFar;
    uniform float uTerrainSize;
    uniform float uHeightTexel;
    uniform float uClipWater;
    uniform float uDebugLOD;
    uniform float uTime;
    out vec4 fragColor;

    ${GLSL_COMMON}

    void main() {
      vec3 N = normalize(vNormal);
      vec3 V = normalize(uCamPos - vWorldPos);
      float h = vWorldPos.y;
      float dist = distance(uCamPos, vWorldPos);

      // 反射 Pass：丢弃水面以下的片元（等价于水面裁剪平面）
      if (uClipWater > 0.5 && h < uWaterLevel - 0.05) discard;

      // 大尺度漂移云影：低频 fbm 调制直射光，俯瞰大岛时明暗更有层次
      float cloud = fbm2(vWorldPos.xz * 0.0035 + vec2(uTime * 0.010, uTime * 0.006));
      float cloudK = smoothstep(0.55, 0.78, cloud) * 0.30;

      // 多尺度抖动，打散色带、制造地表细节
      float n1 = vnoise(vWorldPos.xz * 0.045) - 0.5;
      float n2 = vnoise(vWorldPos.xz * 0.21) - 0.5;
      float n3 = vnoise(vWorldPos.xz * 1.10) - 0.5;

      // 归一化高度：水位 0 → 雪线 1
      float alt = clamp((h - uWaterLevel) / max(uSnowLine - uWaterLevel, 1.0), 0.0, 1.4);
      float slope = 1.0 - N.y;                        // 0 = 平地, 1 = 垂直
      // 掩码扰动只用低频 n1（~22m 波长）：中频 n2（~5m）会让雪线/岩石边界沿陡峭山脊
      // 呈锯齿状「梳齿」，这是山顶锯齿感的主要来源之一。
      float altB = alt + n1 * 0.04;

      vec3 sand  = vec3(0.76, 0.70, 0.52);
      vec3 grass = vec3(0.15, 0.31, 0.11);
      vec3 grass2 = vec3(0.08, 0.22, 0.09);
      vec3 rock  = vec3(0.32, 0.29, 0.26);
      vec3 rock2 = vec3(0.19, 0.17, 0.16);
      vec3 snow  = vec3(0.93, 0.95, 0.98);

      // 低处沙滩 → 草地 → 高原草地
      vec3 col = mix(sand, grass, smoothstep(0.010, 0.070, altB));
      col = mix(col, grass2, smoothstep(0.18, 0.42, altB) * 0.80);

      // 中海拔缓坡草斑：低频噪声控制斑块分布，打破大面积单色草地
      float pn = vnoise(vWorldPos.xz * 0.015);
      float patchK = smoothstep(0.52, 0.78, pn) * smoothstep(0.35, 0.15, slope)
                   * smoothstep(0.06, 0.12, altB) * smoothstep(0.48, 0.30, altB);
      col = mix(col, vec3(0.45, 0.42, 0.18), patchK * 0.65);

      // 岩壁：两种岩色混合 + 轻微水平层理（长波长、低幅度，只留沉积感不做主导）
      vec3 rockCol = mix(rock, rock2, n2 * 0.5 + 0.5);
      float band = 0.5 + 0.5 * sin(h * 0.45 + n1 * 3.0);
      rockCol *= 1.0 + (band - 0.5) * 0.09;
      // 阈值带加宽（0.30→0.82）：山脊处坡度变化剧烈，窄阈值带 + 细碎噪声会把
      // 草/岩边界撕成锯齿；宽过渡带让边界平滑过渡。
      float rockMask = smoothstep(0.30, 0.82, slope + n1 * 0.05);
      col = mix(col, rockCol, rockMask);

      // 雪线以上且平缓处积雪（过渡带收窄，雪线不再发糊）
      // 雪线带加宽（0.56→0.86），并允许陡坡积雪：高海拔尖脊上的薄雪带原来只有
      // 3~6m 宽，在远端 LOD 下被采样成锯齿；加宽后雪顶连成平滑的雪帽。
      float snowMask = smoothstep(0.62, 0.86, altB + n1 * 0.06)
                     * smoothstep(0.90, 0.46, slope);
      col = mix(col, snow, snowMask);

      col *= 1.0 + n3 * 0.10;                          // 细节明暗

      // 湿沙：紧贴水线的沙滩被浸湿变暗
      float wet = smoothstep(0.020, 0.004, altB) * (1.0 - rockMask);
      col *= 1.0 - wet * 0.40;

      float ao = 1.0;
      // ---- 近距离细节：远处会被雾掩盖，直接跳过省算力 ----
      if (dist < uFogFar * 0.6) {
        // 谷地环境光遮蔽：中心 + 四方向采样高度图，比四周低 → 谷底压暗
        vec2 huv = clamp(vWorldPos.xz / uTerrainSize + 0.5, vec2(0.001), vec2(0.999));
        vec2 t = vec2(3.0 * uHeightTexel, 0.0);
        float avg = texture(uHeightMap, huv).r
                  + texture(uHeightMap, huv + t).r + texture(uHeightMap, huv - t).r
                  + texture(uHeightMap, huv + t.yx).r + texture(uHeightMap, huv - t.yx).r;
        ao = clamp(1.0 - (avg * 0.2 - h) * 0.05, 0.72, 1.0);

        // 细节微法线：高频噪声有限差分扰动，近处地表不再「塑料感」（雪面减半）
        float detailK = clamp(1.0 - dist / (0.35 * uFogFar), 0.0, 1.0);
        vec2 q = vWorldPos.xz * 0.9;
        float e = 0.55;
        float d0 = vnoise(q), dx = vnoise(q + vec2(e, 0.0)), dz = vnoise(q + vec2(0.0, e));
        vec2 g = vec2(dx - d0, dz - d0) / e;
        N = normalize(N + vec3(-g.x, 0.0, -g.y) * (detailK * (1.0 - snowMask * 0.5) * 0.22));
      }

      vec3 L = normalize(uLightDir);
      vec3 H = normalize(L + V);
      float diff = max(dot(N, L), 0.0);
      float spec = pow(max(dot(N, H), 0.0), 48.0) * (0.02 + 0.16 * snowMask);

      vec3 amb = uAmbient * (0.70 + 0.30 * N.y) * ao;  // 天光半球近似 × AO
      vec3 lit = col * (amb + uLightColor * diff * mix(1.0, ao, 0.7) * (1.0 - cloudK)) + uLightColor * spec;

      // 指数平方雾：取天空地平线色，远处与天空无缝衔接
      float fog = 1.0 - exp(-pow(dist / max(uFogFar, 1.0) * 1.15, 2.0));
      lit = mix(lit, uHorizon, clamp(fog, 0.0, 1.0));

      if (uDebugLOD > 0.5) lit = mix(lit, uTint * (0.55 + 0.45 * diff), 0.85);

      fragColor = vec4(lit, 1.0);
    }
  `;

  // ---------------------------------------------------------------- 水面
  // 顶点：按涌浪解析高度做真实起伏（网格在近处加密，见 water.js），
  // 并把归一化波峰高度传给片元做白沫判定。
  const WATER_VS = `#version 300 es
    layout(location=0) in vec3 aPos;
    uniform mat4 uView;
    uniform mat4 uProj;
    uniform float uLevel;
    uniform float uTime;
    uniform sampler2D uHeightMap;
    uniform float uTerrainSize;
    out vec3 vWorldPos;
    out float vCrest;
    ${GLSL_COMMON}
    ${WAVE_GLSL}
    void main() {
      vec2 p = aPos.xz;
      float depth = waveBedDepth(p, uLevel);
      vec4 sw = waveSwell(p, uTime, depth);
      float surfY = uLevel + sw.x;
      vWorldPos = vec3(p.x, surfY, p.y);
      vCrest = sw.x / max(sw.w, 0.001);
      gl_Position = uProj * uView * vec4(vWorldPos, 1.0);
    }
  `;

  // 片元：涌浪 + 风浪解析梯度求法线；水深→浅/深水色；屏幕空间反射（5 点模糊柔化倒影岸线）；
  // 岸边浪花带 + 向岸推进的破碎波峰 + 远海白浪。
  const WATER_FS = `#version 300 es
    precision highp float;
    in vec3 vWorldPos;
    in float vCrest;
    uniform sampler2D uReflection;
    uniform sampler2D uHeightMap;
    uniform vec3 uCamPos;
    uniform vec3 uLightDir;
    uniform vec3 uLightColor;
    uniform vec3 uAmbient;
    uniform vec3 uHorizon;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uLevel;
    uniform float uFogFar;
    uniform float uTerrainSize;
    uniform float uReflectOn;
    out vec4 fragColor;

    ${GLSL_COMMON}
    ${WAVE_GLSL}

    void main() {
      vec3 V = normalize(uCamPos - vWorldPos);
      float dist = distance(uCamPos, vWorldPos);
      vec2 p = vWorldPos.xz;
      float depth = waveBedDepth(p, uLevel);
      float shoreDist = waveShoreDist(p, uLevel);
      float localDepth = max(vWorldPos.y - (uLevel - depth), 0.0);
      vec4 sw = waveSwell(p, uTime, depth);
      vec2 grad = sw.yz * 2.6 + waveChop(p, uTime, depth);
      // 远处波纹趋平（避免高频闪烁）；梯度同步衰减 → 白浪在远处自然变淡
      grad *= clamp(1.0 - dist / max(uFogFar, 1.0), 0.35, 1.0);
      vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));

      // 水深：地形高度图 → 浅水色 / 深水色
      float deepK = smoothstep(0.0, 8.0, depth);
      vec3 shallow = vec3(0.16, 0.42, 0.40);
      vec3 deep = vec3(0.010, 0.050, 0.110);
      vec3 base = mix(shallow, deep, deepK);
      // 波峰透出一点亮色（次表面散射近似）
      base += vec3(0.02, 0.07, 0.06) * clamp(vCrest, 0.0, 1.0) * deepK;

      // 屏幕空间平面反射：波法线扰动 + 5 点模糊，柔化倒影中的岸线锯齿
      vec2 uv = gl_FragCoord.xy / uResolution;
      uv += clamp(N.xz * 1.4, vec2(-0.35), vec2(0.35)) * 0.022;
      vec2 rpx = 1.6 / uResolution;
      vec3 refl = texture(uReflection, clamp(uv, vec2(0.002), vec2(0.998))).rgb * 0.34;
      refl += texture(uReflection, clamp(uv + vec2(rpx.x, 0.0), vec2(0.002), vec2(0.998))).rgb * 0.165;
      refl += texture(uReflection, clamp(uv - vec2(rpx.x, 0.0), vec2(0.002), vec2(0.998))).rgb * 0.165;
      refl += texture(uReflection, clamp(uv + vec2(0.0, rpx.y), vec2(0.002), vec2(0.998))).rgb * 0.165;
      refl += texture(uReflection, clamp(uv - vec2(0.0, rpx.y), vec2(0.002), vec2(0.998))).rgb * 0.165;
      if (uReflectOn < 0.5) refl = uHorizon;

      vec3 L = normalize(uLightDir);
      vec3 H = normalize(L + V);
      // 艺术化 Fresnel：掠射角几乎全反射，垂直俯视也保留 ~28% 反射，保证倒影可见
      float fres = 0.28 + 0.72 * pow(1.0 - max(dot(N, V), 0.0), 2.4);
      float spec = pow(max(dot(N, H), 0.0), 340.0) * 2.2
                 + pow(max(dot(N, H), 0.0), 64.0) * 0.12;

      vec3 col = mix(base, refl, clamp(fres, 0.0, 0.95));
      col += uLightColor * spec;

      // 白色浪花：
      // 1) 岸边浪花带：随波面（局部水深）贴岸分布，噪声成片；
      // 2) 破碎波峰：涌浪波峰 + 浅水区 → 自东向西推进的白浪线；
      // 3) 远海白浪：风浪梯度超过阈值处。
      float shoalK = 1.0 - smoothstep(1.0, 45.0, depth);
      // 浪花噪声用较大尺度（~16m / ~5m），中远距离仍能看出成片破碎的纹理
      float n1 = vnoise(p * 0.060 + vec2(uTime * 0.06, -uTime * 0.03));
      float n2 = vnoise(p * 0.19 + vec2(-uTime * 0.05, uTime * 0.07));
      float nf = n1 * 0.55 + n2 * 0.45;
      float fd = shoreDist + (n1 - 0.5) * 10.0;  // 距岸距离 + 噪声扰动 → 浪花带边缘不规则
      // 岸边浪花带：按到海岸的水平距离分布，陡岸/缓岸都有相近的带宽；
      // 叠加向岸推进的破碎脉冲 —— 白色浪花自外海向岸边涌来并在浅水破碎
      float shoreBand = 1.0 - smoothstep(0.5, 26.0, fd);
      float pulse = 0.5 + 0.5 * sin(uTime * 1.15 + fd * 0.35 + n1 * 2.4);
      float shoreFoam = shoreBand * (0.45 + 0.55 * smoothstep(0.22, 0.70, nf * 0.72 + pulse * 0.40));
      // 向岸破碎浪线：等相位随 uTime 向浅水推进（fixed-depth 上深度减小 → 向岸移动）
      float breaker = smoothstep(0.58, 0.92, 0.5 + 0.5 * sin(fd * 0.16 + uTime * 1.5 + n1 * 2.6))
                    * shoreBand * smoothstep(0.28, 0.68, n2 * 0.6 + n1 * 0.4);
      float crestK = smoothstep(0.14, 0.62, vCrest);
      float breakFoam = shoalK * crestK * smoothstep(0.28, 0.75, nf);
      float cap = smoothstep(0.20, 0.40, length(grad))
                * smoothstep(0.52, 0.86, vnoise(p * 0.045 + vec2(uTime * 0.05, -uTime * 0.04)))
                * 0.45;
      float foamK = clamp(shoreFoam * 0.95 + breaker * 0.85 + breakFoam * 0.80 + cap, 0.0, 0.97);
      vec3 foamCol = vec3(0.93, 0.96, 0.98) * (uAmbient * 0.60 + uLightColor * 0.85);
      col = mix(col, foamCol, foamK);

      // 云影：与地形同一套 fbm 云，明暗跨海面连续
      float cloud = fbm2(p * 0.0035 + vec2(uTime * 0.010, uTime * 0.006));
      col *= 1.0 - smoothstep(0.55, 0.78, cloud) * 0.30;

      float fog = 1.0 - exp(-pow(dist / max(uFogFar, 1.0) * 1.15, 2.0));
      col = mix(col, uHorizon, clamp(fog, 0.0, 1.0));

      // 水线羽化：按双线性水深渐显，可见水线变成平滑的 depth 等值线，
      // 不再随地形三角网的交线呈阶梯锯齿。
      float edge = smoothstep(0.02, 0.50, depth);
      fragColor = vec4(col, edge);
    }
  `;

  global.createProgram = createProgram;
  global.SKY_VS = SKY_VS;
  global.SKY_FS = SKY_FS;
  global.TERRAIN_VS = TERRAIN_VS;
  global.TERRAIN_FS = TERRAIN_FS;
  global.WATER_VS = WATER_VS;
  global.WATER_FS = WATER_FS;
})(window);
