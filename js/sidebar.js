'use strict';
/* The quick settings column on the right of the drawing (tools are on the left), like FlipaClip:
   the picked tool's tip, size and opacity as tall sliders, and the colour. Changing them here or in the full
   settings panel (tap the picked tool again) keeps both the same: OptionsBar saves → Editor.updateToolSummary
   → SideBar.render. */
const SideBar = {
  /* Whose settings the bar shows: the ruler draws with the pen's tip, size and opacity (Luke: "it is just whatever
     the pen is"), so with the ruler picked the bar changes the pen. */
  owner() { return Tools.id === 'ruler' ? 'brush' : Tools.id; },
  init(swatch, tools = []) {
    this.el = $('#sidebar');
    this.rack = h('div', { class: 'qs-rack' });
    this.tip = h('button', { class: 'qs-tip', title: 'Brush tip', onclick: (e) => this.tipMenu(e.currentTarget) }, icon('brush'), h('span'));
    this.size = this.slider('Size', 'size', 1, 250, (v) => Math.round(v) + '', 1);
    this.opacity = this.slider('Opacity', 'opacity', 0.01, 1, (v) => Math.round(v * 100) + '%', 0);
    this.swatch = swatch;
    swatch.classList.add('qs-swatch');
    this.toolsSep = h('div', { class: 'qs-sep' });
    // Between: the app draws the frames between two drawings on this layer (tween.js)
    this.tween = h('button', { class: 'qs-chars', title: 'Between: draws the frames in between two of your drawings on this layer', 'aria-label': 'Draw in-betweens',
      onclick: (e) => Tween.run(e.currentTarget) }, icon('tween'), h('span', null, 'Between'));
    this.rack.append(this.tip, this.size.el, this.opacity.el, swatch, this.toolsSep, ...tools, Characters.button);
    Characters.button.after(this.tween); // Between sits right below Characters (Luke, 2026-12-07)
    this.el.append(this.rack);
    Bars.movable(this.rack, 'quick');
    Bars.movable($('#toolbar .tool-rack'), 'tools');
    Bus.on('tool', () => this.render());
    this.render();
  },
  /* A tall slider: drag up for more, evenly from end to end (Luke, 2026-12-17: "grow linearly so it is smooth everywhere").
     perPx > 0: the track is far too short for that many values (45 px for 250 sizes), so a drag counts how far the finger
     moves (perPx for each px, it may go past the track) from the value it had; a tap on the track still goes there. */
  slider(label, key, min, max, fmt, perPx) {
    const value = h('b'), fill = h('i'), knob = h('span', { class: 'qs-knob' });
    const track = h('div', { class: 'qs-track' }, fill, knob);
    const el = h('div', { class: 'qs-slider', title: label, role: 'slider', 'aria-label': label, tabindex: '0' }, value, track, h('small', null, label));
    const toT = (v) => (v - min) / (max - min), fromT = (t) => min + (max - min) * clamp(t, 0, 1), nudge = perPx || (max - min) * 0.03;
    const show = (v) => {
      const t = toT(v);
      value.textContent = fmt(v);
      // the knob stays inside the track (its middle runs from 9px to the height minus 9px)
      fill.style.height = `calc(9px + ${t} * (100% - 18px))`;
      knob.style.bottom = `calc(${t} * (100% - 18px))`;
      el.setAttribute('aria-valuetext', fmt(v));
    };
    const set = (v) => {
      const s = Prefs.tool(this.owner());
      if (!s || !(key in s)) return;
      s[key] = key === 'size' ? Math.max(1, Math.round(v * 2) / 2) : Math.round(v * 100) / 100;
      Prefs.save();
      show(s[key]);
      if (key === 'size') Stage.dirtyOverlay();
      if (Editor.optionsOpen) OptionsBar.render(); // the full settings panel shows the same value
    };
    const at = (e) => { const r = track.getBoundingClientRect(); return fromT(1 - (e.clientY - r.top) / r.height); };
    el.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      el.classList.add('on');
      const s0 = Prefs.tool(this.owner()), k = knob.getBoundingClientRect();
      let raw = s0 && key in s0 ? s0[key] : min, y = e.clientY, moved = false;
      if (!perPx) set(at(e));
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (!perPx) { set(at(ev)); return; }
        if (!moved) { if (Math.abs(ev.clientY - e.clientY) < 3) return; moved = true; y = ev.clientY; return; }
        raw = clamp(raw + (y - ev.clientY) * perPx, min, max); y = ev.clientY;
        set(raw);
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        // a tap: go there (not on the knob itself, where a tap would only knock the size off)
        if (perPx && !moved && ev.type === 'pointerup' && (e.clientY < k.top - 4 || e.clientY > k.bottom + 4)) set(at(e));
        el.classList.remove('on');
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
    el.addEventListener('wheel', (e) => { e.preventDefault(); const s = Prefs.tool(this.owner()); if (s && key in s) set(clamp(s[key] - Math.sign(e.deltaY) * nudge, min, max)); }, { passive: false });
    el.addEventListener('keydown', (e) => {
      const s = Prefs.tool(this.owner()), d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
      if (s && key in s && d) { e.preventDefault(); set(clamp(s[key] + d * nudge, min, max)); }
    });
    for (const t of ['touchstart', 'touchmove']) el.addEventListener(t, (e) => e.preventDefault(), { passive: false });
    return { el, show, key };
  },
  types() { return Tools.id === 'eraser' ? ERASER_TYPES : BRUSH_TYPES; },
  tipMenu(anchor) {
    const s = Prefs.tool(this.owner()), types = this.types();
    if (!s) return;
    if (UI.floatOpenFor(anchor)) { UI.closeFloat(); return; }
    UI.menu(anchor, Object.entries(types).map(([k, v]) => ({ label: v.name, checked: s.type === k, onClick: () => {
      // a tip with its own opacity (marker...) brings it; going back to a normal tip goes back to full
      const prev = types[s.type], next = types[k];
      if (next.opacity) s.opacity = next.opacity;
      else if (prev && prev.opacity) s.opacity = 1;
      s.type = k; Prefs.save();
      this.render();
      if (Editor.optionsOpen) OptionsBar.render();
    } })));
  },
  render() {
    if (!this.el || !Tools.cur) return;
    const id = this.owner(), s = Prefs.tool(id) || {};
    const tip = id === 'brush' || id === 'eraser', size = 'size' in s && id !== 'text', opacity = 'opacity' in s;
    const colour = Tools.COLOR_TOOLS.has(id);
    this.tip.classList.toggle('hidden', !tip);
    if (tip) { const t = this.types()[s.type]; this.tip.lastChild.textContent = t ? t.name : 'Tip'; this.tip.title = 'Tip: ' + (t ? t.name : ''); }
    this.size.el.classList.toggle('hidden', !size);
    if (size) this.size.show(s.size);
    this.opacity.el.classList.toggle('hidden', !opacity);
    if (opacity) this.opacity.show(s.opacity);
    this.swatch.classList.toggle('hidden', !colour);
    // the ruler, rigging and Characters are always there, so the bar always shows
    this.toolsSep.classList.toggle('hidden', !tip && !size && !opacity && !colour);
  },
};

/* The two bars beside the drawing can be dragged anywhere by the grip at their top (Luke, 2026-12-06: "move the tabs on
   the right and left"). Where each was put is kept (Prefs.d.bars: px from its own place); it always stays on screen.
   Double-tap the grip to send it back. Only on wide screens: on a phone the tools sit in a row at the bottom. */
const Bars = {
  list: [],
  movable(rack, key) {
    if (!rack) return;
    const grip = h('div', { class: 'bar-grip', title: 'Drag to move this bar anywhere (double-tap: back to its place)', 'aria-hidden': 'true' }, h('i'));
    rack.prepend(grip);
    const b = { rack, key, grip };
    this.list.push(b);
    let lastTap = 0;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || innerWidth <= 600) return;
      e.preventDefault(); e.stopPropagation();
      const now = performance.now();
      if (now - lastTap < 350) { lastTap = 0; this.place(b, null); return; } // double-tap: home
      lastTap = now;
      try { grip.setPointerCapture(e.pointerId); } catch (_) {}
      const o = this.offset(b), x0 = e.clientX, y0 = e.clientY;
      rack.classList.add('moving');
      const move = (ev) => { if (ev.pointerId === e.pointerId) this.place(b, [o[0] + ev.clientX - x0, o[1] + ev.clientY - y0], false); };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        rack.classList.remove('moving');
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
        Prefs.save();
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    for (const t of ['touchstart', 'touchmove']) grip.addEventListener(t, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    if (!this.watching) {
      this.watching = true;
      new ResizeObserver(() => this.list.forEach((x) => this.place(x, this.offset(x), false))).observe($('#workspace'));
    }
    requestAnimationFrame(() => this.place(b, this.offset(b), false));
  },
  offset(b) { const v = (Prefs.d.bars || {})[b.key]; return Array.isArray(v) ? v : [0, 0]; },
  /* Put a bar `off` px from its own place, kept inside the drawing area. null: back home. */
  place(b, off, save = true) {
    const ws = $('#workspace').getBoundingClientRect(), r = b.rack;
    if (!Prefs.d.bars) Prefs.d.bars = {};
    if (!off || innerWidth <= 600 || !ws.width) {
      r.style.transform = ''; delete Prefs.d.bars[b.key];
      if (save) Prefs.save();
      return;
    }
    const cur = this.offset(b), box = r.getBoundingClientRect();
    const home = { left: box.left - cur[0], top: box.top - cur[1], w: box.width, h: box.height };
    // its own place is always allowed; away from it, it stays 4 px inside the drawing area
    const x = clamp(off[0], Math.min(0, ws.left + 4 - home.left), Math.max(0, ws.right - 4 - home.left - home.w));
    const y = clamp(off[1], Math.min(0, ws.top + 4 - home.top), Math.max(0, ws.bottom - 4 - home.top - home.h));
    if (Math.round(x) || Math.round(y)) Prefs.d.bars[b.key] = [Math.round(x), Math.round(y)]; else delete Prefs.d.bars[b.key];
    r.style.transform = x || y ? `translate(${Math.round(x)}px, ${Math.round(y)}px)` : '';
    if (save) Prefs.save();
  },
};
