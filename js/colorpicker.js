'use strict';
/* Colour picker: colour wheel (hue ring around a strength/lightness square), hex, palettes, recent colours. */
const PALETTES = {
  Basic: ['#1d1f2b', '#ffffff', '#8a8f9c', '#4a4e5a', '#e53935', '#ff7043', '#ffb300', '#fdd835', '#7cb342', '#2e9d4f',
    '#00897b', '#00acc1', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60', '#6d4c41', '#a1887f', '#ffccbc', '#f8bbd0'],
  Skin: ['#ffe8d1', '#ffdbb4', '#f6c89f', '#eab38a', '#d79b6c', '#c68642', '#a86b3c', '#8d5524', '#6b3e1f', '#4a2a15',
    '#f9d5c2', '#e8b4a0', '#d0917a', '#b07059', '#8c5543', '#5c3a2e', '#ffc6a5', '#e0a07e', '#3b2219', '#2a1610'],
  Pastel: ['#ffd1dc', '#ffb7c5', '#ffe5b4', '#fff1a8', '#fffacd', '#d0f0c0', '#b5ead7', '#a8e6cf', '#c7ceea', '#b5c7ff',
    '#a2d2ff', '#bde0fe', '#cdb4db', '#e2c2ff', '#ffc8dd', '#ffdac1', '#f1e3d3', '#e2ece9', '#fafafa', '#d9d9d9'],
  Neon: ['#ff073a', '#ff4f00', '#ff9f1c', '#fff01f', '#ccff00', '#39ff14', '#00ff9f', '#0ff0fc', '#00b3ff', '#1f51ff',
    '#7b2bff', '#bc13fe', '#ff10f0', '#ff3cac', '#fe019a', '#ffffff', '#111111', '#2b2b2b', '#444444', '#ff6ec7'],
  Earth: ['#3e2723', '#5d4037', '#795548', '#8d6e63', '#a1887f', '#bcaaa4', '#33691e', '#558b2f', '#689f38', '#827717',
    '#9e9d24', '#c0ca33', '#bf360c', '#d84315', '#e65100', '#f57f17', '#4e342e', '#263238', '#37474f', '#546e7a'],
  Gray: ['#000000', '#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777', '#888888', '#999999',
    '#aaaaaa', '#bbbbbb', '#cccccc', '#dddddd', '#e6e6e6', '#eeeeee', '#f4f4f4', '#f8f8f8', '#fbfbfb', '#ffffff'],
};

const ColorPicker = {
  set(hex) {
    hex = Color.norm(hex);
    if (hex === Prefs.d.color) return;
    Prefs.d.color = hex;
    // each drawing tool remembers its own colour (the eyedropper gives it to the tool you go back to)
    const t = Tools.id === 'pick' ? Tools.prev : Tools.id;
    if (Tools.COLOR_TOOLS.has(t)) (Prefs.d.toolColors || (Prefs.d.toolColors = {}))[t] = hex;
    Prefs.save();
    Bus.emit('color', hex);
  },
  addRecent(hex) {
    const r = Prefs.d.recent.filter((c) => c !== hex);
    r.unshift(hex);
    Prefs.d.recent = r.slice(0, 10);
    Prefs.save();
  },

  open(anchor) {
    if (UI.floatOpenFor(anchor)) { UI.closeFloat(); return; }
    const start = Prefs.d.color;
    const rgb = Color.hexToRgb(start);
    let hsv = Color.rgbToHsv(rgb.r, rgb.g, rgb.b);
    // the colour wheel: a ring of colours (hue) around a square (how strong / how light)
    const D = 236, dpr = Math.min(3, window.devicePixelRatio || 1), RO = D / 2 - 2, RI = RO - 24, SQ = Math.floor(RI * Math.SQRT2) - 14;
    const wheel = h('canvas', { class: 'cp-wheel', width: Math.round(D * dpr), height: Math.round(D * dpr), style: { width: D + 'px', height: D + 'px' }, 'aria-label': 'Colour wheel' });
    const hex = h('input', { class: 'inp cp-hex', value: start, maxlength: 7, spellcheck: false, 'aria-label': 'Hex colour' });
    const now = h('span', { class: 'cp-now', title: 'New colour' });
    const old = h('button', { class: 'cp-old', title: 'Previous colour', style: { background: start }, onclick: () => fromHex(start) });
    const sw = h('div', { class: 'cp-sw' });
    const rec = h('div', { class: 'cp-sw' });

    const drawWheel = () => {
      const x = wheel.getContext('2d'), C = D / 2;
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, D, D);
      // ring: red at the top, going round clockwise
      for (let a = 0; a < 360; a += 1) {
        const c = Color.hsvToRgb(a, 1, 1), t0 = (a - 90.6) * Math.PI / 180, t1 = (a - 89.2) * Math.PI / 180;
        x.beginPath(); x.arc(C, C, RO, t0, t1); x.arc(C, C, RI, t1, t0, true); x.closePath();
        x.fillStyle = Color.rgbToHex(c.r, c.g, c.b); x.fill();
      }
      // square in the middle for the colour's strength (left to right) and lightness (top to bottom)
      const q = C - SQ / 2, hc = Color.hsvToRgb(hsv.h, 1, 1);
      x.fillStyle = Color.rgbToHex(hc.r, hc.g, hc.b); x.fillRect(q, q, SQ, SQ);
      let g = x.createLinearGradient(q, 0, q + SQ, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(q, q, SQ, SQ);
      g = x.createLinearGradient(0, q, 0, q + SQ); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, '#000');
      x.fillStyle = g; x.fillRect(q, q, SQ, SQ);
      // markers
      const ang = (hsv.h - 90) * Math.PI / 180, rm = (RO + RI) / 2;
      x.lineWidth = 3; x.strokeStyle = '#fff';
      x.beginPath(); x.arc(C + Math.cos(ang) * rm, C + Math.sin(ang) * rm, 10, 0, TAU); x.stroke();
      x.lineWidth = 1; x.strokeStyle = 'rgba(0,0,0,.5)'; x.beginPath(); x.arc(C + Math.cos(ang) * rm, C + Math.sin(ang) * rm, 11.5, 0, TAU); x.stroke();
      const px = q + hsv.s * SQ, py = q + (1 - hsv.v) * SQ;
      x.lineWidth = 2.5; x.strokeStyle = hsv.v > 0.55 && hsv.s < 0.5 ? '#000' : '#fff';
      x.beginPath(); x.arc(px, py, 8, 0, TAU); x.stroke();
    };
    const apply = (fromHsv = true) => {
      if (fromHsv) { const c = Color.hsvToRgb(hsv.h, hsv.s, hsv.v); this.set(Color.rgbToHex(c.r, c.g, c.b)); }
      hex.value = Prefs.d.color; now.style.background = Prefs.d.color;
      drawWheel();
    };
    const fromHex = (v) => {
      if (!Color.isHex(v)) return;
      const n = Color.norm(v.startsWith('#') ? v : '#' + v), c = Color.hexToRgb(n);
      const next = Color.rgbToHsv(c.r, c.g, c.b);
      if (next.s === 0 || next.v === 0) next.h = hsv.h; // keep hue for greys
      hsv = next;
      this.set(n);
      apply(false);
    };
    // touch the ring to turn the colour, the square to make it stronger/weaker and lighter/darker
    wheel.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const r0 = wheel.getBoundingClientRect(), d0 = Math.hypot(e.clientX - r0.left - D / 2, e.clientY - r0.top - D / 2);
      const ring = d0 >= RI - 6;
      if (ring && d0 > RO + 8) return;
      e.preventDefault();
      try { wheel.setPointerCapture(e.pointerId); } catch (_) {}
      const go = (ev) => {
        const r = wheel.getBoundingClientRect(), x = ev.clientX - r.left - D / 2, y = ev.clientY - r.top - D / 2;
        if (ring) hsv.h = ((Math.atan2(y, x) * 180 / Math.PI + 90) % 360 + 360) % 360;
        else { hsv.s = clamp((x + SQ / 2) / SQ, 0, 1); hsv.v = 1 - clamp((y + SQ / 2) / SQ, 0, 1); }
        apply();
      };
      go(e);
      const up = () => { wheel.removeEventListener('pointermove', go); wheel.removeEventListener('pointerup', up); wheel.removeEventListener('pointercancel', up); };
      wheel.addEventListener('pointermove', go); wheel.addEventListener('pointerup', up); wheel.addEventListener('pointercancel', up);
    });
    for (const t of ['touchstart', 'touchmove']) wheel.addEventListener(t, (e) => e.preventDefault(), { passive: false });
    hex.addEventListener('input', () => fromHex(hex.value.trim()));

    const swatch = (c, title) => h('button', { class: 'sw', style: { background: c }, title: title || c, onclick: () => fromHex(c) });
    const drawSw = () => {
      sw.textContent = '';
      const name = Prefs.d.palette;
      if (name === 'My colors') {
        for (const c of Prefs.d.myColors) {
          const b = swatch(c, c + ' (right-click, or touch and hold, to remove)');
          UI.hold(b, () => { Prefs.d.myColors = Prefs.d.myColors.filter((x) => x !== c); Prefs.save(); drawSw(); UI.toast('Colour removed', 1200); });
          sw.append(b);
        }
        sw.append(h('button', { class: 'sw add', title: 'Save the current colour', onclick: () => {
          if (!Prefs.d.myColors.includes(Prefs.d.color)) Prefs.d.myColors.push(Prefs.d.color);
          Prefs.save(); drawSw();
        } }, icon('plus')));
      } else for (const c of PALETTES[name] || PALETTES.Basic) sw.append(swatch(c));
    };
    const drawRecent = () => { rec.textContent = ''; for (const c of Prefs.d.recent) rec.append(swatch(c)); };
    const pal = UI.select({ options: [...Object.keys(PALETTES), 'My colors'].map((n) => [n, n]), value: Prefs.d.palette, onChange: (v) => { Prefs.d.palette = v; Prefs.save(); drawSw(); } });

    const content = h('div', { class: 'cp', style: 'display:flex;flex-direction:column;gap:10px' },
      wheel,
      h('div', { class: 'cp-row' }, old, now, hex, h('div', { class: 'grow' }),
        h('button', { class: 'ib', title: 'Pick a colour from the drawing (I)', onclick: () => { UI.closeFloat(); Tools.set('pick'); } }, icon('eyedropper'))),
      h('div', { class: 'cp-lbl' }, h('span', null, 'Palette'), pal), sw,
      Prefs.d.recent.length ? [h('div', { class: 'cp-lbl' }, h('span', null, 'Recent')), rec] : null,
    );
    drawSw(); drawRecent(); apply(false);
    UI.popover(anchor, content, '', () => { if (Prefs.d.color !== start) this.addRecent(Prefs.d.color); });
  },
};
