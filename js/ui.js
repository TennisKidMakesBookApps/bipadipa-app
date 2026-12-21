'use strict';
/* Reusable interface pieces: toast, modal dialogs, menus, popovers, progress, small controls. */
const UI = {
  /* True on a second tap of the same thing within 350 ms: a double tap (Safari on the iPad doesn't send dblclick for buttons
     reliably). Used for: double-tap a layer = its menu, double-tap a tool = its full settings (Luke, 2026-12-21). */
  twice(key) {
    const now = performance.now(), hit = !!this.lastTap && this.lastTap.key === key && now - this.lastTap.t < 350;
    this.lastTap = hit ? null : { key, t: now };
    return hit;
  },
  toast(msg, ms = 2200) {
    let t = $('#toast');
    if (!t) { t = h('div', { id: 'toast', role: 'status' }); document.body.append(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._tt);
    this._tt = setTimeout(() => t.classList.remove('show'), ms);
  },

  /* Touch and hold (finger or Apple Pencil): the iPad's right-click. Calls fn(e) after half a second
     without moving; the tap that ends the hold doesn't also click. A mouse right-click calls fn too. */
  hold(el, fn) {
    let timer = 0, start = null;
    const stop = () => { clearTimeout(timer); timer = 0; };
    el.addEventListener('pointerdown', (e) => {
      stop();
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      timer = setTimeout(() => { timer = 0; UI.held = e.pointerId; UI.heldAt = performance.now(); fn(e); }, 500);
    });
    el.addEventListener('pointermove', (e) => {
      if (timer && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) stop();
    });
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (performance.now() - (UI.heldAt || 0) > 1500) fn(e); // touch screens send this after a hold as well
    });
  },

  /* Slide a scrolling area with a finger or the Apple Pencil, the same for both (the mouse keeps its scroll bars and
     wheel). The slide follows the way it starts (sideways or up and down, when both are allowed), keeps gliding after a
     quick flick, and never taps the frame or button it started on. The area needs touch-action: none (the slide is ours).
     skip(target): a touch that starts there is left alone. claimed(): something else has taken this touch (a held frame
     or layer being moved), so it doesn't scroll. */
  PEN_SLOP: 14,
  penAt: -1e9, // when the Pencil last touched the timeline: a touch around then is the resting hand
  dragScroll(el, { x = true, y = true, skip = null, claimed = null } = {}) {
    let s = null, raf = 0, slidAt = -1e9;
    const stopGlide = () => { cancelAnimationFrame(raf); raf = 0; };
    const glide = (vx, vy) => {
      stopGlide();
      if (Math.hypot(vx, vy) < 0.05) return;
      let last = performance.now();
      const step = (now) => {
        const dt = Math.min(32, now - last), l0 = el.scrollLeft, t0 = el.scrollTop;
        last = now;
        el.scrollLeft += vx * dt; el.scrollTop += vy * dt;
        const k = Math.pow(0.995, dt); vx *= k; vy *= k; // friction
        if (Math.hypot(vx, vy) < 0.02 || (el.scrollLeft === l0 && el.scrollTop === t0)) { raf = 0; return; }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    const end = () => { s = null; el.classList.remove('sliding'); };
    el.addEventListener('pointerdown', (e) => {
      stopGlide(); // touching it stops a glide
      if (e.pointerType === 'mouse' || !e.isPrimary || (skip && skip(e.target))) { s = null; return; }
      s = { id: e.pointerId, x: e.clientX, y: e.clientY, l: el.scrollLeft, t: el.scrollTop, axis: null, vx: 0, vy: 0, at: performance.now(), lx: e.clientX, ly: e.clientY };
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!s || e.pointerId !== s.id) return;
      const dx = e.clientX - s.x, dy = e.clientY - s.y;
      if (!s.axis) {
        if (Math.hypot(dx, dy) < (e.pointerType === 'pen' ? this.PEN_SLOP : 8)) return; // a Pencil tip trembles while it is held
        if (claimed && claimed()) { s = null; return; }
        s.axis = x && y ? (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y') : x ? 'x' : 'y';
        el.classList.add('sliding');
        if (e.pointerType === 'pen') { s.x = s.lx = e.clientX; s.y = s.ly = e.clientY; return; } // start from here: no jump
      }
      const now = performance.now(), dt = Math.max(6, now - s.at), cap = (v) => clamp(v, -5, 5); // px per ms
      if (s.axis === 'x') { el.scrollLeft = s.l - dx; s.vx = cap(0.75 * ((s.lx - e.clientX) / dt) + 0.25 * s.vx); }
      else { el.scrollTop = s.t - dy; s.vy = cap(0.75 * ((s.ly - e.clientY) / dt) + 0.25 * s.vy); }
      s.at = now; s.lx = e.clientX; s.ly = e.clientY;
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    const up = (e) => {
      if (!s || e.pointerId !== s.id) return;
      if (s.axis) {
        slidAt = performance.now();
        if (e.type === 'pointerup' && slidAt - s.at < 80) glide(s.vx, s.vy);
      }
      end();
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    // the click that ends a slide doesn't press anything
    el.addEventListener('click', (e) => { if (performance.now() - slidAt < 400) { e.stopPropagation(); e.preventDefault(); } }, true);
    return { sliding: () => !!(s && s.axis), stop: () => { stopGlide(); end(); } };
  },

  modal({ title, body, buttons = [], cls = '', onClose, dismiss = true }) {
    const opener = document.activeElement;
    let closed = false;
    const close = (v) => {
      if (closed) return;
      closed = true;
      back.remove();
      document.removeEventListener('keydown', key, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      if (onClose) onClose(v);
    };
    const foot = buttons.length ? h('div', { class: 'm-foot' }, buttons.map((b) => h('button', {
      class: b.primary ? 'primary' : 'btn' + (b.danger ? ' danger' : ''),
      onclick: async () => { const r = b.onClick ? await b.onClick() : undefined; if (r !== false) close(b.value); },
    }, b.label))) : null;
    const box = h('div', { class: 'modal ' + cls, role: 'dialog', tabindex: -1, 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'm-head' }, h('h2', null, title), h('button', { class: 'ib', title: 'Close', onclick: () => close(null) }, icon('close'))),
      h('div', { class: 'm-body' }, body),
      foot);
    const back = h('div', { class: 'backdrop' }, box);
    back.addEventListener('pointerdown', (e) => { if (e.target === back && dismiss) close(null); });
    const key = (e) => {
      if (this._float || back !== $$('.backdrop').pop()) return;
      if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); close(null); }
      if (e.key !== 'Tab') return;
      const items = $$('button:enabled,input:enabled,textarea:enabled,select:enabled,summary,[tabindex="0"]', box).filter((node) => node.getClientRects().length);
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', key, true);
    $('#layer-root').append(back);
    (box.querySelector('[autofocus]') || box).focus({ preventScroll: true });
    return { close, el: box };
  },
  confirm(title, msg, ok = 'OK', danger = false) {
    return new Promise((res) => this.modal({
      title, body: h('p', null, msg),
      buttons: [{ label: 'Cancel', value: false }, { label: ok, primary: !danger, danger, value: true }],
      onClose: (v) => res(v === true),
    }));
  },
  prompt(title, value = '', ok = 'Save') {
    return new Promise((res) => {
      const inp = h('input', { type: 'text', class: 'inp', value, autofocus: true, maxlength: 80 });
      const m = this.modal({ title, body: inp, buttons: [{ label: 'Cancel', value: null }, { label: ok, primary: true, value: 'ok' }], onClose: (v) => res(v === 'ok' ? inp.value.trim() : null) });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.close('ok'); });
      setTimeout(() => inp.select(), 50);
    });
  },
  alert(title, msg) {
    return new Promise((resolve) => this.modal({ title, body: h('p', null, msg),
      buttons: [{ label: 'OK', primary: true, value: true }], onClose: resolve }));
  },

  /* items: [{label, icon, onClick, danger, disabled, checked, hint}] or '-' */
  menu(anchor, items) {
    // tapping the same button again closes it, so nothing is open (Luke)
    if (anchor instanceof Element && this.floatOpenFor(anchor)) { this.closeFloat(); return; }
    this.closeFloat();
    const m = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => it === '-' ? h('div', { class: 'sep' }) : h('button', {
      class: 'mi' + (it.danger ? ' danger' : '') + (it.checked ? ' on' : ''), disabled: !!it.disabled, role: 'menuitem',
      onclick: () => { this.closeFloat(); if (it.onClick) it.onClick(); },
    }, it.icon ? icon(it.checked ? 'check' : it.icon) : h('span', { class: 'ic' }), h('span', { class: 'ml' }, it.label), it.hint ? h('span', { class: 'mh' }, it.hint) : null)));
    this.showFloat(m, anchor);
  },
  popover(anchor, content, cls = '', onClose) {
    if (anchor instanceof Element && this.floatOpenFor(anchor)) { this.closeFloat(); return { close() {}, el: h('div') }; }
    this.closeFloat();
    const m = h('div', { class: 'pop ' + cls }, content);
    this.showFloat(m, anchor, onClose);
    return { close: () => this.closeFloat(), el: m };
  },
  showFloat(m, anchor, onClose) {
    document.body.append(m);
    const place = () => {
      const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
      const mw = m.offsetWidth, mh = m.offsetHeight;
      let x = r.left, y = r.bottom + 6;
      if (x + mw > innerWidth - 8) x = r.right - mw;
      if (y + mh > innerHeight - 8 && r.top > innerHeight - r.bottom) y = r.top - mh - 6;
      m.style.left = Math.max(8, Math.min(x, innerWidth - mw - 8)) + 'px';
      m.style.top = Math.max(8, Math.min(y, innerHeight - mh - 8)) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(m);
    window.addEventListener('resize', place);
    const off = (e) => { if (e.pointerType === 'touch' && performance.now() - this.penAt < 700) return; if (!m.contains(e.target) && !(anchor instanceof Element && anchor.contains(e.target))) this.closeFloat(); };
    const menu = m.getAttribute('role') === 'menu';
    const key = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopImmediatePropagation(); this.closeFloat();
        return;
      }
      if (!menu || !m.contains(e.target)) return;
      const items = $$('button:enabled', m), index = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopImmediatePropagation();
        items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.stopPropagation();
      }
    };
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', key, true);
    this._float = { m, off, key, onClose, anchor, observer, place };
    if (menu) m.querySelector('button:enabled')?.focus({ preventScroll: true });
  },
  closeFloat() {
    const f = this._float;
    if (!f) return;
    this._float = null;
    const restore = f.m.contains(document.activeElement);
    f.m.remove();
    f.observer.disconnect();
    window.removeEventListener('resize', f.place);
    document.removeEventListener('pointerdown', f.off, true);
    document.removeEventListener('keydown', f.key, true);
    if (restore && f.anchor instanceof HTMLElement && f.anchor.isConnected) f.anchor.focus({ preventScroll: true });
    if (f.onClose) f.onClose();
  },
  floatOpenFor(anchor) { return this._float && this._float.anchor === anchor; },

  progress(title, note = '') {
    const fill = h('i'), txt = h('div', { class: 'ptxt' }, note);
    let cancelled = false;
    const m = this.modal({
      title, body: h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, h('div', { class: 'bar' }, fill), txt),
      buttons: [{ label: 'Cancel', onClick: () => { cancelled = true; } }], dismiss: false,
      onClose: () => { cancelled = true; },
    });
    return {
      set(f, t) { fill.style.width = (clamp(f, 0, 1) * 100).toFixed(1) + '%'; if (t != null) txt.textContent = t; },
      close() { cancelled = cancelled || false; const was = cancelled; m.close(); cancelled = was; },
      get cancelled() { return cancelled; },
    };
  },

  /* ---------- small controls ---------- */
  slider({ label, min, max, step = 1, value, fmt, onInput, width }) {
    const out = h('span', { class: 'sv' });
    const inp = h('input', { type: 'range', min, max, step, value });
    if (width) inp.style.width = width + 'px';
    const show = () => (out.textContent = fmt ? fmt(+inp.value) : inp.value);
    inp.addEventListener('input', () => { show(); onInput(+inp.value); });
    show();
    const el = h('label', { class: 'sl' }, label ? h('span', { class: 'sk' }, label) : null, inp, out);
    el.set = (v) => { inp.value = v; show(); };
    return el;
  },
  toggle({ label, value, onChange, title }) {
    const b = h('button', { class: 'tg' + (value ? ' on' : ''), title, 'aria-pressed': String(!!value) }, h('i'), label);
    b.addEventListener('click', () => { value = !value; b.classList.toggle('on', value); b.setAttribute('aria-pressed', String(value)); onChange(value); });
    return b;
  },
  /* options: [[value, label, iconName?, title?]] */
  seg({ options, value, onChange, cls = '' }) {
    const wrap = h('div', { class: 'seg ' + cls, role: 'radiogroup' });
    for (const [v, label, ic, title] of options) {
      const b = h('button', { class: v === value ? 'on' : '', title: title || (ic ? label : null), role: 'radio', 'aria-checked': String(v === value) }, ic ? icon(ic) : null, ic && !cls.includes('labels') ? null : label);
      b.addEventListener('click', () => {
        $$('button', wrap).forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); });
        b.classList.add('on'); b.setAttribute('aria-checked', 'true');
        onChange(v);
      });
      wrap.append(b);
    }
    return wrap;
  },
  select({ options, value, onChange }) {
    const s = h('select', { class: 'inp sel' }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
    s.addEventListener('change', () => onChange(s.value));
    return s;
  },
  field(label, ...controls) { return h('div', { class: 'field' }, h('span', { class: 'fl' }, label), ...controls); },
};

/* Vertical slider (brush size / opacity), like the ones beside the toolbar. */
function VSlider({ label, min, max, value, curve = 1, fmt, onInput, round = (v) => v }) {
  const track = h('div', { class: 'vs-track', role: 'slider', tabindex: 0, 'aria-label': label }, h('div', { class: 'vs-fill' }), h('div', { class: 'vs-knob' }));
  const out = h('div', { class: 'vs-val' });
  const el = h('div', { class: 'vs', title: label }, out, track, h('div', { class: 'vs-label' }, label));
  let v = value;
  const toT = (val) => Math.pow(clamp((val - min) / (max - min), 0, 1), 1 / curve);
  const fromT = (t) => round(min + (max - min) * Math.pow(t, curve));
  const draw = () => { track.style.setProperty('--t', toT(v)); out.textContent = fmt(v); track.setAttribute('aria-valuenow', v); };
  const setT = (t) => { v = fromT(clamp(t, 0, 1)); draw(); onInput(v); };
  const fromY = (cy) => { const r = track.getBoundingClientRect(); setT(1 - (cy - r.top) / r.height); };
  track.addEventListener('pointerdown', (e) => {
    track.setPointerCapture(e.pointerId);
    fromY(e.clientY);
    const mv = (ev) => fromY(ev.clientY);
    const up = () => { track.removeEventListener('pointermove', mv); track.removeEventListener('pointerup', up); track.removeEventListener('pointercancel', up); };
    track.addEventListener('pointermove', mv);
    track.addEventListener('pointerup', up);
    track.addEventListener('pointercancel', up);
  });
  el.addEventListener('wheel', (e) => { e.preventDefault(); setT(toT(v) + (e.deltaY < 0 ? 0.03 : -0.03)); }, { passive: false });
  track.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { setT(toT(v) + 0.02); e.preventDefault(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { setT(toT(v) - 0.02); e.preventDefault(); }
  });
  el.set = (val) => { v = val; draw(); };
  el.enable = (on) => el.classList.toggle('dis', !on);
  draw();
  return el;
}

/* The tap that ends a touch-and-hold (UI.hold) must not also click what is under it. */
window.addEventListener('pointerup', (e) => { if (UI.held === e.pointerId) { UI.held = null; UI.swallowUntil = performance.now() + 400; } }, true);
window.addEventListener('click', (e) => {
  if (performance.now() < (UI.swallowUntil || 0)) { UI.swallowUntil = 0; e.stopPropagation(); e.preventDefault(); }
}, true);
