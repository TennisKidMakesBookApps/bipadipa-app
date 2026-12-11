'use strict';
/* Drawn in-betweens (Luke, 2026-12-08): "the character moves ... frame by frame so it looks like the guy and natural",
   not one drawing fading into the next like a flip book. Used by the Between button (tween.js); when a drawing can't be
   traced (shading, texture), tween.js falls back to its picture morph.

   1. Trace. Each drawing's ink is split by colour and thinned down to centre lines, keeping how thick the line is at
      every point. That gives a graph: joints (where lines meet), loose ends, and the lines between them.
   2. Match. Every line of the first drawing is paired with the same line of the second: where its ends and joints are,
      its length, direction, thickness and colour. Two lines that go straight on through a joint can be matched as one
      (a line crossed by another in one drawing only).
   3. Move it like a puppet. From one joint of each figure, lines are laid out one after another: each line keeps its
      angle and bend relative to the joint it hangs from, and those change smoothly, so an arm swings round in an arc
      (instead of shrinking through the middle) and whatever hangs from it follows. Small separate bits (eyes, a hat)
      ride along with the nearest line.
   4. Draw. Every in-between is drawn fresh as lines, so it is one drawing, never two faded together. A line with no
      partner pops out (or in) half-way. Line thickness is matched to the real drawings. */
const Inbetween = {
  MAX_EDGES: 700,

  /* Cells for each t (0 = cell A, 1 = cell B), or null when the drawings can't be traced. */
  async make(cellA, cellB, W, H, ts, onStep) {
    const ia = Tween.read(cellA), ib = Tween.read(cellB);
    if (!ia || !ib) return null;
    const GA = this.trace(ia), GB = this.trace(ib);
    if (!GA || !GB || !GA.edges.length || !GB.edges.length) return null;
    const M = this.model(GA, GB, ia, ib, W, H);
    const out = [];
    for (let k = 0; k < ts.length; k++) {
      out.push(this.frame(M, ts[k], W, H));
      if (onStep && onStep(k + 1, out[k]) === false) break;
      await Tween.breathe();
    }
    return out;
  },

  /* ---------- 1. trace ---------- */
  trace(im) {
    const { d, w, h } = im, N = w * h;
    let top = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > top) top = d[i];
    if (!top) return null;
    const thr = Math.max(8, top * 0.35), cols = this.colours(d, N, thr);
    const G = { nodes: [], edges: [], groups: [], fills: [], fillInk: 0 };
    const masks = cols.map((g) => { const m = new Uint8Array(N); for (let i = 0; i < N; i++) if (g.lab[i] === g.j) m[i] = 1; return m; });
    const dists = masks.map((m) => this.distance(m, w, h));
    const thick = masks.map((m, j) => { let s = 0, c = 0; for (let i = 0; i < N; i++) if (m[i]) { s += dists[j][i]; c++; } return c ? s / c : 0; });
    for (const g of cols) {
      const mask = masks[g.j], D = dists[g.j];
      // a colour filled in between lines (the bucket): kept as areas, filled again inside the moved lines
      const others = thick.filter((v, j) => j !== g.j);
      if (others.length && thick[g.j] >= 2 && thick[g.j] > 1.5 * Math.min(...others) && this.isFill(g.lab, g.j, w, h)) {
        this.fillParts(mask, D, im, G);
        continue;
      }
      const alphas = [], before = G.edges.length;
      this.graph(this.thin(mask, w, h), D, im, G.groups.length, G, alphas);
      if (G.edges.length - before > this.MAX_EDGES) return null;
      alphas.sort((a, b) => a - b);
      G.groups.push({ c: g.c, a: alphas.length ? alphas[alphas.length >> 1] / 255 : 1 });
    }
    this.prune(G);
    // what is left: degrees, dots (ink too small to have a line), size and middle
    G.deg = new Int32Array(G.nodes.length);
    for (const e of G.edges) { G.deg[e.a]++; G.deg[e.b]++; }
    G.nodes.forEach((n, i) => {
      if (!n.gone && !G.deg[i] && n.lone) G.edges.push({ a: i, b: i, g: n.g, dot: true, len: 0, pts: [[n.x, n.y, Math.max(1, n.r), ...n.c]] });
    });
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sx = 0, sy = 0, sw = 0;
    for (const e of G.edges) for (const p of e.pts) {
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
      sx += p[0] * p[2]; sy += p[1] * p[2]; sw += p[2];
    }
    G.size = Math.max(20, Math.hypot(x1 - x0, y1 - y0));
    G.cen = sw ? [sx / sw, sy / sw] : [0, 0];
    G.bbox = [x0, y0, x1, y1];
    return G;
  },
  /* Ink split into a few colour groups (lines and each fill colour). [{ c, j, lab }] sharing one label array. */
  colours(d, N, thr) {
    const buckets = new Map();
    let total = 0;
    for (let i = 0; i < N; i++) {
      if (d[i * 4 + 3] <= thr) continue;
      const k = (d[i * 4] >> 4) << 8 | (d[i * 4 + 1] >> 4) << 4 | d[i * 4 + 2] >> 4;
      buckets.set(k, (buckets.get(k) || 0) + 1); total++;
    }
    const cl = [];
    for (const [k, n] of [...buckets].sort((a, b) => b[1] - a[1])) {
      const c = [((k >> 8) & 15) * 17, ((k >> 4) & 15) * 17, (k & 15) * 17];
      let best = null, bd = 80;
      for (const g of cl) { const dd = Math.hypot(g.c[0] - c[0], g.c[1] - c[1], g.c[2] - c[2]); if (dd < bd) { bd = dd; best = g; } }
      if (best) best.n += n; else cl.push({ c, n });
    }
    cl.sort((a, b) => b.n - a.n);
    const keep = cl.filter((g, i) => i === 0 || (g.n >= total * 0.03 && i < 6)), lab = new Int8Array(N).fill(-1);
    for (let i = 0; i < N; i++) {
      if (d[i * 4 + 3] <= thr) continue;
      let best = 0, bd = Infinity;
      for (let j = 0; j < keep.length; j++) {
        const c = keep[j].c, dd = (d[i * 4] - c[0]) ** 2 + (d[i * 4 + 1] - c[1]) ** 2 + (d[i * 4 + 2] - c[2]) ** 2;
        if (dd < bd) { bd = dd; best = j; }
      }
      lab[i] = best;
    }
    return keep.map((g, j) => ({ c: g.c, j, lab }));
  },
  /* Is this colour mostly hemmed in by other ink (a bucket fill inside lines)? */
  isFill(lab, j, w, h) {
    let edge = 0, touch = 0;
    for (let i = 0; i < lab.length; i++) {
      if (lab[i] !== j) continue;
      const x = i % w, y = (i - x) / w;
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1 && lab[i - 1] === j && lab[i + 1] === j && lab[i - w] === j && lab[i + w] === j) continue;
      edge++;
      let hit = false;
      for (let dy = -2; dy <= 2 && !hit; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const l = lab[yy * w + xx];
        if (l >= 0 && l !== j) { hit = true; break; }
      }
      if (hit) touch++;
    }
    return edge > 0 && touch / edge >= 0.6;
  },
  /* The separate areas of a fill colour: { seed (deepest point), area, colour, alpha, tex (its own pixels) }. */
  fillParts(mask, D, im, G) {
    const { d, w, h } = im, seen = new Uint8Array(w * h);
    for (let s = 0; s < mask.length; s++) {
      if (!mask[s] || seen[s]) continue;
      const list = [s], stack = [s];
      seen[s] = 1;
      while (stack.length) {
        const i = stack.pop(), x = i % w;
        for (const q of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (q >= 0 && q < mask.length && mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); list.push(q); }
      }
      let a = 0;
      for (const i of list) a += d[i * 4 + 3] / 255;
      G.fillInk += a;
      if (list.length < 12) continue;
      let best = list[0], x0 = w, y0 = h, x1 = 0, y1 = 0, cr = 0, cg = 0, cb = 0, ca = 0;
      for (const i of list) {
        if (D[i] > D[best]) best = i;
        const x = i % w, y = (i - x) / w;
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        cr += d[i * 4]; cg += d[i * 4 + 1]; cb += d[i * 4 + 2]; ca += d[i * 4 + 3];
      }
      const n = list.length, tw = x1 - x0 + 1, th = y1 - y0 + 1, tex = createCanvas(tw, th), tx = tex.getContext('2d'), img = tx.createImageData(tw, th);
      for (const i of list) { const x = i % w, y = (i - x) / w, o = ((y - y0) * tw + x - x0) * 4; for (let q = 0; q < 4; q++) img.data[o + q] = d[i * 4 + q]; }
      tx.putImageData(img, 0, 0);
      const bx = best % w, by = (best - bx) / w;
      G.fills.push({ seed: [bx + im.x + 0.5, by + im.y + 0.5], area: n, r: D[best], c: [cr / n, cg / n, cb / n], a: ca / n / 255,
        tex, tx: x0 + im.x, ty: y0 + im.y });
    }
  },
  /* How far each inked pixel is from the edge of the ink (chamfer 3-4, in pixels). */
  distance(mask, w, h) {
    const D = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      D[i] = Math.min(x > 0 ? D[i - 1] + 3 : 3, y > 0 ? D[i - w] + 3 : 3,
        x > 0 && y > 0 ? D[i - w - 1] + 4 : 4, x < w - 1 && y > 0 ? D[i - w + 1] + 4 : 4);
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!mask[i]) continue;
      D[i] = Math.min(D[i], x < w - 1 ? D[i + 1] + 3 : 3, y < h - 1 ? D[i + w] + 3 : 3,
        x < w - 1 && y < h - 1 ? D[i + w + 1] + 4 : 4, x > 0 && y < h - 1 ? D[i + w - 1] + 4 : 4);
    }
    for (let i = 0; i < D.length; i++) D[i] /= 3;
    return D;
  },
  /* Thin the ink to one-pixel centre lines (Guo-Hall: unlike Zhang-Suen it never wipes out a diagonal line that is
     exactly two pixels thick). */
  thin(mask, w, h) {
    const S = Uint8Array.from(mask);
    let pts = [];
    for (let i = 0; i < S.length; i++) if (S[i]) pts.push(i);
    const g = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? S[y * w + x] : 0);
    for (let changed = true; changed;) {
      changed = false;
      for (let step = 0; step < 2; step++) {
        const del = [];
        for (const i of pts) {
          if (!S[i]) continue;
          const x = i % w, y = (i - x) / w;
          const p2 = g(x, y - 1), p3 = g(x + 1, y - 1), p4 = g(x + 1, y), p5 = g(x + 1, y + 1), p6 = g(x, y + 1), p7 = g(x - 1, y + 1), p8 = g(x - 1, y), p9 = g(x - 1, y - 1);
          const C = (!p2 && (p3 || p4) ? 1 : 0) + (!p4 && (p5 || p6) ? 1 : 0) + (!p6 && (p7 || p8) ? 1 : 0) + (!p8 && (p9 || p2) ? 1 : 0);
          if (C !== 1) continue;
          const N1 = (p9 || p2) + (p3 || p4) + (p5 || p6) + (p7 || p8), N2 = (p2 || p3) + (p4 || p5) + (p6 || p7) + (p8 || p9), N = Math.min(N1, N2);
          if (N < 2 || N > 3) continue;
          const m = step === 0 ? (p6 || p7 || !p9) && p8 : (p2 || p3 || !p5) && p4;
          if (m) continue;
          del.push(i);
        }
        for (const i of del) S[i] = 0;
        if (del.length) changed = true;
      }
      pts = pts.filter((i) => S[i]);
    }
    return S;
  },
  /* Centre-line neighbours of pixel i. A corner neighbour counts only when both pixels beside it are empty, so a
     staircase is a plain line, not a little triangle. */
  nbrs(S, w, h, i, out) {
    out.length = 0;
    const x = i % w, y = (i - x) / w;
    const at = (dx, dy) => { const xx = x + dx, yy = y + dy; return xx >= 0 && yy >= 0 && xx < w && yy < h && S[yy * w + xx] ? yy * w + xx : -1; };
    const n = at(0, -1), e = at(1, 0), s = at(0, 1), wv = at(-1, 0);
    for (const q of [n, e, s, wv]) if (q >= 0) out.push(q);
    if (n < 0 && e < 0) { const q = at(1, -1); if (q >= 0) out.push(q); }
    if (s < 0 && e < 0) { const q = at(1, 1); if (q >= 0) out.push(q); }
    if (s < 0 && wv < 0) { const q = at(-1, 1); if (q >= 0) out.push(q); }
    if (n < 0 && wv < 0) { const q = at(-1, -1); if (q >= 0) out.push(q); }
    return out;
  },
  /* Joints, ends and the lines between them, added to G. Points are [x, y, half-thickness, r, g, b]. */
  graph(S, D, im, gi, G, alphas) {
    const { d, w, h } = im, N = w * h, px = [], tmp = [], tmp2 = [];
    for (let i = 0; i < N; i++) if (S[i]) px.push(i);
    const deg = new Uint8Array(N);
    for (const i of px) deg[i] = this.nbrs(S, w, h, i, tmp).length;
    const pt = (i) => { const x = i % w; return [x + im.x + 0.5, (i - x) / w + im.y + 0.5, D[i], d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]; };
    const nodeOf = new Int32Array(N).fill(-1), base = G.nodes.length;
    const addNode = (members) => {
      let sx = 0, sy = 0, r = 0;
      for (const q of members) { sx += q % w; sy += (q - q % w) / w; r = Math.max(r, D[q]); }
      G.nodes.push({ x: sx / members.length + im.x + 0.5, y: sy / members.length + im.y + 0.5, r, g: gi, c: pt(members[0]).slice(3), lone: false });
      return G.nodes.length - 1;
    };
    for (const i of px) {
      alphas.push(d[i * 4 + 3]);
      if (deg[i] === 2 || nodeOf[i] >= 0) continue;
      const members = [i], stack = [i];
      nodeOf[i] = -2;
      while (stack.length) {
        const q = stack.pop();
        for (const r of this.nbrs(S, w, h, q, [])) if (deg[r] !== 2 && nodeOf[r] === -1) { nodeOf[r] = -2; stack.push(r); members.push(r); }
      }
      const id = addNode(members);
      for (const q of members) nodeOf[q] = id;
      if (members.every((q) => deg[q] === 0) || members.length > 1 && members.every((q) => this.nbrs(S, w, h, q, tmp).every((r) => nodeOf[r] === id))) G.nodes[id].lone = true;
    }
    const seen = new Uint8Array(N), pairs = new Set();
    const finish = (a, b, path) => {
      const raw = path.map(pt);
      raw[0][0] = G.nodes[a].x; raw[0][1] = G.nodes[a].y;
      if (b >= 0) { raw[raw.length - 1][0] = G.nodes[b].x; raw[raw.length - 1][1] = G.nodes[b].y; }
      if (raw.length > 2) { raw[0][2] = raw[1][2]; raw[raw.length - 1][2] = raw[raw.length - 2][2]; }
      const pts = this.smooth(raw), e = { a, b: b < 0 ? a : b, g: gi, pts };
      e.len = this.length(pts);
      G.edges.push(e);
    };
    const walk = (a, prev, cur) => {
      const path = [prev, cur];
      for (;;) {
        if (nodeOf[cur] >= 0) return finish(a, nodeOf[cur], path);
        seen[cur] = 1;
        let next = -1;
        for (const r of this.nbrs(S, w, h, cur, tmp2)) if (r !== prev && !(seen[r] && nodeOf[r] < 0)) { next = r; break; }
        if (next < 0) return finish(a, -1, path);
        path.push(next); prev = cur; cur = next;
      }
    };
    for (const i of px) {
      if (nodeOf[i] < 0) continue;
      for (const q of this.nbrs(S, w, h, i, [])) {
        if (nodeOf[q] >= 0) {
          if (nodeOf[q] === nodeOf[i]) continue;
          const key = Math.min(nodeOf[q], nodeOf[i]) + ',' + Math.max(nodeOf[q], nodeOf[i]);
          if (!pairs.has(key)) { pairs.add(key); finish(nodeOf[i], nodeOf[q], [i, q]); }
        } else if (!seen[q]) walk(nodeOf[i], i, q);
      }
    }
    // closed lines with no joint (a circle): one point of it becomes its joint
    for (const i of px) {
      if (deg[i] !== 2 || seen[i] || nodeOf[i] >= 0) continue;
      const id = addNode([i]);
      nodeOf[i] = id;
      const nb = this.nbrs(S, w, h, i, []);
      walk(id, i, nb[0]);
    }
    return base;
  },
  smooth(raw) {
    const n = raw.length;
    if (n < 3) return raw.map((p) => p.slice());
    const sm = raw.map((p, i) => {
      if (i === 0 || i === n - 1) return p.slice();
      let sx = 0, sy = 0, c = 0, sr = 0, cr = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) { sx += raw[j][0]; sy += raw[j][1]; c++; }
      for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) { sr += raw[j][2]; cr++; }
      return [sx / c, sy / c, sr / cr, p[3], p[4], p[5]];
    });
    return this.resampleStep(sm, 2);
  },
  length(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; },
  /* Points every `step` along the line (the ends kept). */
  resampleStep(pts, step) {
    const len = this.length(pts);
    return this.resampleN(pts, Math.max(2, Math.round(len / step) + 1));
  },
  /* n points evenly along the line (by length), each value blended between its neighbours. */
  resampleN(pts, n) {
    if (pts.length === 1 || n === 1) return Array.from({ length: n }, () => pts[0].slice());
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const L = cum[cum.length - 1], out = [];
    let j = 0;
    for (let k = 0; k < n; k++) {
      const s = L * k / (n - 1);
      while (j < pts.length - 2 && cum[j + 1] < s) j++;
      const span = cum[j + 1] - cum[j], f = span > 1e-9 ? clamp((s - cum[j]) / span, 0, 1) : 0;
      out.push(pts[j].map((v, q) => v + (pts[j + 1][q] - v) * f));
    }
    return out;
  },
  /* Tidy the graph: little spurs that thinning leaves at corners go, joints closer than a line's width become one,
     and a joint left with just two lines joins them into one line. */
  prune(G) {
    const { nodes } = G;
    let edges = G.edges;
    const degree = () => { const dg = new Int32Array(nodes.length); for (const e of edges) if (!e.dead) { dg[e.a]++; dg[e.b]++; } return dg; };
    const moveEnds = (id) => {
      const n = nodes[id];
      for (const f of edges) if (!f.dead) {
        if (f.a === id) { f.pts[0][0] = n.x; f.pts[0][1] = n.y; }
        if (f.b === id) { const p = f.pts[f.pts.length - 1]; p[0] = n.x; p[1] = n.y; }
      }
    };
    for (let pass = 0; pass < 8; pass++) {
      let changed = false, dg = degree();
      for (const e of edges) {
        if (e.dead || e.a === e.b) continue;
        const ja = dg[e.a] >= 3, jb = dg[e.b] >= 3;
        if ((dg[e.a] === 1 && jb) || (dg[e.b] === 1 && ja)) {
          const j = ja ? e.a : e.b;
          if (e.len < Math.max(3, 1.6 * nodes[j].r)) { e.dead = true; dg[e.a]--; dg[e.b]--; changed = true; }
        }
      }
      for (const e of edges) {
        if (e.dead || e.a !== e.b || dg[e.a] <= 2) continue;
        if (e.len < 2 * Math.PI * Math.max(1, nodes[e.a].r) + 4) { e.dead = true; dg[e.a] -= 2; changed = true; }
      }
      for (const e of edges) {
        if (e.dead || e.a === e.b || dg[e.a] < 3 || dg[e.b] < 3) continue;
        if (e.len >= Math.max(3, 1.2 * Math.max(nodes[e.a].r, nodes[e.b].r))) continue;
        const keep = e.a, gone = e.b, A = nodes[keep], B = nodes[gone];
        A.x = (A.x + B.x) / 2; A.y = (A.y + B.y) / 2; A.r = Math.max(A.r, B.r);
        e.dead = true; B.gone = true;
        for (const f of edges) if (!f.dead) { if (f.a === gone) f.a = keep; if (f.b === gone) f.b = keep; }
        moveEnds(keep);
        changed = true;
        dg = degree();
      }
      dg = degree();
      for (let ni = 0; ni < nodes.length; ni++) {
        if (dg[ni] !== 2 || nodes[ni].gone) continue;
        const at = edges.filter((e) => !e.dead && (e.a === ni || e.b === ni));
        if (at.length !== 2) continue;
        const [e1, e2] = at;
        const p1 = e1.b === ni ? e1.pts : e1.pts.slice().reverse(), o1 = e1.b === ni ? e1.a : e1.b;
        const p2 = e2.a === ni ? e2.pts : e2.pts.slice().reverse(), o2 = e2.a === ni ? e2.b : e2.a;
        const ne = { a: o1, b: o2, g: e1.g, pts: p1.concat(p2.slice(1)) };
        ne.len = this.length(ne.pts);
        e1.dead = e2.dead = true; nodes[ni].gone = true;
        edges.push(ne);
        changed = true;
        dg = degree();
      }
      edges = edges.filter((e) => !e.dead);
      if (!changed) break;
    }
    G.edges = edges.filter((e) => e.len > 0 || e.pts.length === 1);
  },

  /* ---------- 2. match ---------- */
  /* What a line (one edge, or two going straight on through a joint) looks like for matching. */
  cand(G, edges, rev, closedPath = false) {
    const parts = edges.map((e, i) => (rev[i] ? e.pts.slice().reverse() : e.pts));
    let pts = parts[0];
    const mids = [];
    for (let i = 1; i < parts.length; i++) {
      const prevLen = this.length(pts);
      mids.push({ id: rev[i] ? edges[i].b : edges[i].a, at: prevLen });
      pts = pts.concat(parts[i].slice(1));
    }
    const first = edges[0], last = edges[edges.length - 1];
    const a = rev[0] ? first.b : first.a, b = rev[rev.length - 1] ? last.a : last.b;
    const len = this.length(pts), n = pts.length;
    for (const m of mids) m.u = m.at / Math.max(1e-6, len);
    let r = 0, cr = 0, cg = 0, cb = 0, mx = 0, my = 0, area = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      r += p[2]; cr += p[3]; cg += p[4]; cb += p[5]; mx += p[0]; my += p[1];
      const q = pts[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1];
    }
    const type = (id, closed) => (G.deg[id] >= 3 || (closed && G.deg[id] > 2) ? 'joint' : G.deg[id] === 1 ? 'end' : 'free');
    const closed = closedPath || (edges.length === 1 && first.a === first.b && !first.dot);
    const half = this.resampleN(pts, 3)[1];
    return {
      G, edges, rev, pts, a, b, len, mids,
      dot: !!first.dot, closed, g: first.g, r: r / n, col: [cr / n, cg / n, cb / n], cen: [mx / n, my / n], area: Math.abs(area / 2),
      ends: [pts[0], pts[n - 1]], type: [type(a, closed), type(b, closed)], half,
      straight: len > 1e-6 ? Math.hypot(pts[n - 1][0] - pts[0][0], pts[n - 1][1] - pts[0][1]) / len : 1,
      chord: Math.atan2(pts[n - 1][1] - pts[0][1], pts[n - 1][0] - pts[0][0]),
    };
  },
  /* Every line, and every path of up to 8 lines that goes straight on through joints (a line crossed by another, an
     arm drawn along the body for a bit, a circle that something crosses), open or closed. */
  cands(G) {
    const out = G.edges.map((e) => this.cand(G, [e], [false]));
    G.edges.forEach((e, i) => { e.id = i; });
    const leave = (e, fromB) => { // direction a line leaves its joint, a little way in
      const pts = fromB ? e.pts.slice().reverse() : e.pts, k = Math.min(pts.length - 1, 4);
      const dx = pts[k][0] - pts[0][0], dy = pts[k][1] - pts[0][1], l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    };
    // going on straight: within 40 degrees (65 when a piece is too short to tell its direction well). Closed loops
    // (a head the arm runs along) may turn up to 75 degrees at their joints.
    const lim = (deg) => -Math.cos(deg * Math.PI / 180);
    const turn = (e1, fromB1, e2, fromB2) => { const d1 = leave(e1, fromB1), d2 = leave(e2, fromB2); return d1[0] * d2[0] + d1[1] * d2[1]; };
    const straight = (e1, fromB1, e2, fromB2) => turn(e1, fromB1, e2, fromB2) <= lim(Math.min(e1.len, e2.len) < 14 ? 65 : 40);
    const roundish = (e1, fromB1, e2, fromB2) => turn(e1, fromB1, e2, fromB2) <= lim(75);
    const at = new Map();
    for (const e of G.edges) {
      if (e.dot || e.a === e.b) continue;
      if (!at.has(e.a)) at.set(e.a, []); if (!at.has(e.b)) at.set(e.b, []);
      at.get(e.a).push({ e, fromB: false }); at.get(e.b).push({ e, fromB: true });
    }
    // busy drawings: shorter paths, fewer of them, so matching stays quick
    const keys = new Set(), busy = G.edges.length > 120, maxLen = busy ? 3 : 8, cap = busy ? 1200 : 4000;
    const add = (path, closed) => {
      const key = (closed ? 'c' : 'o') + path.map((p) => p.e.id).sort((x, y) => x - y).join(',');
      if (keys.has(key) || keys.size > cap) return;
      keys.add(key);
      out.push(this.cand(G, path.map((p) => p.e), path.map((p) => p.rev), closed));
    };
    const grow = (path, bent) => {
      const first = path[0], last = path[path.length - 1];
      const start = first.rev ? first.e.b : first.e.a, node = last.rev ? last.e.a : last.e.b;
      if (path.length > 1) {
        if (node === start) { if (roundish(last.e, !last.rev, first.e, first.rev)) add(path, true); return; }
        if (!bent) add(path, false);
      }
      if (path.length >= maxLen || G.deg[node] < 3) return;
      for (const nb of at.get(node) || []) {
        if (path.some((p) => p.e === nb.e)) continue;
        const ok = straight(last.e, !last.rev, nb.e, nb.fromB);
        if (ok || roundish(last.e, !last.rev, nb.e, nb.fromB)) grow([...path, { e: nb.e, rev: nb.fromB }], bent || !ok);
      }
    };
    for (const e of G.edges) if (!e.dot && e.a !== e.b) { grow([{ e, rev: false }], false); grow([{ e, rev: true }], false); }
    return out;
  },
  /* What joining pieces through joints costs: little for tiny pieces (thinning leaves those where lines cross or
     overlap), more for real lines, so a single line is preferred when the two drawings are built alike. */
  joins(c) { let s = 0; for (let i = 1; i < c.edges.length; i++) s += c.edges[i].len < 14 || c.edges[i - 1].len < 14 ? 0.02 : 0.12; return s; },
  /* The direction a line leaves its start (k = 0) or end (k = 1), measured about 16 px in. */
  leaveAng(c, k) {
    const P = c.pts, n = P.length, j = Math.min(n - 1, 8), p = k ? P[n - 1] : P[0], q = k ? P[n - 1 - j] : P[j];
    return Math.atan2(q[1] - p[1], q[0] - p[0]);
  },
  wrap(v) { v = (v + Math.PI) % (2 * Math.PI); if (v < 0) v += 2 * Math.PI; return v - Math.PI; },
  cost(a, b, flip, sh, L) {
    const col = Math.hypot(a.col[0] - b.col[0], a.col[1] - b.col[1], a.col[2] - b.col[2]) / 441 * 1.5;
    const dist = (p, q) => Math.hypot(p[0] - q[0] + sh[0], p[1] - q[1] + sh[1]) / L;
    const wid = Math.abs(a.r - b.r) / Math.max(a.r, b.r, 1) * 0.4;
    if (a.dot || b.dot) return a.dot !== b.dot ? Infinity : dist(a.ends[0], b.ends[0]) * 1.5 + wid + col;
    if (a.closed !== b.closed) return Infinity;
    const len = Math.abs(a.len - b.len) / Math.max(a.len, b.len, 1) * 0.9;
    if (a.closed) {
      const sa = Math.sqrt(a.area), sb = Math.sqrt(b.area);
      return dist(a.cen, b.cen) * 1.4 + len + Math.abs(sa - sb) / Math.max(sa, sb, 1) * 0.5 + wid + col;
    }
    const be = flip ? [b.ends[1], b.ends[0]] : b.ends, bt = flip ? [b.type[1], b.type[0]] : b.type;
    let ends = 0;
    for (let k = 0; k < 2; k++) {
      const w = a.type[k] === 'joint' && bt[k] === 'joint' ? 1.2 : a.type[k] === 'end' && bt[k] === 'end' ? 0.45 : 0.8;
      ends += dist(a.ends[k], be[k]) * w + (a.type[k] !== bt[k] ? 0.25 : 0);
    }
    const dir = Math.abs(this.wrap(a.chord - (flip ? b.chord + Math.PI : b.chord))) / Math.PI * 0.35 * Math.min(a.straight, b.straight);
    return ends / 2 + len + dir + dist(a.half, b.half) * 0.3 + Math.abs(a.straight - b.straight) * 0.4 + wid + col;
  },
  /* Pairs, surest first. Each pick ties its ends' joints together, and later picks that agree with those joints
     cost less (and ones that don't, more), so the matching follows the figure's build: legs found → the hip is
     known → the line ending at the hip in both drawings is the body. A pair must be mostly new ink on both sides,
     but a short bit can belong to two lines (an arm drawn along the neck). */
  match(GA, GB, sh, L, prior) {
    const CA = this.cands(GA), CB = this.cands(GB), all = [];
    // second round: how much the figure turned at each joint (averaged over every line the first round paired
    // there, so a wrong pair or two can't decide it); a line that turns about as much as its joint does fits best.
    // So when the whole body tips over, each leg still finds its own partner.
    const rot = new Map();
    if (prior) {
      const acc = new Map();
      for (const m of prior.pairs) {
        if (m.a.closed || m.a.dot) continue;
        for (let k = 0; k < 2; k++) {
          const key = (k ? m.a.b : m.a.a) + '>' + m.eb[k], d = this.wrap(this.leaveAng(m.b, m.flip ? 1 - k : k) - this.leaveAng(m.a, k));
          const v = acc.get(key) || [0, 0];
          v[0] += Math.sin(d) * m.a.len; v[1] += Math.cos(d) * m.a.len;
          acc.set(key, v);
        }
      }
      for (const [key, v] of acc) rot.set(key, Math.atan2(v[0], v[1]));
    }
    const rel = (a, b, flip) => {
      let c = 0;
      if (a.closed || a.dot) return 0;
      for (let k = 0; k < 2; k++) {
        const nb = flip ? (k ? b.a : b.b) : (k ? b.b : b.a), r = rot.get((k ? a.b : a.a) + '>' + nb);
        if (r == null) continue;
        const d = this.wrap(this.leaveAng(b, flip ? 1 - k : k) - this.leaveAng(a, k));
        c += Math.abs(this.wrap(d - r)) / Math.PI * 0.6;
      }
      return c;
    };
    for (const a of CA) {
      const opts = [];
      for (const b of CB) for (const flip of a.closed || a.dot ? [false] : [false, true]) {
        const c = this.cost(a, b, flip, sh, L) + this.joins(a) + this.joins(b);
        if (c < 1.5) opts.push({ a, b, flip, c0: c, r: prior ? rel(a, b, flip) : 0, ea: [a.a, a.b], eb: flip ? [b.b, b.a] : [b.a, b.b] });
      }
      // the turn only tells options apart: the best-fitting one adds nothing (an arm may swing right round)
      const rmin = opts.reduce((m, o) => Math.min(m, o.r), Infinity);
      for (const o of opts) o.c0 += o.r - rmin;
      opts.sort((x, y) => x.c0 - y.c0);
      all.push(...opts.slice(0, 30));
    }
    const usedA = new Set(), usedB = new Set(), pairs = [], map = new Map(), back = new Map();
    const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < Math.max(12, 0.1 * L);
    const fresh = (c, used) => { let n = 0; for (const e of c.edges) if (!used.has(e)) n += e.len + 1; return n / (c.len + c.edges.length); };
    for (;;) {
      let best = null;
      for (const m of all) {
        if (m.taken || fresh(m.a, usedA) < 0.65 || fresh(m.b, usedB) < 0.65) continue;
        let c = m.c0;
        for (let k = 0; k < 2; k++) {
          const ma = map.get(m.ea[k]), mb = back.get(m.eb[k]);
          if (ma === m.eb[k]) c -= 0.25;
          // a joint that is really the same place (where overlapping lines part, the joint can shift a little)
          else if ((ma != null && !near(GB.nodes[ma], GB.nodes[m.eb[k]])) || (mb != null && !near(GA.nodes[mb], GA.nodes[m.ea[k]]))) c += 0.3;
        }
        if (c < 1.15 && (!best || c < best.c)) { best = m; m.c = c; }
      }
      if (!best) break;
      best.taken = true;
      best.a.edges.forEach((e) => usedA.add(e)); best.b.edges.forEach((e) => usedB.add(e));
      for (let k = 0; k < 2; k++) if (!map.has(best.ea[k]) && !back.has(best.eb[k])) { map.set(best.ea[k], best.eb[k]); back.set(best.eb[k], best.ea[k]); }
      pairs.push(best);
    }
    let score = 0, tot = 0;
    for (const m of pairs) score += m.c * (m.a.len + m.b.len + 2);
    for (const e of GA.edges) { tot += e.len + 2; if (!usedA.has(e)) score += 1.3 * (e.len + 2); }
    for (const e of GB.edges) { tot += e.len + 2; if (!usedB.has(e)) score += 1.3 * (e.len + 2); }
    return { pairs, usedA, usedB, sh, score: score / Math.max(1, tot) };
  },

  /* ---------- 3. the puppet ---------- */
  model(GA, GB, ia, ib, W, H) {
    const L = Math.max(GA.size, GB.size), shiftC = [GB.cen[0] - GA.cen[0], GB.cen[1] - GA.cen[1]];
    let best = null;
    for (const sh of [[0, 0], shiftC]) { const m = this.match(GA, GB, sh, L); if (!best || m.score < best.score) best = m; }
    best = this.match(GA, GB, best.sh, L, best);
    const units = [];
    for (const m of best.pairs) units.push(this.unit(m.a, m.b, m.flip));
    for (const e of GA.edges) if (!best.usedA.has(e)) units.push(this.unit(this.cand(GA, [e], [false]), null));
    for (const e of GB.edges) if (!best.usedB.has(e)) units.push(this.unit(null, this.cand(GB, [e], [false])));
    units.forEach((u, i) => { u.i = i; });
    // which joint of drawing 1 is which joint of drawing 2
    const votes = new Map();
    for (const u of units) {
      if (u.vis !== 2) continue;
      for (const qa of u.nodesA) for (const qb of u.nodesB) {
        if (qa.k !== qb.k || (qa.mid || qb.mid)) continue;
        const m = votes.get(qa.id) || new Map();
        m.set(qb.id, (m.get(qb.id) || 0) + u.n);
        votes.set(qa.id, m);
      }
    }
    const toB = new Map(), toA = new Map(), backVotes = new Map();
    for (const [a, m] of votes) {
      let bb = -1, bv = -1;
      for (const [b, v] of m) if (v > bv) { bv = v; bb = b; }
      toB.set(a, bb);
      if (!backVotes.has(bb) || backVotes.get(bb) < bv) { backVotes.set(bb, bv); toA.set(bb, a); }
    }
    // figures: lines of drawing 1 joined at joints
    const at = new Map(), parent = new Map();
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const u of units) {
      if (u.vis === 1) continue;
      for (const q of u.nodesA) {
        if (!at.has(q.id)) at.set(q.id, []);
        if (!at.get(q.id).includes(u)) at.get(q.id).push(u);
        if (!parent.has(q.id)) parent.set(q.id, q.id);
      }
      for (const q of u.nodesA) parent.set(find(q.id), find(u.nodesA[0].id));
    }
    const comps = new Map();
    for (const u of units) {
      if (u.vis === 1) continue;
      const r = find(u.nodesA[0].id);
      if (!comps.has(r)) comps.set(r, { units: [], nodes: new Set(), len: 0 });
      const c = comps.get(r);
      c.units.push(u); c.len += Math.max(1, u.lenA);
      for (const q of u.nodesA) c.nodes.add(q.id);
    }
    const list = [...comps.values()].sort((a, b) => b.len - a.len);
    const posA = (id) => [GA.nodes[id].x, GA.nodes[id].y];
    const posB = (id) => (toB.has(id) ? [GB.nodes[toB.get(id)].x, GB.nodes[toB.get(id)].y] : null);
    for (const c of list) {
      let sx = 0, sy = 0, cnt = 0;
      for (const u of c.units) for (const p of u.A) { sx += p[0]; sy += p[1]; cnt++; }
      c.cen = [sx / cnt, sy / cnt];
      let root = -1, rd = -1, rdist = Infinity;
      for (const id of c.nodes) {
        const dg = GA.deg[id], dd = Math.hypot(GA.nodes[id].x - c.cen[0], GA.nodes[id].y - c.cen[1]);
        if (dg > rd || (dg === rd && dd < rdist)) { root = id; rd = dg; rdist = dd; }
      }
      c.root = root;
      c.rootA = posA(root);
      c.rootB = posB(root) || [c.rootA[0] + best.sh[0], c.rootA[1] + best.sh[1]];
    }
    // small separate bits ride along with the nearest bigger figure (eyes in a head that tips over)
    for (let i = 1; i < list.length; i++) {
      const c = list[i];
      let bestP = null, bd = Infinity, bu = null, bn = -1, bnd = Infinity;
      for (let j = 0; j < i; j++) {
        const P = list[j];
        if (c.len > P.len * 0.4) continue;
        for (const u of P.units) for (const p of u.A) {
          const dd = Math.hypot(p[0] - c.cen[0], p[1] - c.cen[1]);
          if (dd < bd) { bd = dd; bestP = P; bu = u; }
        }
      }
      if (!bestP || bd > 0.25 * L) continue;
      for (const id of bestP.nodes) {
        const dd = Math.hypot(GA.nodes[id].x - c.rootA[0], GA.nodes[id].y - c.rootA[1]);
        if (dd < bnd) { bnd = dd; bn = id; }
      }
      const pa = posA(bn), pb = posB(bn) || [pa[0] + best.sh[0], pa[1] + best.sh[1]], phi = bu.vis === 2 ? bu.turn : 0;
      const oB = [c.rootB[0] - pb[0], c.rootB[1] - pb[1]], co = Math.cos(-phi), si = Math.sin(-phi);
      c.rider = { node: bn, phi, oA: [c.rootA[0] - pa[0], c.rootA[1] - pa[1]], oB: [co * oB[0] - si * oB[1], si * oB[0] + co * oB[1]] };
    }
    const M = { units, at, comps: list, toA, toB, sh: best.sh, GA, GB, wA: 1, wB: 1, bOnly: units.filter((u) => u.vis === 1) };
    // groups (colours), drawn thickest first (fills under lines)
    const groups = new Map();
    for (const u of units) {
      const key = (u.vis === 1 ? 'B' : 'A') + u.g;
      if (!groups.has(key)) groups.set(key, { key, a: (u.vis === 1 ? GB : GA).groups[u.g].a, r: 0, n: 0 });
      const g = groups.get(key);
      g.r += u.rA * u.n; g.n += u.n;
      u.key = key;
    }
    M.order = [...groups.values()].sort((a, b) => b.r / b.n - a.r / a.n);
    // line thickness: draw both ends and match how much ink the real drawings' lines have
    const ink = (im, G) => { let s = 0; for (let i = 3; i < im.d.length; i += 4) s += im.d[i]; return s / 255 - G.fillInk; };
    const drawn = (t) => { const c = this.lines(M, this.layout(M, t), t, W, H); const b = trimBounds(c); if (!b) return 0; const dd = c.getContext('2d').getImageData(b.x, b.y, b.w, b.h).data; let s = 0; for (let i = 3; i < dd.length; i += 4) s += dd[i]; return s / 255; };
    const inkA = ink(ia, GA), inkB = ink(ib, GB);
    for (let pass = 0; pass < 2; pass++) {
      const ra = drawn(0), rb = drawn(1);
      if (ra > 0) M.wA = clamp(M.wA * inkA / ra, 0.4, 2.5);
      if (rb > 0) M.wB = clamp(M.wB * inkB / rb, 0.4, 2.5);
    }
    this.fillModel(M, GA, GB, L);
    return M;
  },
  /* Fills (bucket colour): each one's deepest point is tied to the lines nearest it, so it moves with them; it is
     paired with the fill of drawing 2 that it lands on. */
  fillModel(M, GA, GB, L) {
    M.fills = [];
    if (!GA.fills.length && !GB.fills.length) return;
    const P1 = this.layout(M, 1), P0 = this.layout(M, 0);
    const A = GA.fills.map((f) => ({ f, att: this.attach(M, f.seed, 'A') })), B = GB.fills.map((f) => ({ f, att: this.attach(M, f.seed, 'B') }));
    const all = [];
    for (const a of A) {
      const p = this.predict(a.att, P1);
      if (!p) continue;
      for (const b of B) {
        const q = this.predict(b.att, P0);
        const c = (Math.hypot(p[0] - b.f.seed[0], p[1] - b.f.seed[1]) + (q ? Math.hypot(q[0] - a.f.seed[0], q[1] - a.f.seed[1]) : 0)) / L +
          Math.abs(Math.sqrt(a.f.area) - Math.sqrt(b.f.area)) / Math.max(Math.sqrt(a.f.area), Math.sqrt(b.f.area)) * 0.6 +
          Math.hypot(a.f.c[0] - b.f.c[0], a.f.c[1] - b.f.c[1], a.f.c[2] - b.f.c[2]) / 441 * 2;
        if (c < 0.9) all.push({ a, b, c });
      }
    }
    all.sort((x, y) => x.c - y.c);
    const ua = new Set(), ub = new Set();
    for (const m of all) { if (ua.has(m.a) || ub.has(m.b)) continue; ua.add(m.a); ub.add(m.b); M.fills.push({ a: m.a, b: m.b }); }
    for (const a of A) if (!ua.has(a)) M.fills.push({ a, b: null });
    for (const b of B) if (!ub.has(b)) M.fills.push({ a: null, b });
  },
  /* Tie a point to the (up to 4) nearest lines: for each, the nearest point on it and the offset across it. */
  attach(M, p, side) {
    const near = [];
    for (const u of M.units) {
      if (side === 'A' ? u.vis === 1 : u.vis === 0) continue;
      const Q = side === 'A' ? u.A : u.B;
      let bk = 0, bd = Infinity;
      for (let k = 0; k < u.n; k++) { const dd = (Q[k][0] - p[0]) ** 2 + (Q[k][1] - p[1]) ** 2; if (dd < bd) { bd = dd; bk = k; } }
      near.push({ u, k: bk, d: Math.sqrt(bd), Q });
    }
    near.sort((a, b) => a.d - b.d);
    return near.slice(0, 4).map(({ u, k, d, Q }) => {
      const ang = this.tangent(Q.map((q) => q[0]), Q.map((q) => q[1]), k), dx = p[0] - Q[k][0], dy = p[1] - Q[k][1], c = Math.cos(-ang), s = Math.sin(-ang);
      return { u, k, o: [c * dx - s * dy, s * dx + c * dy], w: 1 / (d + 4) };
    });
  },
  tangent(x, y, k) {
    const n = x.length;
    if (n < 2) return 0;
    const k1 = Math.max(0, k - 2), k2 = Math.min(n - 1, k + 2);
    return Math.atan2(y[k2] - y[k1], x[k2] - x[k1]);
  },
  predict(att, P) {
    let sx = 0, sy = 0, sw = 0;
    for (const { u, k, o, w } of att) {
      const q = P[u.i];
      if (!q) continue;
      const ang = this.tangent(q.x, q.y, k), c = Math.cos(ang), s = Math.sin(ang);
      sx += (q.x[k] + c * o[0] - s * o[1]) * w; sy += (q.y[k] + s * o[0] + c * o[1]) * w; sw += w;
    }
    return sw ? [sx / sw, sy / sw] : null;
  },
  /* Pour a fill colour in at the seed, stopping at the lines (alpha la), then 1 px under their soft edges. The pixel
     list, or null when it runs out of its lines (a gap) or finds no room. */
  flood(la, W, H, seed, limit, mark) {
    const WALL = 110;
    let sx = Math.floor(seed[0]), sy = Math.floor(seed[1]);
    if (sx < 1 || sy < 1 || sx >= W - 1 || sy >= H - 1) return null;
    if (la[(sy * W + sx) * 4 + 3] >= WALL) {
      let found = false;
      for (let r = 1; r <= 12 && !found; r++) for (let dy = -r; dy <= r && !found; dy++) for (let dx = -r; dx <= r; dx++) {
        const x = sx + dx, y = sy + dy;
        if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || la[(y * W + x) * 4 + 3] >= WALL) continue;
        sx = x; sy = y; found = true; break;
      }
      if (!found) return null;
    }
    const list = [], stack = [sy * W + sx];
    mark[stack[0]] = 1;
    let ok = true;
    while (stack.length) {
      const i = stack.pop();
      list.push(i);
      if (list.length > limit) { ok = false; break; }
      const x = i % W;
      if (x === 0 || x === W - 1 || i < W || i >= W * (H - 1)) { ok = false; break; }
      for (const q of [i - 1, i + 1, i - W, i + W]) if (!mark[q] && la[q * 4 + 3] < WALL) { mark[q] = 1; stack.push(q); }
    }
    if (ok) {
      const edge = [];
      for (const i of list) for (const q of [i - 1, i + 1, i - W, i + W]) if (!mark[q] && la[q * 4 + 3] > 0) { mark[q] = 1; edge.push(q); }
      for (const q of edge) list.push(q);
    }
    for (const i of list) mark[i] = 0;
    for (const i of stack) mark[i] = 0;
    return ok ? list : null;
  },
  /* One line to move: its points in both drawings (same count), its bends and how much it turns. */
  unit(a, b, flip) {
    const src = a || b;
    const pb = b && (flip ? b.pts.slice().reverse() : b.pts);
    const n = src.dot ? 1 : clamp(Math.round(Math.max(a ? a.len : 0, b ? b.len : 0) / 2) + 1, 2, 600);
    let A = a && this.resampleN(a.pts, n), B = pb && this.resampleN(pb, n), remap = null;
    if (A && B && src.closed && n > 3) ({ P: B, remap } = this.alignLoop(A, B));
    if (!A) A = B; if (!B) B = A;
    const ids = (c, fl, rm) => {
      if (!c) return [];
      const out = [{ id: fl ? c.b : c.a, k: 0 }];
      if (n > 1) out.push({ id: fl ? c.a : c.b, k: n - 1 });
      for (const m of c.mids || []) out.push({ id: m.id, k: Math.round((fl ? 1 - m.u : m.u) * (n - 1)), mid: true });
      return rm ? out.map((q) => ({ id: q.id, k: rm(q.k), mid: true })) : out;
    };
    const u = { n, A, B, nodesA: ids(a, false), nodesB: ids(b, flip, remap), vis: a && b ? 2 : a ? 0 : 1, g: src.g, closed: src.closed,
      lenA: a ? a.len : b.len, rA: src.r };
    if (n === 1) return Object.assign(u, { tA: [], lA: [], lB: [], dev: [], turn: 0 });
    const th = (P) => P.slice(0, -1).map((p, k) => Math.atan2(P[k + 1][1] - p[1], P[k + 1][0] - p[0]));
    const ln = (P) => P.slice(0, -1).map((p, k) => Math.hypot(P[k + 1][0] - p[0], P[k + 1][1] - p[1]));
    const tA = th(A), tB = th(B), lA = ln(A), lB = ln(B);
    let sx = 0, sy = 0;
    const dt = tA.map((v, k) => { const d = this.wrap(tB[k] - v), wt = lA[k] + lB[k]; sx += Math.sin(d) * wt; sy += Math.cos(d) * wt; return d; });
    const turn = u.vis === 2 ? Math.atan2(sx, sy) : 0;
    return Object.assign(u, { tA, lA, lB, turn, dev: dt.map((d) => (u.vis === 2 ? this.wrap(d - turn) : 0)) });
  },
  /* A closed line of drawing 2 started at the matching point and going the same way round as drawing 1's.
     { P, remap(old index) = new index }. */
  alignLoop(A, B) {
    const n = A.length, cA = this.mean(A), cB = this.mean(B);
    const score = (P) => { let s = 0; for (let k = 0; k < n; k++) s += (A[k][0] - cA[0] - P[k][0] + cB[0]) ** 2 + (A[k][1] - cA[1] - P[k][1] + cB[1]) ** 2; return s; };
    const ring = B.slice(0, -1), m = ring.length;
    let best = { P: B, dir: 1, o: 0 }, bs = score(B);
    for (const dir of [1, -1]) {
      for (let o = 0; o < m; o += Math.max(1, Math.floor(m / 180))) {
        const P = [];
        for (let k = 0; k < m; k++) P.push(ring[(((dir * k + o) % m) + m) % m]);
        P.push(P[0]);
        const s = score(P);
        if (s < bs) { bs = s; best = { P, dir, o }; }
      }
    }
    const { dir, o } = best;
    return { P: best.P, remap: (j) => ((dir * ((j % m) - o)) % m + m) % m };
  },
  mean(P) { let x = 0, y = 0; for (const p of P) { x += p[0]; y += p[1]; } return [x / P.length, y / P.length]; },
  /* Where every line is at time t: figures laid out from their main joint, line by line. */
  layout(M, t) {
    const pos = new Map(), P = new Array(M.units.length);
    const lerp2 = (p, q) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    for (const c of M.comps) {
      let r;
      if (c.rider && pos.has(c.rider.node)) {
        const pp = pos.get(c.rider.node), ang = c.rider.phi * t, o = lerp2(c.rider.oA, c.rider.oB);
        r = [pp[0] + Math.cos(ang) * o[0] - Math.sin(ang) * o[1], pp[1] + Math.sin(ang) * o[0] + Math.cos(ang) * o[1]];
      } else r = lerp2(c.rootA, c.rootB);
      pos.set(c.root, r);
      const queue = [c.root];
      while (queue.length) {
        const id = queue.shift();
        for (const u of M.at.get(id) || []) {
          if (P[u.i]) continue;
          const anchors = u.nodesA.filter((q) => pos.has(q.id)).map((q) => ({ k: q.k, p: pos.get(q.id) }));
          P[u.i] = this.place(u, anchors, t);
          for (const q of u.nodesA) if (!pos.has(q.id)) { pos.set(q.id, [P[u.i].x[q.k], P[u.i].y[q.k]]); queue.push(q.id); }
        }
      }
    }
    // lines only in drawing 2: hung from a joint they share with the rest, or moved along with the drawing
    for (const u of M.bOnly) {
      const anchors = [];
      for (const q of u.nodesB) { const a = M.toA.get(q.id); if (a != null && pos.has(a)) anchors.push({ k: q.k, p: pos.get(a) }); }
      // a tiny bit with no partner, held by one end only, lands in odd places: leave it out of the in-betweens
      if (u.lenA < 30 && anchors.length < 2 && !u.dot) continue;
      if (!anchors.length) anchors.push({ k: 0, p: [u.B[0][0] - M.sh[0] * (1 - t), u.B[0][1] - M.sh[1] * (1 - t)] });
      P[u.i] = this.place(u, anchors, t);
    }
    return P;
  },
  /* Lay a line out from its anchor points: angles and lengths at t, walked out from each anchor and blended between. */
  place(u, anchors, t) {
    const n = u.n, x = new Float64Array(n), y = new Float64Array(n);
    if (!anchors.length) anchors = [{ k: 0, p: [u.A[0][0], u.A[0][1]] }];
    if (n === 1) { x[0] = anchors[0].p[0]; y[0] = anchors[0].p[1]; return { x, y }; }
    const th = new Float64Array(n - 1), ln = new Float64Array(n - 1);
    for (let k = 0; k < n - 1; k++) { th[k] = u.tA[k] + t * (u.turn + u.dev[k]); ln[k] = u.lA[k] + (u.lB[k] - u.lA[k]) * t; }
    const walk = (k0, p, X, Y) => {
      X[k0] = p[0]; Y[k0] = p[1];
      for (let k = k0; k < n - 1; k++) { X[k + 1] = X[k] + ln[k] * Math.cos(th[k]); Y[k + 1] = Y[k] + ln[k] * Math.sin(th[k]); }
      for (let k = k0 - 1; k >= 0; k--) { X[k] = X[k + 1] - ln[k] * Math.cos(th[k]); Y[k] = Y[k + 1] - ln[k] * Math.sin(th[k]); }
    };
    const as = anchors.slice().sort((a, b) => a.k - b.k).filter((a, i, l) => !i || a.k !== l[i - 1].k);
    if (as.length === 1) { walk(as[0].k, as[0].p, x, y); return { x, y }; }
    const T = as.map((a) => { const X = new Float64Array(n), Y = new Float64Array(n); walk(a.k, a.p, X, Y); return [X, Y]; });
    let j = 0;
    for (let k = 0; k < n; k++) {
      while (j < as.length - 1 && as[j + 1].k <= k) j++;
      if (k <= as[0].k) { x[k] = T[0][0][k]; y[k] = T[0][1][k]; continue; }
      if (j >= as.length - 1) { x[k] = T[j][0][k]; y[k] = T[j][1][k]; continue; }
      const f = (k - as[j].k) / (as[j + 1].k - as[j].k), w = f * f * (3 - 2 * f);
      x[k] = T[j][0][k] * (1 - w) + T[j + 1][0][k] * w; y[k] = T[j][1][k] * (1 - w) + T[j + 1][1][k] * w;
    }
    return { x, y };
  },

  /* ---------- 4. draw ---------- */
  render(M, t, W, H) {
    const P = this.layout(M, t), lc = this.lines(M, P, t, W, H);
    if (!M.fills || !M.fills.length) return lc;
    // fills first, poured into the moved lines like the bucket does; under the lines
    const la = lc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const fc = createCanvas(W, H), fx = fc.getContext('2d'), img = fx.createImageData(W, H), fd = img.data;
    const mark = M.mark || (M.mark = new Uint8Array(W * H)), late = [];
    for (const { a, b } of M.fills) {
      if ((!b && t >= 0.5) || (!a && t < 0.5)) continue;
      const pa = a && this.predict(a.att, P), pb = b && this.predict(b.att, P);
      const seed = pa && pb ? [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t] : pa || pb;
      if (!seed) continue;
      const fa = a ? a.f : b.f, fb = b ? b.f : a.f, mix = (x, y) => x + (y - x) * t;
      const list = this.flood(la, W, H, seed, 2.5 * Math.max(fa.area, fb.area) + 400, mark);
      if (!list) { late.push({ f: t < 0.5 ? fa : fb, seed, own: t < 0.5 ? (a || b).f.seed : (b || a).f.seed }); continue; }
      const r = mix(fa.c[0], fb.c[0]), g = mix(fa.c[1], fb.c[1]), bl = mix(fa.c[2], fb.c[2]), al = mix(fa.a, fb.a) * 255;
      for (const i of list) { const o = i * 4; fd[o] = r; fd[o + 1] = g; fd[o + 2] = bl; fd[o + 3] = al; }
    }
    fx.putImageData(img, 0, 0);
    // a fill whose lines are open there: its own picture, moved along
    for (const q of late) fx.drawImage(q.f.tex, q.f.tx + q.seed[0] - q.own[0], q.f.ty + q.seed[1] - q.own[1]);
    fx.drawImage(lc, 0, 0);
    return fc;
  },
  /* The lines only. */
  lines(M, P, t, W, H) {
    const ws = M.wA + (M.wB - M.wA) * t;
    const out = createCanvas(W, H), ox = out.getContext('2d');
    const tmp = M.tmp || (M.tmp = createCanvas(W, H)), tx = tmp.getContext('2d');
    for (const g of M.order) {
      tx.clearRect(0, 0, W, H);
      let any = false;
      for (const u of M.units) {
        if (u.key !== g.key || !P[u.i] || (u.vis === 0 && t >= 0.5) || (u.vis === 1 && t < 0.5)) continue;
        this.drawUnit(tx, u, P[u.i], t, ws);
        any = true;
      }
      if (!any) continue;
      ox.globalAlpha = g.a; ox.drawImage(tmp, 0, 0);
    }
    ox.globalAlpha = 1;
    return out;
  },
  frame(M, t, W, H) {
    const c = this.render(M, t, W, H), b = trimBounds(c);
    return b ? new Cell(cropCanvas(c, b.x, b.y, b.w, b.h), b.x, b.y) : null;
  },
  drawUnit(ctx, u, p, t, ws) {
    const n = u.n, A = u.A, B = u.B;
    const rad = (k) => Math.max(0.35, (A[k][2] + (B[k][2] - A[k][2]) * t) * ws);
    const col = (k) => {
      const q = (i) => Math.round((A[k][i] + (B[k][i] - A[k][i]) * t) / 4) * 4;
      return `rgb(${q(3)},${q(4)},${q(5)})`;
    };
    if (n === 1) { ctx.fillStyle = col(0); ctx.beginPath(); ctx.arc(p.x[0], p.y[0], rad(0), 0, Math.PI * 2); ctx.fill(); return; }
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    let k = 0;
    while (k < n - 1) {
      const w = Math.round((rad(k) + rad(k + 1)) * 4) / 4, c = col(k);
      ctx.beginPath(); ctx.moveTo(p.x[k], p.y[k]); ctx.lineTo(p.x[k + 1], p.y[k + 1]);
      let j = k + 1;
      while (j < n - 1 && Math.round((rad(j) + rad(j + 1)) * 4) / 4 === w && col(j) === c) { ctx.lineTo(p.x[j + 1], p.y[j + 1]); j++; }
      ctx.lineWidth = w; ctx.strokeStyle = c; ctx.stroke();
      k = j;
    }
  },
};
