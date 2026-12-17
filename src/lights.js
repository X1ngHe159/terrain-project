// 光照与昼夜循环：时间 t∈[0,1) 驱动太阳方向、光色、环境光、天空天顶/地平线色。
// t = 0.25 日出，0.5 正午，0.75 日落，0/1 午夜。
(function (global) {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const lerp3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const C = {
    noonSun: [1.0, 0.96, 0.88],
    duskSun: [1.0, 0.52, 0.24],
    moon: [0.24, 0.30, 0.46],
    dayTop: [0.22, 0.46, 0.86],
    dayHorizon: [0.66, 0.79, 0.92],
    duskHorizon: [0.92, 0.48, 0.30],
    nightTop: [0.020, 0.035, 0.080],
    nightHorizon: [0.10, 0.14, 0.24],
    dayAmbient: [0.26, 0.31, 0.39],
    nightAmbient: [0.17, 0.21, 0.31]
  };

  class Lights {
    constructor() {
      this.time = 0.32;
      this.auto = true;
      this.dayLength = 150;      // 秒：一整天（自动循环时）
      this._compute();
    }

    setTime(t) {
      this.time = ((t % 1) + 1) % 1;
      this._compute();
    }

    advance(dt) {
      if (!this.auto) return;
      this.setTime(this.time + dt / this.dayLength);
    }

    _compute() {
      const t = this.time;
      const elev = Math.sin(2 * Math.PI * (t - 0.25));   // -1(午夜) .. 1(正午)
      const az = 2 * Math.PI * (t - 0.25) + Math.PI * 0.35;

      // 太阳最高仰角限制在 ~64°，避免正午垂直照射导致地形全平
      const elevRad = Math.asin(clamp(elev, -1, 1)) * 0.70;
      const ce = Math.cos(elevRad), se = Math.sin(elevRad);
      this.dir = [ce * Math.sin(az), se, ce * Math.cos(az)];
      this.sunDir = this.dir.slice();
      this.elev = elev;

      const dayK = smoothstep(-0.12, 0.14, elev);          // 1 = 白天
      const sunsetK = clamp(1 - Math.abs(elev) / 0.55, 0, 1); // 接近地平线
      this.dayK = dayK;

      this.color = lerp3(
        C.moon,
        lerp3(C.duskSun, C.noonSun, smoothstep(0.02, 0.55, elev)),
        dayK
      );
      this.ambient = lerp3(C.nightAmbient, C.dayAmbient, dayK);
      this.skyTop = lerp3(C.nightTop, C.dayTop, dayK);
      let horizon = lerp3(C.nightHorizon, C.dayHorizon, dayK);
      horizon = lerp3(horizon, C.duskHorizon, sunsetK * 0.72 * dayK);
      this.horizon = horizon;
      this.skyColor = horizon;                             // 兼容旧接口
      this.sunDisk = (elev > -0.02 ? 1 : 0) * (0.35 + 0.65 * dayK);
    }

    uniforms() {
      return {
        dir: this.dir,
        color: this.color,
        ambient: this.ambient,
        skyTop: this.skyTop,
        horizon: this.horizon,
        skyColor: this.horizon,
        sunDir: this.sunDir,
        sunDisk: this.sunDisk,
        dayK: this.dayK
      };
    }
  }

  global.Lights = Lights;
})(window);
