// 选做：水面。非均匀网格（近岸/中心密、远海疏）+ 顶点涌浪位移 + 片元波法线 + Fresnel
// + 平面反射纹理 + 深浅水渐变 + 岸边浪花。网格足够密，几何位移可见；
// 远海用粗网格但被雾遮蔽，不影响观感。
(function (global) {
  class Water {
    constructor(gl, opts) {
      this.gl = gl;
      this.level = opts.level ?? 0;
      this.size = opts.size ?? 200;
      this.N = opts.resolution ?? 96;
      this.warp = opts.warp ?? 0.28;      // 中心网格加密系数（0=均匀，0.28=中心约 15.6m、岸线约 30m、远海 130m）
      this.time = opts.time ?? 0;
      this.timeScale = opts.timeScale ?? 1;
      this._uCache = new WeakMap();
      this._buildMesh();
    }

    _u(prog, name) {
      let map = this._uCache.get(prog);
      if (!map) { map = new Map(); this._uCache.set(prog, map); }
      if (!map.has(name)) map.set(name, this.gl.getUniformLocation(prog, name));
      return map.get(name);
    }

    _buildMesh() {
      const gl = this.gl, N = this.N, half = this.size / 2;
      // 非均匀坐标：t∈[-1,1] → x = sign(t) * (warp*|t| + (1-warp)*|t|^3) * half
      // 中心/近岸网格密、最外侧稀疏，兼顾几何位移细节与全网覆盖。
      const w = this.warp;
      const remap = (t) => {
        const a = Math.abs(t);
        return (t < 0 ? -1 : 1) * (w * a + (1 - w) * a * a * a) * half;
      };
      const pos = new Float32Array(N * N * 3);
      for (let j = 0; j < N; j++) {
        const z = remap(-1 + (2 * j) / (N - 1));
        for (let i = 0; i < N; i++) {
          const k = j * N + i;
          pos[k * 3] = remap(-1 + (2 * i) / (N - 1));
          pos[k * 3 + 1] = 0;
          pos[k * 3 + 2] = z;
        }
      }
      const idx = new Uint32Array((N - 1) * (N - 1) * 6);
      let p = 0;
      for (let j = 0; j < N - 1; j++) {
        for (let i = 0; i < N - 1; i++) {
          const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
          idx[p++] = a; idx[p++] = c; idx[p++] = b;
          idx[p++] = b; idx[p++] = c; idx[p++] = d;
        }
      }
      this.indexCount = idx.length;

      this.vao = gl.createVertexArray();
      gl.bindVertexArray(this.vao);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
    }

    update(dt) { this.time += dt * this.timeScale; }

    setLevel(level) { this.level = level; }

    // ctx: { view, proj, camera, lights, fogFar, terrainSize, reflectionTex, heightTex, resolution:[w,h], reflectOn }
    draw(prog, ctx) {
      const gl = this.gl;
      const U = (n) => this._u(prog, n);
      const uni = ctx.lights.uniforms();

      gl.useProgram(prog);
      gl.uniformMatrix4fv(U('uView'), false, ctx.view);
      gl.uniformMatrix4fv(U('uProj'), false, ctx.proj);
      gl.uniform1f(U('uLevel'), this.level);
      gl.uniform1f(U('uTime'), this.time);
      gl.uniform3fv(U('uCamPos'), ctx.camera.eyePosition());
      gl.uniform3fv(U('uLightDir'), uni.dir);
      gl.uniform3fv(U('uLightColor'), uni.color);
      gl.uniform3fv(U('uAmbient'), uni.ambient);
      gl.uniform3fv(U('uHorizon'), uni.horizon);
      gl.uniform1f(U('uFogFar'), ctx.fogFar);
      gl.uniform1f(U('uTerrainSize'), ctx.terrainSize);
      gl.uniform2f(U('uResolution'), ctx.resolution[0], ctx.resolution[1]);
      gl.uniform1f(U('uReflectOn'), ctx.reflectOn ? 1 : 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, ctx.reflectionTex);
      gl.uniform1i(U('uReflection'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ctx.heightTex);
      gl.uniform1i(U('uHeightMap'), 1);

      gl.bindVertexArray(this.vao);
      // 水线 alpha 羽化：开启混合，近岸浅水渐隐到沙滩（消除网格求交硬边）
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    }
  }

  global.Water = Water;
})(window);
