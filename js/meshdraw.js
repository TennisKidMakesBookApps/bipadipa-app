'use strict';
/* Draws bent pieces (Bind meshes from bones.js). WebGL when the device has it (fast, smooth on iPad), otherwise a
   slower canvas fallback that draws every triangle with its own transform. The picture is made on one hidden
   WebGL canvas the size of the drawing, then copied onto any 2D canvas (stage, thumbnails, export). */
const MeshDraw = {
  canvas: null, gl: null, ok: false, tried: false, gen: 0,

  /** Make (once) and size the hidden canvas. Returns false when there is no WebGL. */
  ensure(w, h) {
    if (!this.tried) this.init();
    const c = this.canvas;
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return this.ok;
  },
  init() {
    this.tried = true;
    const c = (this.canvas = document.createElement('canvas'));
    c.width = 2; c.height = 2;
    if (/[?&]nogl\b/.test(location.search)) return;
    // iPad can drop the WebGL context when the app goes to the background: upload everything again after
    c.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ok = false; });
    c.addEventListener('webglcontextrestored', () => { this.gen++; this.setup(); });
    this.setup();
  },
  setup() {
    const c = this.canvas;
    let gl = null;
    try { gl = c.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: true, preserveDrawingBuffer: true }); } catch (e) { gl = null; }
    if (!gl) { this.ok = false; return; }
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    try {
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, `
        attribute vec2 aPos; attribute vec2 aUV; attribute vec3 aCol; uniform vec2 uSize;
        varying vec2 vUV; varying vec3 vCol;
        void main() { vUV = aUV; vCol = aCol; gl_Position = vec4(aPos.x / uSize.x * 2.0 - 1.0, 1.0 - aPos.y / uSize.y * 2.0, 0.0, 1.0); }`));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `
        precision mediump float; uniform sampler2D uTex; uniform float uTint; varying vec2 vUV; varying vec3 vCol;
        void main() { vec4 c = texture2D(uTex, vUV); c.rgb = mix(c.rgb, vCol * c.a, uTint); gl_FragColor = c; }`));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      this.prog = p;
      this.loc = { pos: gl.getAttribLocation(p, 'aPos'), uv: gl.getAttribLocation(p, 'aUV'), col: gl.getAttribLocation(p, 'aCol'), size: gl.getUniformLocation(p, 'uSize'), tint: gl.getUniformLocation(p, 'uTint'), tex: gl.getUniformLocation(p, 'uTex') };
      this.posBuf = gl.createBuffer();
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.gl = gl; this.ok = true;
    } catch (e) { console.warn('WebGL off:', e.message); this.gl = null; this.ok = false; }
  },

  /** Upload a piece's picture and fixed data once (again after the context was lost). */
  prep(pc) {
    if (pc.gl && pc.gl.gen === this.gen) return pc.gl;
    const gl = this.gl, g = (pc.gl = { gen: this.gen });
    g.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pc.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    g.uv = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.uv); gl.bufferData(gl.ARRAY_BUFFER, pc.uv, gl.STATIC_DRAW);
    g.idx = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, pc.idx, gl.STATIC_DRAW);
    g.col = gl.createBuffer(); g.colVer = -1;
    return g;
  },
  free(pc) {
    const gl = this.gl, g = pc.gl;
    if (!gl || !g) return;
    if (g.gen === this.gen) { gl.deleteTexture(g.tex); gl.deleteBuffer(g.uv); gl.deleteBuffer(g.idx); gl.deleteBuffer(g.col); }
    pc.gl = null;
  },

  /** Draw pieces (already bent: pc.pos, in drawing pixels) onto ctx, which is set up in drawing pixels.
      tint 0..1 colours each part by the bones that move it. w, h: the drawing's size. */
  render(ctx, pieces, w, h, tint = 0) {
    if (!this.ensure(w, h)) { this.render2d(ctx, pieces); return; }
    const gl = this.gl, L = this.loc, c = this.canvas;
    gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.uniform2f(L.size, c.width, c.height);
    gl.uniform1f(L.tint, tint);
    gl.uniform1i(L.tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    for (const pc of pieces) {
      if (!pc.colors) continue;
      const g = this.prep(pc);
      if (g.colVer !== pc.wVer) { gl.bindBuffer(gl.ARRAY_BUFFER, g.col); gl.bufferData(gl.ARRAY_BUFFER, pc.colors, gl.STATIC_DRAW); g.colVer = pc.wVer; }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf); gl.bufferData(gl.ARRAY_BUFFER, pc.pos, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(L.pos); gl.vertexAttribPointer(L.pos, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, g.uv); gl.enableVertexAttribArray(L.uv); gl.vertexAttribPointer(L.uv, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, g.col); gl.enableVertexAttribArray(L.col); gl.vertexAttribPointer(L.col, 3, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, g.tex);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.idx);
      gl.drawElements(gl.TRIANGLES, pc.idx.length, gl.UNSIGNED_SHORT, 0);
    }
    ctx.drawImage(c, 0, 0);
  },

  /** Fallback without WebGL: each inked triangle is drawn with its own affine transform, clipped to itself. */
  render2d(ctx, pieces) {
    const base = ctx.getTransform();
    for (const pc of pieces) {
      const { idx, pos, uv, tw, th, tex } = pc;
      for (let t = 0; t < idx.length; t += 3) {
        if (!pc.triInk[t / 3]) continue;
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const x0 = pos[a * 2], y0 = pos[a * 2 + 1], x1 = pos[b * 2], y1 = pos[b * 2 + 1], x2 = pos[c * 2], y2 = pos[c * 2 + 1];
        const u0 = uv[a * 2] * tw, v0 = uv[a * 2 + 1] * th, u1 = uv[b * 2] * tw, v1 = uv[b * 2 + 1] * th, u2 = uv[c * 2] * tw, v2 = uv[c * 2 + 1] * th;
        const den = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        if (!den) continue;
        const A = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / den, C = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / den;
        const B = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / den, D = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / den;
        const E = x0 - A * u0 - C * v0, F = y0 - B * u0 - D * v0;
        // grow the triangle a little so neighbours overlap (no hairline gaps)
        const mx = (x0 + x1 + x2) / 3, my = (y0 + y1 + y2) / 3, g = (x, y) => { const dx = x - mx, dy = y - my, l = Math.hypot(dx, dy) || 1; return [x + dx / l * 0.7, y + dy / l * 0.7]; };
        ctx.save();
        ctx.beginPath(); ctx.moveTo(...g(x0, y0)); ctx.lineTo(...g(x1, y1)); ctx.lineTo(...g(x2, y2)); ctx.closePath(); ctx.clip();
        ctx.setTransform(base.multiply(new DOMMatrix([A, B, C, D, E, F])));
        const sx = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 1), sy = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 1);
        const sw = Math.min(tw, Math.ceil(Math.max(u0, u1, u2)) + 1) - sx, sh = Math.min(th, Math.ceil(Math.max(v0, v1, v2)) + 1) - sy;
        if (sw > 0 && sh > 0) ctx.drawImage(tex, sx, sy, sw, sh, sx, sy, sw, sh);
        ctx.restore();
      }
    }
  },
};
