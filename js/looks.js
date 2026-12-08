'use strict';
/* The app's colours (Luke, 2026-12-06): Preferences → Colours. Pick a set, or your own colour for what is behind the
   drawing, the bars and menus, and the buttons. Never the drawing itself. Saved in Prefs.d.look; applied as the CSS
   colour variables (style.css :root), the rest of each set worked out from those three. */
const Looks = {
  SETS: [
    { id: 'night', name: 'Night', desk: '#191a23', panel: '#22232e', accent: '#b9a5ff' }, // style.css :root
    { id: 'day', name: 'Day', desk: '#d8dde7', panel: '#f7f8fb', accent: '#7053bb' },     // style.css html.light
    { id: 'black', name: 'Black', desk: '#000000', panel: '#141414', accent: '#f2f2f2' },
    { id: 'ocean', name: 'Ocean', desk: '#0c1625', panel: '#152338', accent: '#5fb4ff' },
    { id: 'forest', name: 'Forest', desk: '#101912', panel: '#1a281e', accent: '#5fd68a' },
    { id: 'candy', name: 'Candy', desk: '#29152f', panel: '#3a2043', accent: '#ff8fcf' },
    { id: 'sunset', name: 'Sunset', desk: '#22150f', panel: '#33211a', accent: '#ff9a4d' },
    { id: 'paper', name: 'Paper', desk: '#e9e1cf', panel: '#fbf7ee', accent: '#c2562b' },
  ],
  VARS: ['--desk', '--panel', '--panel-2', '--raise', '--line', '--line-2', '--ink', '--ink-2', '--ink-3', '--flag', '--flag-ink', '--flag-soft', '--blue'],

  /* The colours in use: { id, desk, panel, accent }. Before there were sets, Preferences had Dark / Light. */
  get() {
    const l = Prefs.d.look || {};
    if (l.id === 'mine' && l.desk && l.panel && l.accent) return l;
    return this.SETS.find((x) => x.id === l.id) || this.SETS[Prefs.d.theme === 'light' ? 1 : 0];
  },
  set(look) {
    Prefs.d.look = { id: look.id, desk: look.desk, panel: look.panel, accent: look.accent };
    Prefs.d.theme = this.isLight(look.panel) ? 'light' : 'dark';
    Prefs.save();
    this.apply();
  },
  /* Change one colour: it becomes your own set. */
  change(key, value) { this.set({ ...this.get(), [key]: value, id: 'mine' }); },

  rgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; },
  hex(c) { return '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join(''); },
  mix(a, b, t) { const x = this.rgb(a), y = this.rgb(b); return this.hex(x.map((v, i) => v + (y[i] - v) * t)); },
  isLight(hex) { const [r, g, b] = this.rgb(hex); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55; },

  apply() {
    const root = document.documentElement, L = this.get(), light = this.isLight(L.panel);
    root.classList.toggle('light', light);
    for (const v of this.VARS) root.style.removeProperty(v);
    if (L.id === 'night' || L.id === 'day') return; // the stylesheet's own colours
    const ink = light ? '#1c2333' : '#f3f0f9', [ar, ag, ab] = this.rgb(L.accent);
    const vars = {
      '--desk': L.desk, '--panel': L.panel,
      '--panel-2': this.mix(L.panel, ink, 0.05),
      '--raise': light ? this.mix(L.panel, '#ffffff', 0.7) : this.mix(L.panel, ink, 0.11),
      '--line': this.mix(L.panel, ink, light ? 0.13 : 0.1),
      '--line-2': this.mix(L.panel, ink, light ? 0.26 : 0.24),
      '--ink': ink, '--ink-2': this.mix(ink, L.panel, 0.22), '--ink-3': this.mix(ink, L.panel, 0.4),
      '--flag': L.accent, '--flag-ink': this.isLight(L.accent) ? '#1b1526' : '#ffffff',
      '--flag-soft': `rgba(${ar}, ${ag}, ${ab}, .15)`, '--blue': L.accent,
    };
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  },

  /* Preferences → Colours. */
  control() {
    const wrap = h('div', { class: 'looks' });
    const draw = () => {
      const cur = this.get();
      const sets = h('div', { class: 'looks-sets' }, this.SETS.map((x) => h('button', {
        class: 'looks-set' + (cur.id === x.id ? ' on' : ''), title: x.name, 'aria-pressed': String(cur.id === x.id),
        onclick: () => { this.set(x); draw(); },
      }, h('span', { class: 'looks-sw' }, h('i', { style: { background: x.desk } }), h('i', { style: { background: x.panel } }), h('i', { style: { background: x.accent } })), h('span', null, x.name))));
      const pick = (label, key) => h('label', { class: 'looks-pick' }, h('input', { type: 'color', value: cur[key], oninput: (e) => this.change(key, e.target.value), onchange: () => draw() }), label);
      wrap.replaceChildren(sets, h('div', { class: 'looks-picks' }, pick('Behind the drawing', 'desk'), pick('Bars and menus', 'panel'), pick('Buttons', 'accent')),
        cur.id === 'mine' ? h('p', { class: 'looks-note' }, 'Your own colours') : null);
    };
    draw();
    return UI.field('Colours', wrap);
  },
};
