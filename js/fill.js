'use strict';
/* Paint-bucket fill with tolerance, gap closing (fills shapes whose outline has small holes)
   and a small "grow" so the colour tucks under anti-aliased line edges. */
const Fill = {
  /* data: RGBA bytes of the image used to find the region. Returns {mask, core, bbox, clearSeed} or null.
     mask = pixels to paint; core = pixels that matched the clicked colour. */
  region(data, W, H, x0, y0, tolerance, gap = 0, grow = 0) {
    const N = W * H, s = (y0 * W + x0) * 4;
    const sr = data[s], sg = data[s + 1], sb = data[s + 2], sa = data[s + 3];
    const t = tolerance * 2.55;
    const clearSeed = sa < 12;
    let core = new Uint8Array(N), soft = null;
    if (clearSeed) {
      // An empty area stops at anything drawn, even a faint line (a pen at 20% or less used to let the fill through).
      // The soft edges of lines are reached afterwards by a short grow (`soft`), which can't flood past a line.
      const lim = Math.max(t, 12);
      soft = new Uint8Array(N);
      for (let i = 0, j = 3; i < N; i++, j += 4) { core[i] = data[j] <= 4 ? 1 : 0; soft[i] = data[j] <= lim ? 1 : 0; }
      if (!core[y0 * W + x0]) { core = soft; soft = null; } // tapped on a soft edge itself: fill the old way
    } else {
      for (let i = 0, j = 0; i < N; i++, j += 4) {
        core[i] = Math.abs(data[j] - sr) <= t && Math.abs(data[j + 1] - sg) <= t &&
          Math.abs(data[j + 2] - sb) <= t && Math.abs(data[j + 3] - sa) <= t ? 1 : 0;
      }
    }
    let allowed = core;
    if (gap > 0) {
      const blocked = new Uint8Array(N);
      for (let i = 0; i < N; i++) blocked[i] = core[i] ? 0 : 1;
      const wide = this.dilate(blocked, W, H, gap);
      allowed = new Uint8Array(N);
      for (let i = 0; i < N; i++) allowed[i] = core[i] && !wide[i] ? 1 : 0;
      if (!allowed[y0 * W + x0]) allowed = core; // clicked too close to a line: fill normally
    }
    const mask = this.flood(allowed, W, H, x0, y0);
    if (!mask) return null;
    if (allowed !== core) this.grow(mask, core, W, H, gap + 1);
    if (soft) this.grow(mask, soft, W, H, 2);
    // The grow tucks a first fill under the soft edges of the lines. Not when re-colouring a filled area: its tucked
    // edge is already part of it, and growing again on every tap ate through the lines into the next area.
    if (grow > 0 && clearSeed) this.grow(mask, null, W, H, grow);
    // bounding box
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) if (mask[row + x]) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return null;
    return { mask, core, clearSeed, bbox: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
  },

  flood(allowed, W, H, x0, y0) {
    if (!allowed[y0 * W + x0]) return null;
    const out = new Uint8Array(W * H);
    const st = [x0, y0];
    while (st.length) {
      const y = st.pop(), x = st.pop(), row = y * W;
      if (!allowed[row + x] || out[row + x]) continue;
      let l = x, r = x;
      while (l > 0 && allowed[row + l - 1] && !out[row + l - 1]) l--;
      while (r < W - 1 && allowed[row + r + 1] && !out[row + r + 1]) r++;
      for (let k = l; k <= r; k++) out[row + k] = 1;
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= H) continue;
        const nrow = ny * W;
        let run = false;
        for (let k = l; k <= r; k++) {
          const ok = allowed[nrow + k] && !out[nrow + k];
          if (ok && !run) { st.push(k, ny); run = true; } else if (!ok) run = false;
        }
      }
    }
    return out;
  },

  /* Square dilation with radius r (two 1-D running-window passes). */
  dilate(m, W, H, r) {
    const tmp = new Uint8Array(W * H), out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let cnt = 0;
      for (let x = 0; x <= Math.min(r, W - 1); x++) cnt += m[row + x];
      for (let x = 0; x < W; x++) {
        tmp[row + x] = cnt > 0 ? 1 : 0;
        if (x + r + 1 < W) cnt += m[row + x + r + 1];
        if (x - r >= 0) cnt -= m[row + x - r];
      }
    }
    for (let x = 0; x < W; x++) {
      let cnt = 0;
      for (let y = 0; y <= Math.min(r, H - 1); y++) cnt += tmp[y * W + x];
      for (let y = 0; y < H; y++) {
        out[y * W + x] = cnt > 0 ? 1 : 0;
        if (y + r + 1 < H) cnt += tmp[(y + r + 1) * W + x];
        if (y - r >= 0) cnt -= tmp[(y - r) * W + x];
      }
    }
    return out;
  },

  /* Grow mask outward by `steps` pixels (4-connected), only into `limit` pixels when given. */
  grow(mask, limit, W, H, steps) {
    let front = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const x = i % W;
      if ((x > 0 && !mask[i - 1]) || (x < W - 1 && !mask[i + 1]) || (i >= W && !mask[i - W]) || (i + W < mask.length && !mask[i + W])) front.push(i);
    }
    for (let s = 0; s < steps && front.length; s++) {
      const next = [];
      for (const i of front) {
        const x = i % W;
        const nb = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W];
        for (const n of nb) {
          if (n < 0 || n >= mask.length || mask[n]) continue;
          if (limit && !limit[n]) continue;
          mask[n] = 1;
          next.push(n);
        }
      }
      front = next;
    }
  },

  /* Paint the region into img (an ImageData covering bbox of the layer). */
  /* Bucket paint is marked by an alpha of 254 where it is solid (nobody can see the difference), so the onion skin can
     leave it out (Luke, 2026-12-17: only the lines on the faint next/previous frame). Render.onion. */
  FILL_A: 254,
  /* Take away the biggest bucket splash on one layer of one frame (Luke, 2026-12-17: a bucketed background covered
     everything). Only bucket paint counts (alpha FILL_A, never what the pen drew), one colour joined up; the biggest by
     its inside pixels. Splashes just like it (same colour, same size and shape, e.g. both eyes) go too, and so does their
     soft rim where they were tucked under the lines. One undo step. Fills made before FILL_A can't be told apart. */
  clearBiggest(frame, layer) {
    const W = Doc.p.width, H = Doc.p.height, N = W * H, FA = this.FILL_A;
    if (!Doc.hasInk(frame.cells[layer.id])) { UI.toast('Nothing is drawn on this layer here'); return false; }
    const cell = Doc.editCell(frame, layer), cx = cell.canvas.getContext('2d');
    const img = cx.getImageData(0, 0, W, H), d = img.data;
    const lab = new Int32Array(N).fill(-1), stack = new Int32Array(N), comps = [];
    const same = (a, b) => d[b * 4 + 3] === FA && Math.abs(d[a * 4] - d[b * 4]) < 6 && Math.abs(d[a * 4 + 1] - d[b * 4 + 1]) < 6 && Math.abs(d[a * 4 + 2] - d[b * 4 + 2]) < 6;
    for (let s = 0; s < N; s++) {
      if (lab[s] >= 0 || d[s * 4 + 3] !== FA) continue;
      const id = comps.length, c = { id, n: 0, inside: 0, x: W, y: H, x2: 0, y2: 0, rgb: [d[s * 4], d[s * 4 + 1], d[s * 4 + 2]] };
      let top = 0; stack[top++] = s; lab[s] = id;
      while (top) {
        const i = stack[--top], x = i % W, y = (i - x) / W;
        c.n++; if (x < c.x) c.x = x; if (x > c.x2) c.x2 = x; if (y < c.y) c.y = y; if (y > c.y2) c.y2 = y;
        let all = 0;
        for (const n of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i >= W ? i - W : -1, i + W < N ? i + W : -1]) {
          if (n < 0 || !same(s, n)) continue;
          all++;
          if (lab[n] < 0) { lab[n] = id; stack[top++] = n; }
        }
        if (all === 4) c.inside++;
      }
      comps.push(c);
    }
    const best = comps.filter((c) => c.inside > 0).sort((p, q) => q.inside - p.inside)[0];
    if (!best) { UI.toast('There is no bucket fill on this layer here (only fills made with the bucket can be cleared)'); return false; }
    const near = (u, v, k) => Math.abs(u - v) <= Math.max(3, k * Math.max(u, v));
    const twins = comps.filter((c) => c === best || (Math.abs(c.rgb[0] - best.rgb[0]) + Math.abs(c.rgb[1] - best.rgb[1]) + Math.abs(c.rgb[2] - best.rgb[2]) < 12
      && near(c.n, best.n, 0.04) && near(c.x2 - c.x, best.x2 - best.x, 0.04) && near(c.y2 - c.y, best.y2 - best.y, 0.04)));
    const pick = new Uint8Array(comps.length); for (const c of twins) pick[c.id] = 1;
    const mask = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (lab[i] >= 0 && pick[lab[i]]) mask[i] = 1;
    const core = mask.slice();
    this.grow(mask, null, W, H, 2); // the soft rim it left at the lines' edges
    const r = { x: W, y: H, x2: -1, y2: -1 };
    for (const c of twins) { r.x = Math.min(r.x, c.x - 2); r.y = Math.min(r.y, c.y - 2); r.x2 = Math.max(r.x2, c.x2 + 2); r.y2 = Math.max(r.y2, c.y2 + 2); }
    r.x = Math.max(0, r.x); r.y = Math.max(0, r.y); r.x2 = Math.min(W - 1, r.x2); r.y2 = Math.min(H - 1, r.y2);
    const b = { x: r.x, y: r.y, w: r.x2 - r.x + 1, h: r.y2 - r.y + 1 };
    const before = cx.getImageData(b.x, b.y, b.w, b.h), after = new ImageData(new Uint8ClampedArray(before.data), b.w, b.h), a = after.data;
    const c0 = best.rgb;
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
      const i = (b.y + y) * W + b.x + x;
      if (!mask[i]) continue;
      const j = (y * b.w + x) * 4;
      if (core[i]) { a[j + 3] = 0; continue; }
      // rim: only see-through pixels that are mostly the splash's colour (a line's edge stays)
      if (Math.abs(a[j] - c0[0]) + Math.abs(a[j + 1] - c0[1]) + Math.abs(a[j + 2] - c0[2]) < 60 && a[j + 3] < 250) a[j + 3] = 0;
    }
    cx.putImageData(after, b.x, b.y);
    pushPatch('Clear bucket splash', frame, layer, cell, b, before, after);
    Doc.touch(cell, frame);
    return true;
  },
  paint(img, bbox, W, res, rgb, alpha) {
    const d = img.data, { mask, core, clearSeed } = res;
    const fa = clamp(alpha, 0, 1);
    for (let y = 0; y < bbox.h; y++) {
      const row = (bbox.y + y) * W + bbox.x;
      for (let x = 0; x < bbox.w; x++) {
        const i = row + x;
        if (!mask[i]) continue;
        const j = (y * bbox.w + x) * 4;
        if (!clearSeed && core[i]) {          // re-colour: replace
          d[j] = rgb.r; d[j + 1] = rgb.g; d[j + 2] = rgb.b; d[j + 3] = fa >= 1 ? this.FILL_A : fa * 255;
        } else {                              // tuck the colour behind what is already there
          const da = d[j + 3] / 255, fa2 = fa * (1 - da), oa = da + fa2;
          if (oa <= 0) continue;
          d[j] = (d[j] * da + rgb.r * fa2) / oa;
          d[j + 1] = (d[j + 1] * da + rgb.g * fa2) / oa;
          d[j + 2] = (d[j + 2] * da + rgb.b * fa2) / oa;
          d[j + 3] = da === 0 && oa >= 1 ? this.FILL_A : oa * 255; // empty before: all bucket paint
        }
      }
    }
  },
};
