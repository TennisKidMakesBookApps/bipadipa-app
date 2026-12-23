'use strict';
/* Small shared helpers. Every file is a classic <script>, so top-level names are shared globals. */

const APP_NAME = 'BipaDipa';
const TAU = Math.PI * 2;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function once(target, okEvent, errEvent = 'error') {
  return new Promise((resolve, reject) => {
    const off = () => { target.removeEventListener(okEvent, ok); target.removeEventListener(errEvent, bad); };
    const ok = (e) => { off(); resolve(e); };
    const bad = () => { off(); reject(target.error || new Error(okEvent + ' failed')); };
    target.addEventListener(okEvent, ok);
    target.addEventListener(errEvent, bad);
  });
}

function debounce(fn, ms) {
  let t = 0;
  const d = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

/* h('div', {class:'x', onclick: fn}, child, 'text', [more]) → element */
const DOM_PROPS = new Set(['value', 'checked', 'selected', 'disabled', 'multiple']);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else Object.assign(el.style, v); }
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (DOM_PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function icon(name, cls) {
  const s = document.createElement('span');
  s.className = 'ic' + (cls ? ' ' + cls : '');
  s.innerHTML = (typeof Icons !== 'undefined' && Icons[name]) || '';
  return s;
}

/* ---------- canvas helpers ---------- */
/* iPads and phones give a page little memory for canvases; past the limit nothing draws any more. */
const SMALL_MEMORY = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
/* Give a canvas's memory back now (Safari keeps it until much later). */
function freeCanvas(c) { if (c) c.width = c.height = 1; }
function createCanvas(w, hgt) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(hgt));
  return c;
}
function copyCanvas(src) {
  const c = createCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
function cropCanvas(src, x, y, w, hgt) {
  const c = createCanvas(w, hgt);
  c.getContext('2d').drawImage(src, -x, -y);
  return c;
}
function canvasToBlob(c, type = 'image/png', quality) {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the image'))), type, quality));
}
/* A stored drawing: a PNG blob, or raw pixels (kept when the iPad had no memory to make a PNG, Saver.encode). */
async function recToCanvas(rec) {
  if (rec.blob) return blobToCanvas(rec.blob);
  if (!rec.raw) throw new Error('This drawing was not saved');
  const c = createCanvas(rec.w, rec.h);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rec.raw), rec.w, rec.h), 0, 0);
  return c;
}
async function blobToCanvas(blob) {
  const bmp = await createImageBitmap(blob);
  const c = createCanvas(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, 0, 0);
  if (bmp.close) bmp.close();
  return c;
}
/* Tight bounding box of non-transparent pixels, or null when the canvas is empty. */
function trimBounds(canvas) {
  const W = canvas.width, H = canvas.height;
  const data = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const px = new Uint32Array(data.buffer, data.byteOffset, data.length >> 2);
  let top = -1, bottom = -1;
  for (let i = 0; i < px.length; i++) if (px[i] >>> 24) { top = (i / W) | 0; break; }
  if (top < 0) return null;
  for (let i = px.length - 1; i >= 0; i--) if (px[i] >>> 24) { bottom = (i / W) | 0; break; }
  let left = W, right = -1;
  for (let y = top; y <= bottom; y++) {
    const row = y * W;
    for (let x = 0; x < left; x++) if (px[row + x] >>> 24) { left = x; break; }
    for (let x = W - 1; x > right; x--) if (px[row + x] >>> 24) { right = x; break; }
  }
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
function rectClip(r, W, H) {
  if (!r) return null;
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(W, Math.ceil(r.x + r.w)), y1 = Math.min(H, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
function rectUnion(a, b) {
  if (!a) return b; if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
/* Place an sw×sh image into a dw×dh box. */
function fitRect(sw, sh, dw, dh, mode = 'contain') {
  if (mode === 'stretch') return { x: 0, y: 0, w: dw, h: dh };
  let k = mode === 'cover' ? Math.max(dw / sw, dh / sh) : mode === 'center' ? 1 : Math.min(dw / sw, dh / sh);
  const w = sw * k, hh = sh * k;
  return { x: (dw - w) / 2, y: (dh - hh) / 2, w, h: hh };
}
function sameImageData(a, b) {
  if (a.data.length !== b.data.length) return false;
  const x = new Uint32Array(a.data.buffer), y = new Uint32Array(b.data.buffer);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/* ---------- files ---------- */
function pickFiles(accept = '', multiple = false) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, multiple, style: 'position:fixed;left:-9999px;top:0' });
    let done = false;
    const finish = (files) => { if (done) return; done = true; inp.remove(); resolve(files); };
    inp.addEventListener('change', () => finish(Array.from(inp.files || [])));
    inp.addEventListener('cancel', () => finish([]));
    document.body.append(inp);
    inp.click();
  });
}
function downloadBlob(blob, name) {
  // the iPad app (ios/): the file goes to the native share sheet (Save to Photos, Files, AirDrop...)
  const native = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bipaShare;
  if (native) {
    const r = new FileReader();
    r.onload = () => native.postMessage({ name, type: blob.type || '', data: String(r.result).split(',')[1] || '' });
    r.readAsDataURL(blob);
    return;
  }
  if (shareBlob(blob, name)) return;
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/* iPad / iPhone: offer the share sheet (Save Video or Save Image to Photos, Save to Files, AirDrop...).
   It can only open from a tap, so a small dialog asks once the file is ready. */
function shareBlob(blob, name) {
  if (!navigator.canShare || !matchMedia('(pointer: coarse)').matches || typeof File !== 'function') return false;
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  let ok = false;
  try { ok = navigator.canShare({ files: [file] }); } catch (_) {}
  if (!ok) return false;
  const what = /^video\//.test(file.type) ? 'video' : /^image\//.test(file.type) ? 'picture' : 'file';
  UI.modal({
    title: `Your ${what} is ready`,
    body: h('p', { class: 'ob-hint' }, what === 'file' ? 'Save it to Files, or send it somewhere.' : 'Save it to Photos or Files, or send it somewhere.'),
    buttons: [
      { label: 'Download', onClick: () => { const url = URL.createObjectURL(blob), a = h('a', { href: url, download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); } },
      { label: 'Save or share…', primary: true, onClick: () => navigator.share({ files: [file], title: name }).catch(() => {}) },
    ],
  });
  return true;
}
const safeName = (s) => (String(s || 'animation').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'animation').slice(0, 80);
const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function fmtDate(ts) {
  const d = new Date(ts), now = new Date();
  const mins = Math.round((now - d) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + ' min ago';
  if (d.toDateString() === now.toDateString()) return 'today, ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
function fmtTime(sec) {
  sec = Math.max(0, sec);
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return m + ':' + s.toFixed(1).padStart(4, '0');
}

/* How long something lasts, in words: 4.5 → "4.5 seconds", 180 → "3 minutes", 204 → "3:24". */
function fmtLength(sec) {
  sec = Math.max(0, sec);
  if (sec < 59.95) { const v = Math.round(sec * 10) / 10; return v + (v === 1 ? ' second' : ' seconds'); }
  let m = Math.floor(sec / 60), s = Math.round(sec - m * 60);
  if (s === 60) { m++; s = 0; }
  if (!s) return m + (m === 1 ? ' minute' : ' minutes');
  return m + ':' + String(s).padStart(2, '0');
}

/* ---------- color ---------- */
const Color = {
  hexToRgb(hex) {
    let s = String(hex).replace('#', '').trim();
    if (s.length === 3) s = s.replace(/./g, (c) => c + c);
    const n = parseInt(s.slice(0, 6), 16) || 0;
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  },
  rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  },
  isHex(s) { return /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(s).trim()); },
  norm(s) { const { r, g, b } = this.hexToRgb(s); return this.rgbToHex(r, g, b); },
  rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hue = 0;
    if (d) {
      if (mx === r) hue = ((g - b) / d) % 6;
      else if (mx === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
    }
    return { h: hue, s: mx ? d / mx : 0, v: mx };
  },
  hsvToRgb(hue, s, v) {
    hue = ((hue % 360) + 360) % 360;
    const c = v * s, x = c * (1 - Math.abs(((hue / 60) % 2) - 1)), m = v - c;
    let r, g, b;
    if (hue < 60) [r, g, b] = [c, x, 0];
    else if (hue < 120) [r, g, b] = [x, c, 0];
    else if (hue < 180) [r, g, b] = [0, c, x];
    else if (hue < 240) [r, g, b] = [0, x, c];
    else if (hue < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
  },
};

/* ---------- tiny event bus ---------- */
const Bus = {
  map: new Map(),
  on(type, fn) {
    if (!this.map.has(type)) this.map.set(type, []);
    this.map.get(type).push(fn);
  },
  emit(type, data) {
    const list = this.map.get(type);
    if (list) for (const fn of list.slice()) { try { fn(data); } catch (err) { console.error(err); } }
  },
};

/* ---------- app preferences (saved in this browser) ---------- */
const Prefs = {
  KEY: 'bipadipa-prefs-v1',
  d: {
    theme: 'dark', lefty: false, stylusOnly: false, pressure: true, twoFingerTap: true, cursor: true,
    color: '#1d1f2b', recent: [], myColors: [], palette: 'Basic', symmetry: 'off',
    // The floating drawer has its own preference. The old docked sidebar opened by default.
    tool: 'brush', layersDrawerOpen: false, lastMode: 'youtube', bars: {},
    look: { id: '', desk: '', panel: '', accent: '' }, // the app's colours (looks.js)
    connectOn: false,  // 2026-12-06: "Keep lines connected" is the lasso's normal way now (Luke wants lines to stay joined)
    exampleAdded: false, // the example animation was put into the projects (website copy, gallery.js)
    fillOwnLayer: false, // 2026-12-18: the bucket stops only at the lines on its own layer (Luke)
    penDoubled: false, // 2026-12-06: the pen's starting size went from 6 to 12 (Luke: "twice as thick")
    tools: {
      brush: { type: 'pen', size: 12, opacity: 1, smoothing: 35, pressure: true, joins: true, snap: false },
      eraser: { type: 'hard', size: 28, opacity: 1, smoothing: 15, pressure: false },
      fill: { mode: 'bucket', tolerance: 18, gap: 0, expand: 1, sample: 'layer', opacity: 1 },
      select: { mode: 'lasso', tolerance: 18, connect: true },
      shape: { shape: 'line', size: 6, opacity: 1, filled: false, center: false, sides: 5, brush: 'pen' },
      ruler: { kind: 'ellipse', sides: 5 }, // it draws with the pen's size and opacity
      rig: { mode: 'pose', drag: 'turn' },
      text: { font: 'Arial', size: 72, bold: true, italic: false, align: 'left', outline: false, outlineColor: '#ffffff' },
      pick: { sample: 'all', back: true },
    },
    export: { format: 'video', scale: 1, transparent: false, loops: 1, audio: true, gifLoop: true, dither: false, cols: 0 },
  },
  load() {
    try {
      const s = JSON.parse(localStorage.getItem(this.KEY) || 'null');
      if (s) mergeInto(this.d, s);
        if (s?.workspace === 'mega') {
          this.d.workspace = 'mega';
          if (['move', 'look', 'draw', 'scene'].includes(s.megaTab)) this.d.megaTab = s.megaTab;
          for (const key of ['megaPanel', 'camView', 'lightTable']) {
            if (typeof s[key] === 'boolean') this.d[key] = s[key];
          }
          for (const key of ['megaWidth', 'megaHeight']) {
            if (Number.isFinite(s[key])) this.d[key] = s[key];
          }
        }
    } catch (e) { console.warn('Preferences could not be read', e); }
    if (!this.d.penDoubled) { // a pen still at the old starting size gets the new one
      if (this.d.tools.brush.size === 6) this.d.tools.brush.size = 12;
      this.d.penDoubled = true;
    }
    if (!this.d.fillOwnLayer && this.d.tools.fill) { this.d.tools.fill.sample = 'layer'; this.d.fillOwnLayer = true; }
    if (!this.d.connectOn) { this.d.tools.select.connect = true; this.d.connectOn = true; }
    // the rig tool's Show bones / Dragging a part switches are gone (Luke, 2026-12-07): bones show, a drag turns
    if (this.d.tools.rig) { delete this.d.tools.rig.showBones; this.d.tools.rig.drag = 'turn'; }
  },
  save: null,
  tool(id) { return this.d.tools[id]; },
};
Prefs.save = debounce(() => {
  try { localStorage.setItem(Prefs.KEY, JSON.stringify(Prefs.d)); } catch (e) { console.warn(e); }
}, 250);
function mergeInto(dst, src) {
  for (const k in src) {
    if (!(k in dst)) continue;
    const a = dst[k], b = src[k];
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) mergeInto(a, b);
    else dst[k] = b;
  }
  return dst;
}
