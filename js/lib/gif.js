'use strict';

/*
 * gif.js - animated GIF89a encoder (no dependencies, classic script).
 *
 *   const enc = new GIFEncoder(width, height, { loop: 0, transparent: false, dither: false });
 *   enc.addFrame(imageData, delayCs);   // ImageData (RGBA) of exactly width x height; delay in 1/100 s
 *   const blob = enc.finish();          // Blob, type 'image/gif'
 *
 * Options:
 *   loop         0 = loop forever (default), -1 = play once (no NETSCAPE2.0 block),
 *                n > 0 = repeat n times (NETSCAPE2.0 loop count n).
 *   transparent  true  = pixels with alpha < 128 become transparent (palette index 0) and
 *                        frames use disposal 2 (restore to background) so they don't pile up.
 *                false = alpha is ignored, disposal 1 (leave in place). Default false.
 *   dither       true  = Floyd-Steinberg dithering, used only when a frame needs color reduction.
 *
 * Every frame is full-size with its own local color table. A frame with <= 256 distinct colors
 * (<= 255 in transparent mode) is stored exactly; otherwise it is reduced with a variance-
 * minimizing median cut over a 6-bit-per-channel histogram, and pixels are mapped to the
 * palette through a 6-bit-per-channel lookup cache.
 */
const GIFEncoder = (function () {
  // Histogram / mapping-cache geometry: 6 bits per channel -> 2^18 bins.
  // bin = (r>>2)<<12 | (g>>2)<<6 | (b>>2)
  const HSIZE = 1 << 18;

  const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

  // ------------------------------------------------------------------
  // Growable byte buffer
  // ------------------------------------------------------------------
  class ByteWriter {
    constructor(capacity) {
      this.buf = new Uint8Array(capacity);
      this.len = 0;
    }
    ensure(extra) {
      const need = this.len + extra;
      if (need <= this.buf.length) return;
      let cap = this.buf.length * 2;
      while (cap < need) cap *= 2;
      const grown = new Uint8Array(cap);
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    byte(b) {
      this.ensure(1);
      this.buf[this.len++] = b;
    }
    u16(v) {
      this.ensure(2);
      this.buf[this.len++] = v & 0xff;
      this.buf[this.len++] = (v >>> 8) & 0xff;
    }
    ascii(s) {
      this.ensure(s.length);
      for (let i = 0; i < s.length; i++) this.buf[this.len++] = s.charCodeAt(i);
    }
  }

  // ------------------------------------------------------------------
  // Fast path: exact palette when the frame has <= maxColors distinct colors.
  // Writes colors into table starting at index `base`. Returns null if too many colors.
  // ------------------------------------------------------------------
  function exactPalette(data, n, transparent, maxColors, table, base) {
    const indices = new Uint8Array(n); // transparent pixels stay at index 0
    const seen = new Map();
    let count = 0;
    let lastKey = -1;
    let lastIdx = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (transparent && data[p + 3] < 128) continue;
      const key = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
      if (key !== lastKey) {
        // runs of the same color (very common in cartoons) skip the Map entirely
        let idx = seen.get(key);
        if (idx === undefined) {
          if (count === maxColors) return null;
          idx = base + count++;
          seen.set(key, idx);
          table[idx * 3] = data[p];
          table[idx * 3 + 1] = data[p + 1];
          table[idx * 3 + 2] = data[p + 2];
        }
        lastKey = key;
        lastIdx = idx;
      }
      indices[i] = lastIdx;
    }
    return { indices, count };
  }

  // ------------------------------------------------------------------
  // Median cut over histogram bins. Repeatedly splits the box whose best
  // axis-aligned cut gives the largest drop in squared error.
  // Writes colors into table at base..base+k-1 and returns k.
  // ------------------------------------------------------------------
  function medianCut(hist, maxColors, table, base) {
    const hc = hist.count, hr = hist.r, hg = hist.g, hb = hist.b;

    let nb = 0;
    for (let i = 0; i < HSIZE; i++) if (hc[i] !== 0) nb++;
    if (nb === 0) return 0;
    const bins = new Int32Array(nb); // non-empty bins; boxes are ranges of this array
    for (let i = 0, j = 0; i < HSIZE; i++) if (hc[i] !== 0) bins[j++] = i;

    // Per-axis bucket sums (3 axes x 64 coordinates) for finding the best cut.
    const bc = new Float64Array(192), br = new Float64Array(192);
    const bg = new Float64Array(192), bb = new Float64Array(192);

    // Compute a box's totals plus its best split (axis, cut) and the gain of that split.
    function evaluate(box) {
      bc.fill(0); br.fill(0); bg.fill(0); bb.fill(0);
      let n = 0, sr = 0, sg = 0, sb = 0;
      for (let j = box.start; j < box.end; j++) {
        const bin = bins[j];
        const c = hc[bin], r = hr[bin], g = hg[bin], b = hb[bin];
        n += c; sr += r; sg += g; sb += b;
        let k = bin >> 12; // red coordinate
        bc[k] += c; br[k] += r; bg[k] += g; bb[k] += b;
        k = 64 + ((bin >> 6) & 63); // green coordinate
        bc[k] += c; br[k] += r; bg[k] += g; bb[k] += b;
        k = 128 + (bin & 63); // blue coordinate
        bc[k] += c; br[k] += r; bg[k] += g; bb[k] += b;
      }
      box.n = n; box.sr = sr; box.sg = sg; box.sb = sb;
      box.axis = -1;
      box.cut = 0;
      box.gain = 0;
      if (box.end - box.start < 2) return; // a single bin can't be split

      // SSE = sumSq - |sum|^2/n, and sumSq is fixed, so maximize |L|^2/nL + |R|^2/nR.
      const whole = (sr * sr + sg * sg + sb * sb) / n;
      let best = -Infinity;
      for (let axis = 0; axis < 3; axis++) {
        let ln = 0, lr = 0, lg = 0, lb = 0;
        for (let v = 0; v < 63; v++) {
          const k = axis * 64 + v;
          if (bc[k] === 0) continue;
          ln += bc[k]; lr += br[k]; lg += bg[k]; lb += bb[k];
          const rn = n - ln;
          if (rn === 0) break;
          const rr = sr - lr, rg = sg - lg, rb = sb - lb;
          const score = (lr * lr + lg * lg + lb * lb) / ln + (rr * rr + rg * rg + rb * rb) / rn;
          if (score > best) {
            best = score;
            box.axis = axis;
            box.cut = v;
          }
        }
      }
      box.gain = best - whole;
    }

    const boxes = [{ start: 0, end: nb }];
    evaluate(boxes[0]);
    while (boxes.length < maxColors) {
      let pick = -1;
      let bestGain = -Infinity;
      for (let i = 0; i < boxes.length; i++) {
        const bx = boxes[i];
        if (bx.axis >= 0 && bx.gain > bestGain) {
          bestGain = bx.gain;
          pick = i;
        }
      }
      if (pick < 0) break; // every box is a single bin

      // Partition the box's bins in place: coordinate <= cut goes left.
      const box = boxes[pick];
      const shift = box.axis === 0 ? 12 : box.axis === 1 ? 6 : 0;
      let i = box.start, j = box.end - 1;
      while (i <= j) {
        if (((bins[i] >> shift) & 63) <= box.cut) {
          i++;
        } else {
          const t = bins[i]; bins[i] = bins[j]; bins[j] = t;
          j--;
        }
      }
      const left = { start: box.start, end: i };
      const right = { start: i, end: box.end };
      evaluate(left);
      evaluate(right);
      boxes[pick] = left;
      boxes.push(right);
    }

    // Palette color = mean of the pixels in each box.
    for (let i = 0; i < boxes.length; i++) {
      const bx = boxes[i], o = (base + i) * 3;
      table[o] = Math.round(bx.sr / bx.n);
      table[o + 1] = Math.round(bx.sg / bx.n);
      table[o + 2] = Math.round(bx.sb / bx.n);
    }
    return boxes.length;
  }

  // ------------------------------------------------------------------
  // Nearest palette entry (squared RGB distance). Entries are sorted by green
  // so the search can stop once the green difference alone is too large.
  // ------------------------------------------------------------------
  function makeNearest(table, base, count) {
    const order = [];
    for (let i = 0; i < count; i++) order.push(base + i);
    order.sort((a, b) => table[a * 3 + 1] - table[b * 3 + 1]);
    const R = new Float64Array(count), G = new Float64Array(count), B = new Float64Array(count);
    const I = new Int32Array(count);
    for (let k = 0; k < count; k++) {
      const idx = order[k];
      R[k] = table[idx * 3];
      G[k] = table[idx * 3 + 1];
      B[k] = table[idx * 3 + 2];
      I[k] = idx;
    }
    return function nearest(r, g, b) {
      let lo = 0, hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (G[mid] < g) lo = mid + 1; else hi = mid;
      }
      let best = Infinity;
      let bestIdx = I[Math.min(lo, count - 1)];
      let up = lo, dn = lo - 1;
      while (up < count || dn >= 0) {
        if (up < count) {
          const dg = G[up] - g, d0 = dg * dg;
          if (d0 >= best) {
            up = count;
          } else {
            const dr = R[up] - r, db = B[up] - b, d = d0 + dr * dr + db * db;
            if (d < best) { best = d; bestIdx = I[up]; }
            up++;
          }
        }
        if (dn >= 0) {
          const dg = g - G[dn], d0 = dg * dg;
          if (d0 >= best) {
            dn = -1;
          } else {
            const dr = R[dn] - r, db = B[dn] - b, d = d0 + dr * dr + db * db;
            if (d < best) { best = d; bestIdx = I[dn]; }
            dn--;
          }
        }
      }
      return bestIdx;
    };
  }

  // ------------------------------------------------------------------
  // Map pixels to palette indices (after quantization), optionally dithered.
  // ------------------------------------------------------------------
  function mapPixels(data, width, height, transparent, hist, table, base, count, dither) {
    const n = width * height;
    const out = new Uint8Array(n); // transparent pixels stay at index 0
    const nearest = makeNearest(table, base, count);
    const hc = hist.count, hr = hist.r, hg = hist.g, hb = hist.b;
    const cache = hist.cache;
    cache.fill(-1);

    // Cached palette index for a bin, using the bin's mean color (or its center if empty).
    const lookup = (bin) => {
      let idx = cache[bin];
      if (idx < 0) {
        const c = hc[bin];
        idx = c !== 0
          ? nearest(hr[bin] / c, hg[bin] / c, hb[bin] / c)
          : nearest(((bin >> 12) << 2) + 1.5, (((bin >> 6) & 63) << 2) + 1.5, ((bin & 63) << 2) + 1.5);
        cache[bin] = idx;
      }
      return idx;
    };

    if (!dither) {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (transparent && data[p + 3] < 128) continue;
        out[i] = lookup(((data[p] & 0xfc) << 10) | ((data[p + 1] & 0xfc) << 4) | (data[p + 2] >> 2));
      }
      return out;
    }

    // Floyd-Steinberg. Error rows have one padding pixel on each side.
    // Incoming error is limited to +-ERR_MAX per channel so it can't pile up where the palette
    // doesn't reach (e.g. near gamut corners) and suddenly pick a far-off color.
    const ERR_MAX = 24;
    const limit = (v) => (v < -ERR_MAX ? -ERR_MAX : v > ERR_MAX ? ERR_MAX : v);
    let cur = new Float32Array((width + 2) * 3);
    let next = new Float32Array((width + 2) * 3);
    for (let y = 0; y < height; y++) {
      next.fill(0);
      for (let x = 0; x < width; x++) {
        const i = y * width + x, p = i * 4;
        if (transparent && data[p + 3] < 128) continue; // transparent pixels neither take nor spread error
        const e = (x + 1) * 3;
        const r = clamp255(data[p] + limit(cur[e]));
        const g = clamp255(data[p + 1] + limit(cur[e + 1]));
        const b = clamp255(data[p + 2] + limit(cur[e + 2]));
        const idx = lookup(((r & 0xfc) << 10) | ((g & 0xfc) << 4) | (b >> 2));
        out[i] = idx;
        const o = idx * 3;
        const er = r - table[o], eg = g - table[o + 1], eb = b - table[o + 2];
        cur[e + 3] += er * 0.4375; cur[e + 4] += eg * 0.4375; cur[e + 5] += eb * 0.4375; // right 7/16
        next[e - 3] += er * 0.1875; next[e - 2] += eg * 0.1875; next[e - 1] += eb * 0.1875; // down-left 3/16
        next[e] += er * 0.3125; next[e + 1] += eg * 0.3125; next[e + 2] += eb * 0.3125; // down 5/16
        next[e + 3] += er * 0.0625; next[e + 4] += eg * 0.0625; next[e + 5] += eb * 0.0625; // down-right 1/16
      }
      const t = cur; cur = next; next = t;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // The encoder
  // ------------------------------------------------------------------
  class GIFEncoder {
    constructor(width, height, options) {
      const opts = options || {};
      if (!Number.isInteger(width) || width < 1 || width > 0xffff ||
          !Number.isInteger(height) || height < 1 || height > 0xffff) {
        throw new RangeError(`GIFEncoder: invalid size ${width}x${height} (must be integers 1-65535)`);
      }
      const loop = opts.loop === undefined ? 0 : opts.loop;
      if (!Number.isInteger(loop) || loop < -1 || loop > 0xffff) {
        throw new RangeError('GIFEncoder: options.loop must be -1, 0 or an integer 1-65535');
      }
      this.width = width;
      this.height = height;
      this.loop = loop;
      this.transparent = !!opts.transparent;
      this.dither = !!opts.dither;

      this._out = new ByteWriter(1 << 16); // reused per frame
      this._parts = [];                    // finished Blob chunks
      this._frames = 0;
      this._blob = null;
      this._hist = null;                   // quantizer scratch (allocated on first lossy frame)
      this._dict = null;                   // LZW scratch
      this._stamp = null;
      this._gen = 0;
      this._writeHeader();
    }

    /** Add one frame. imageData: {width, height, data: RGBA bytes}; delayCs: 1/100 s (clamped to 1-65535). */
    addFrame(imageData, delayCs) {
      if (this._blob) throw new Error('GIFEncoder.addFrame: finish() has already been called');
      if (!imageData || !imageData.data) throw new TypeError('GIFEncoder.addFrame: expected an ImageData');
      const { width, height, data } = imageData;
      if (width !== this.width || height !== this.height) {
        throw new Error(`GIFEncoder.addFrame: frame is ${width}x${height} but the encoder is ${this.width}x${this.height}`);
      }
      const n = width * height;
      if (data.length < n * 4) throw new Error('GIFEncoder.addFrame: imageData.data is too short');
      const d = Number(delayCs);
      if (!Number.isFinite(d)) throw new TypeError('GIFEncoder.addFrame: delayCs must be a number (centiseconds)');
      const delay = Math.min(0xffff, Math.max(1, Math.round(d)));

      const transparent = this.transparent;
      const base = transparent ? 1 : 0; // index 0 is the transparent slot
      const maxColors = 256 - base;
      const table = new Uint8Array(768);
      let indices, count;

      const exact = exactPalette(data, n, transparent, maxColors, table, base);
      if (exact) {
        indices = exact.indices;
        count = exact.count;
      } else {
        const hist = this._histogram(data, n);
        count = medianCut(hist, maxColors, table, base);
        indices = mapPixels(data, width, height, transparent, hist, table, base, count, this.dither);
      }

      this._writeFrame(indices, table, Math.max(1, base + count), delay);
      this._flushPart();
      this._frames++;
    }

    /** Finish the file and return it as a Blob ('image/gif'). Calling it again returns the same Blob. */
    finish() {
      if (this._blob) return this._blob;
      if (this._frames === 0) throw new Error('GIFEncoder.finish: no frames were added');
      this._parts.push(new Uint8Array([0x3b])); // trailer
      this._blob = new Blob(this._parts, { type: 'image/gif' });
      // release scratch memory
      this._parts = null;
      this._out = null;
      this._hist = null;
      this._dict = null;
      this._stamp = null;
      return this._blob;
    }

    // --- internals ---

    _flushPart() {
      const o = this._out;
      this._parts.push(new Blob([o.buf.subarray(0, o.len)])); // Blob copies the bytes
      o.len = 0;
    }

    _writeHeader() {
      const o = this._out;
      o.ascii('GIF89a');
      o.u16(this.width);
      o.u16(this.height);
      o.byte(0x70); // no global color table, 8-bit color resolution
      o.byte(0);    // background color index
      o.byte(0);    // pixel aspect ratio (unspecified)
      if (this.loop >= 0) {
        // NETSCAPE2.0 application extension: loop count (0 = forever)
        o.byte(0x21); o.byte(0xff); o.byte(11);
        o.ascii('NETSCAPE2.0');
        o.byte(3); o.byte(1);
        o.u16(this.loop);
        o.byte(0);
      }
      this._flushPart();
    }

    // Build a 6-bit/channel histogram with per-bin color sums (for exact bin means).
    _histogram(data, n) {
      let h = this._hist;
      if (!h) {
        h = this._hist = {
          count: new Uint32Array(HSIZE),
          r: new Float64Array(HSIZE),
          g: new Float64Array(HSIZE),
          b: new Float64Array(HSIZE),
          cache: new Int16Array(HSIZE),
        };
      } else {
        h.count.fill(0); h.r.fill(0); h.g.fill(0); h.b.fill(0);
      }
      const hc = h.count, hr = h.r, hg = h.g, hb = h.b;
      const transparent = this.transparent;
      for (let p = 0, end = n * 4; p < end; p += 4) {
        if (transparent && data[p + 3] < 128) continue;
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const bin = ((r & 0xfc) << 10) | ((g & 0xfc) << 4) | (b >> 2);
        hc[bin]++; hr[bin] += r; hg[bin] += g; hb[bin] += b;
      }
      return h;
    }

    // size = number of used palette entries (including the transparent slot).
    _writeFrame(indices, table, size, delay) {
      const o = this._out;
      let bits = 1;
      while ((1 << bits) < size) bits++; // color table holds 2^bits entries

      // Graphic Control Extension
      o.byte(0x21); o.byte(0xf9); o.byte(4);
      o.byte(this.transparent ? (2 << 2) | 1 : (1 << 2)); // disposal 2 + transparent flag, or disposal 1
      o.u16(delay);
      o.byte(0); // transparent color index (only meaningful when the flag is set)
      o.byte(0); // block terminator

      // Image Descriptor: full frame at (0,0) with a local color table, not interlaced
      o.byte(0x2c);
      o.u16(0); o.u16(0);
      o.u16(this.width); o.u16(this.height);
      o.byte(0x80 | (bits - 1));

      // Local Color Table, unused entries black
      const tableBytes = 3 << bits;
      o.ensure(tableBytes);
      o.buf.set(table.subarray(0, size * 3), o.len);
      o.buf.fill(0, o.len + size * 3, o.len + tableBytes);
      o.len += tableBytes;

      this._lzw(indices, Math.max(2, bits));
    }

    // Variable-width LZW, written as 255-byte data sub-blocks.
    _lzw(indices, minCodeSize) {
      const o = this._out;
      if (!this._dict) {
        // Dictionary keyed by (prefixCode << 8 | pixel). A generation stamp marks valid
        // entries, so a reset is just ++gen instead of clearing 1M entries.
        this._dict = new Uint16Array(1 << 20);
        this._stamp = new Int32Array(1 << 20);
      }
      const dict = this._dict, stamp = this._stamp;
      const clearCode = 1 << minCodeSize;
      const endCode = clearCode + 1;
      let codeSize = minCodeSize + 1;
      let nextCode = endCode + 1;
      let gen = ++this._gen;

      // Bit packer (LSB first) -> sub-blocks
      const block = new Uint8Array(255);
      let blockLen = 0, acc = 0, accBits = 0;
      const flushBlock = () => {
        o.ensure(blockLen + 1);
        o.buf[o.len++] = blockLen;
        o.buf.set(block.subarray(0, blockLen), o.len);
        o.len += blockLen;
        blockLen = 0;
      };
      const emit = (code) => {
        acc |= code << accBits;
        accBits += codeSize;
        while (accBits >= 8) {
          block[blockLen++] = acc & 0xff;
          acc >>>= 8;
          accBits -= 8;
          if (blockLen === 255) flushBlock();
        }
      };
      // Emit a data code, then widen exactly when the decoder will: after reading this code
      // its next free code equals our nextCode (it lags one entry behind the encoder).
      const emitData = (code) => {
        emit(code);
        if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
      };

      o.byte(minCodeSize);
      emit(clearCode);
      let prefix = indices[0];
      for (let i = 1, n = indices.length; i < n; i++) {
        const k = indices[i];
        const key = (prefix << 8) | k;
        if (stamp[key] === gen) { // string + k is known: keep extending
          prefix = dict[key];
          continue;
        }
        emitData(prefix);
        if (nextCode < 4096) {
          dict[key] = nextCode++;
          stamp[key] = gen;
        } else {
          // dictionary full: emit clear (at the current 12-bit width) and start over
          emit(clearCode);
          gen = ++this._gen;
          codeSize = minCodeSize + 1;
          nextCode = endCode + 1;
        }
        prefix = k;
      }
      emitData(prefix);
      emit(endCode);
      if (accBits > 0) block[blockLen++] = acc & 0xff;
      if (blockLen > 0) flushBlock();
      o.byte(0); // block terminator
    }
  }

  return GIFEncoder;
})();
