// 相机与 4x4 列主序矩阵工具：轨道视角 + 第一人称漫游。
// 矩阵数学（乘 / 逆 / 镜像反射）供天空盒、平面反射与视锥剔除共用。
// 来源：本组课程实验 AP3 的渲染器自写工具（AP3/src/mat.js、AP3/src/camera.js）演进、精简而来；
// 沿用 AP3 的列主序 / OpenGL 约定（与教材配套 MV.js 一致），未直接引入或调用 MV.js 代码。
(function (global) {
  const V = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    cross: (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    norm: (a) => {
      const l = Math.hypot(a[0], a[1], a[2]) || 1;
      return [a[0] / l, a[1] / l, a[2] / l];
    }
  };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ]);
  }

  function lookAt(eye, center, up) {
    const z = V.norm(V.sub(eye, center));
    const x = V.norm(V.cross(up, z));
    const y = V.cross(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -V.dot(x, eye), -V.dot(y, eye), -V.dot(z, eye), 1
    ]);
  }

  // 列主序矩阵乘法：out = a * b
  function mul(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  // 一般 4x4 逆矩阵（列主序）
  function invert(m) {
    const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
    const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
    const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
    const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;

    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return null;
    det = 1.0 / det;

    return new Float32Array([
      (a11 * b11 - a12 * b10 + a13 * b09) * det,
      (a02 * b10 - a01 * b11 - a03 * b09) * det,
      (a31 * b05 - a32 * b04 + a33 * b03) * det,
      (a22 * b04 - a21 * b05 - a23 * b03) * det,
      (a12 * b08 - a10 * b11 - a13 * b07) * det,
      (a00 * b11 - a02 * b08 + a03 * b07) * det,
      (a32 * b02 - a30 * b05 - a33 * b01) * det,
      (a20 * b05 - a22 * b02 + a23 * b01) * det,
      (a10 * b10 - a11 * b08 + a13 * b06) * det,
      (a01 * b08 - a00 * b10 - a03 * b06) * det,
      (a30 * b04 - a31 * b02 + a33 * b00) * det,
      (a21 * b02 - a20 * b04 - a23 * b00) * det,
      (a11 * b07 - a10 * b09 - a12 * b06) * det,
      (a00 * b09 - a01 * b07 + a02 * b06) * det,
      (a31 * b01 - a30 * b03 - a32 * b00) * det,
      (a20 * b03 - a21 * b01 + a22 * b00) * det
    ]);
  }

  // 关于 y = height 平面的镜像反射矩阵（世界空间）
  function reflectY(height) {
    return new Float32Array([
      1, 0, 0, 0,
      0, -1, 0, 0,
      0, 0, 1, 0,
      0, 2 * height, 0, 1
    ]);
  }

  // 从 viewProj 提取视锥六平面（世界空间，法线朝内），inside: dot(n,p)+d >= 0
  function frustumPlanes(viewProj) {
    const m = viewProj;
    const row = (r) => [m[r], m[4 + r], m[8 + r], m[12 + r]];
    const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
    const add = (a, b, sign) => {
      const p = [a[0] + sign * b[0], a[1] + sign * b[1], a[2] + sign * b[2], a[3] + sign * b[3]];
      const len = Math.hypot(p[0], p[1], p[2]) || 1;
      return [p[0] / len, p[1] / len, p[2] / len, p[3] / len];
    };
    return [
      add(r3, r0, 1),   // left
      add(r3, r0, -1),  // right
      add(r3, r1, 1),   // bottom
      add(r3, r1, -1),  // top
      add(r3, r2, 1),   // near
      add(r3, r2, -1)   // far
    ];
  }

  function aabbVisible(planes, min, max) {
    for (let i = 0; i < planes.length; i++) {
      const p = planes[i];
      const x = p[0] >= 0 ? max[0] : min[0];
      const y = p[1] >= 0 ? max[1] : min[1];
      const z = p[2] >= 0 ? max[2] : min[2];
      if (p[0] * x + p[1] * y + p[2] * z + p[3] < 0) return false;
    }
    return true;
  }

  class Camera {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.mode = 'orbit';
      this.fov = (60 * Math.PI) / 180;
      this.near = 0.6;
      this.far = 8000;
      this.eyeHeight = 2.4;
      this.speed = 20;               // 漫游基础速度（m/s）：贴地行走不会像低空飞行
      this.bounds = opts?.bounds ?? 190;

      this.target = [0, 40, 0];
      this.azimuth = Math.PI * 0.28;
      this.polar = 0.72;
      this.distance = 1550;

      this.eye = [0, 20, 70];
      this.yaw = Math.PI;
      this.pitch = -0.12;
      this.keys = {};
      // 漫游平滑：速度 / 视角都做指数趋近，避免生硬启停与鼠标抖动
      this.vel = [0, 0, 0];
      this.baseFov = this.fov;
      this._yawT = this.yaw;         // 鼠标写入目标值，update 里平滑逼近
      this._pitchT = this.pitch;
      this.waterLevel = 0;           // 由主程序同步，用于水下减速
      this._bindEvents();
    }

    setMode(mode, terrain) {
      if (mode === this.mode) return;
      this.mode = mode;
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('mode-fly', mode === 'fly');
      }
      if (mode === 'fly') {
        // 出生点自动寻陆：默认 target 附近常是海域，直接出生会落在海床上；
        // 从 target 向外环形扫描，找到第一块陆地（高度 > 3m）就在那里贴地出生
        let sx = this.target[0], sz = this.target[2] + 30, sy = this.eyeHeight + 6, faceYaw = Math.PI;
        if (terrain) {
          outer:
          for (let r = 0; r <= 400; r += 40) {
            const steps = Math.max(8, Math.round(r / 5));
            for (let a = 0; a < steps; a++) {
              const ang = (a / steps) * Math.PI * 2;
              const x = clamp(this.target[0] + r * Math.sin(ang), -this.bounds, this.bounds);
              const z = clamp(this.target[2] + r * Math.cos(ang), -this.bounds, this.bounds);
              const h = terrain.heightAt(x, z);
              if (h > 3) {
                sx = x; sz = z;
                sy = h + this.eyeHeight + 1;
                faceYaw = Math.atan2(this.target[0] - sx, this.target[2] - sz);
                break outer;
              }
            }
          }
        }
        this.eye = [sx, sy, sz];
        this.yaw = faceYaw;
        this.pitch = -0.08;
        this._yawT = this.yaw;
        this._pitchT = this.pitch;
        this.vel = [0, 0, 0];
      } else {
        // 回到轨道模式：清掉漫游残留状态（速度 / 疾跑 FOV）
        if (document.pointerLockElement) document.exitPointerLock();
        this.vel = [0, 0, 0];
        this.fov = this.baseFov;
      }
    }

    // 截图 / 图集模式：从查询参数恢复固定机位
    applyPose(pose) {
      if (!pose) return;
      // 统一走 setMode：模式切换时的状态清理（vel / FOV / 指针锁定）不遗漏
      if (pose.mode && pose.mode !== this.mode) this.setMode(pose.mode);
      if (pose.az != null) this.azimuth = pose.az * Math.PI;
      if (pose.pol != null) this.polar = pose.pol;
      if (pose.dist != null) this.distance = pose.dist;
      if (pose.target) this.target = pose.target.slice();
      if (pose.eye) this.eye = pose.eye.slice();
      if (pose.yaw != null) this.yaw = pose.yaw;
      if (pose.pitch != null) this.pitch = pose.pitch;
      this.vel = [0, 0, 0];          // 设定机位/姿态即静止，避免沿用上一段位移的残余速度
      this._yawT = this.yaw;
      this._pitchT = this.pitch;
    }

    _resetKeys() {
      for (const k of Object.keys(this.keys)) this.keys[k] = false;
      if (typeof document !== 'undefined') {
        document.querySelectorAll('.tbtn.down').forEach((b) => b.classList.remove('down'));
      }
    }

    _bindEvents() {
      const c = this.canvas;
      let dragging = false, lastX = 0, lastY = 0, moved = 0;

      c.addEventListener('mousedown', (e) => {
        // 触屏派生的模拟鼠标事件（触底后 ~几百毫秒）直接忽略，避免与触摸拖动叠加
        if (performance.now() - (this._touchTime || 0) < 800) return;
        dragging = true;
        lastX = e.clientX; lastY = e.clientY;
        moved = 0;
      });
      window.addEventListener('mouseup', () => { dragging = false; });
      window.addEventListener('mousemove', (e) => {
        if (this.mode === 'orbit' && dragging) {
          this.azimuth -= (e.clientX - lastX) * 0.005;
          this.polar = clamp(this.polar + (e.clientY - lastY) * 0.005, 0.05, 1.5);
        } else if (this.mode === 'fly') {
          if (document.pointerLockElement === c) {
            // 写入目标值，update 里做指数平滑 → 视角移动无抖动
            this._yawT -= e.movementX * 0.0025;
            this._pitchT = clamp(this._pitchT - e.movementY * 0.0025, -1.45, 1.45);
          } else if (dragging) {
            // 指针锁定不可用（iframe / 被浏览器拒绝）时的回退：拖拽转视角
            this._yawT -= (e.clientX - lastX) * 0.005;
            this._pitchT = clamp(this._pitchT - (e.clientY - lastY) * 0.005, -1.45, 1.45);
          }
        }
        moved += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
        lastX = e.clientX; lastY = e.clientY;
      });
      c.addEventListener('wheel', (e) => {
        if (this.mode === 'orbit') this.distance = clamp(this.distance + e.deltaY * 0.25, 15, 4000);
        e.preventDefault();
      }, { passive: false });

      // ---- 触摸交互（移动端）：单指拖动 = 轨道旋转 / 漫游转视角；双指捏合 = 轨道缩放 ----
      let touchLastX = 0, touchLastY = 0, touchPinchDist = 0, touchMode = 0;
      this._touchTime = 0;
      const touchStart = (e) => {
        if (e.target !== c) return;
        e.preventDefault();
        this._touchTime = performance.now();
        if (e.touches.length === 1) {
          touchMode = 1;
          touchLastX = e.touches[0].clientX;
          touchLastY = e.touches[0].clientY;
          dragging = false;
        } else if (e.touches.length >= 2) {
          touchMode = 2;
          const a = e.touches[0], b = e.touches[1];
          touchPinchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        }
      };
      const touchMove = (e) => {
        e.preventDefault();
        if (e.touches.length >= 2) {
          const a = e.touches[0], b = e.touches[1];
          const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          if (touchPinchDist > 0 && d > 0 && this.mode === 'orbit') {
            this.distance = clamp(this.distance * (touchPinchDist / d), 15, 4000);
          }
          touchPinchDist = d;
          touchMode = 2;
          return;
        }
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
        if (touchMode !== 1) {
          touchMode = 1;
          touchLastX = t.clientX; touchLastY = t.clientY;
          return;
        }
        const dx = t.clientX - touchLastX, dy = t.clientY - touchLastY;
        touchLastX = t.clientX; touchLastY = t.clientY;
        if (this.mode === 'orbit') {
          this.azimuth -= dx * 0.006;
          this.polar = clamp(this.polar + dy * 0.006, 0.05, 1.5);
        } else if (this.mode === 'fly') {
          this._yawT -= dx * 0.004;
          this._pitchT = clamp(this._pitchT - dy * 0.004, -1.45, 1.45);
        }
      };
      const touchEnd = (e) => {
        if (e.touches.length === 1) {
          touchMode = 1;
          touchLastX = e.touches[0].clientX;
          touchLastY = e.touches[0].clientY;
        } else if (e.touches.length === 0) {
          touchMode = 0;
        }
        if (e.touches.length < 2) touchPinchDist = 0;
      };
      c.addEventListener('touchstart', touchStart, { passive: false });
      c.addEventListener('touchmove', touchMove, { passive: false });
      c.addEventListener('touchend', touchEnd, { passive: false });
      c.addEventListener('touchcancel', touchEnd, { passive: false });

      // 只有点击（非拖拽）才请求指针锁定；拖拽用于旋转视角。
      // 请求可能被 iframe / 浏览器策略拒绝：静默处理，拖拽回退仍可用。
      c.addEventListener('click', () => {
        if (performance.now() - (this._touchTime || 0) < 800) return;
        if (this.mode === 'fly' && document.pointerLockElement !== c && moved < 6) {
          try {
            const r = c.requestPointerLock();
            if (r && r.catch) r.catch(() => {});
          } catch (err) { /* 拒绝时静默 */ }
        }
      });

      // 指针锁定丢失（ESC / 切窗口）时清空按键，避免 WASD 卡住；
      // 同时切换顶部「已锁定」提示
      document.addEventListener('pointerlockchange', () => {
        const locked = document.pointerLockElement === c;
        if (!locked) this._resetKeys();
        document.body.classList.toggle('pointer-locked', locked);
      });
      window.addEventListener('blur', () => this._resetKeys());
      window.addEventListener('keydown', (e) => {
        // 漫游时屏蔽 Space 滚屏 / 触发按钮 / Ctrl 组合键等默认行为——即使焦点在面板控件上
        //（否则点击「重新生成」后按 Space 会再次触发按钮）。
        // 注意：Ctrl+W 属浏览器级快捷键，页面无法拦截，所以下降键同时保留 C 作别名。
        if (this.mode === 'fly' && (e.code === 'Space' || e.code === 'ControlLeft' || e.code === 'ControlRight' ||
            (e.ctrlKey && (e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD')))) {
          e.preventDefault();
        }
        // 焦点在面板控件上时不参与漫游：否则按 WASD 会同时改滑条值 + 移动相机
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' ||
                  t.tagName === 'BUTTON' || t.tagName === 'TEXTAREA')) return;
        this.keys[e.code] = true;
      });
      window.addEventListener('keyup', (e) => { this.keys[e.code] = false; });
    }

    update(dt, terrain) {
      if (this.mode === 'orbit') {
        const cp = Math.cos(this.polar), sp = Math.sin(this.polar);
        this.eye = [
          this.target[0] + this.distance * cp * Math.sin(this.azimuth),
          this.target[1] + this.distance * sp,
          this.target[2] + this.distance * cp * Math.cos(this.azimuth)
        ];
      } else {
        // ---- 第一人称漫游：局部坐标轴 =（x：当前视线方向，y：视角左方，z：世界上方）----
        // W/S 沿视线方向前后（含俯仰），A/D 沿视角左/右平移，Space 上升 / Ctrl(或 C) 下降。
        const sprint = this.keys['ShiftLeft'] || this.keys['ShiftRight'];
        const underwater = this.eye[1] < this.waterLevel;
        const speed = this.speed * (sprint ? 2.6 : 1) * (underwater ? 0.55 : 1);

        // 视角基向量：fwd 与 viewMatrix 的注视方向一致；left 为水平左方（与 lookAt 屏幕 +x 相反）
        const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
        const fwd = [cp * Math.sin(this.yaw), sp, cp * Math.cos(this.yaw)];   // x 轴：视线方向
        const left = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];            // y 轴：视角左方
        let ax = 0, ay = 0, az = 0;
        if (this.keys['KeyW']) ax += 1;
        if (this.keys['KeyS']) ax -= 1;
        if (this.keys['KeyA']) ay += 1;
        if (this.keys['KeyD']) ay -= 1;
        if (this.keys['Space']) az += 1;
        // 下降：Ctrl 为主；同时保留 C 作别名（Ctrl+W 是浏览器级快捷键，页面无法拦截）
        if (this.keys['ControlLeft'] || this.keys['ControlRight'] || this.keys['KeyC']) az -= 1;

        let tx = fwd[0] * ax + left[0] * ay;
        let ty = fwd[1] * ax + az;
        let tz = fwd[2] * ax + left[2] * ay;
        const tl = Math.hypot(tx, ty, tz);
        if (tl > 0) { tx = (tx / tl) * speed; ty = (ty / tl) * speed; tz = (tz / tl) * speed; }

        // 目标速度指数趋近：按键立即有响应（k≈10/s），松手自然滑行减速
        const kv = 1 - Math.exp(-dt * 10);
        this.vel[0] += (tx - this.vel[0]) * kv;
        this.vel[1] += (ty - this.vel[1]) * kv;
        this.vel[2] += (tz - this.vel[2]) * kv;
        this.eye[0] += this.vel[0] * dt;
        this.eye[1] += this.vel[1] * dt;
        this.eye[2] += this.vel[2] * dt;

        const b = this.bounds;
        this.eye[0] = clamp(this.eye[0], -b, b);
        this.eye[2] = clamp(this.eye[2], -b, b);

        // 视角平滑：向鼠标写入的目标值快速趋近（高频率、低延迟）
        const ky = 1 - Math.exp(-dt * 22);
        this.yaw += (this._yawT - this.yaw) * ky;
        this.pitch += (this._pitchT - this.pitch) * ky;

        // 疾跑时视野轻微拉伸，强化速度感
        const fovT = (sprint && tl > 0) ? this.baseFov * 1.12 : this.baseFov;
        this.fov += (fovT - this.fov) * (1 - Math.exp(-dt * 6));
      }

      if (terrain && this.mode === 'fly') {
        // 自由飞行（6 自由度）：不按键不会自动落地；按 Ctrl/C 下降，触及地表即停（不穿地形）
        const ground = terrain.heightAt(this.eye[0], this.eye[2]) + this.eyeHeight;
        if (this.eye[1] < ground) this.eye[1] = ground;
        if (this.eye[1] > 600) this.eye[1] = 600;
      }
    }

    viewMatrix() {
      if (this.mode === 'orbit') return lookAt(this.eye, this.target, [0, 1, 0]);
      const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
      const center = [
        this.eye[0] + cp * Math.sin(this.yaw),
        this.eye[1] + sp,
        this.eye[2] + cp * Math.cos(this.yaw)
      ];
      return lookAt(this.eye, center, [0, 1, 0]);
    }

    projectionMatrix(aspect) {
      return perspective(this.fov, aspect, this.near, this.far);
    }

    eyePosition() { return this.eye.slice(); }
  }

  global.Camera = Camera;
  global.Mat4 = { perspective, lookAt, mul, invert, reflectY, frustumPlanes, aabbVisible };
})(window);
