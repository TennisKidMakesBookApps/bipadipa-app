'use strict';

const SIZE_PRESETS = [
  ['Widescreen HD', 1920, 1080], ['Widescreen', 1280, 720], ['Square', 1080, 1080],
  ['Tall', 1080, 1920], ['Classic 4:3', 1440, 1080], ['Small 4:3', 800, 600],
  ['Small square', 512, 512], ['Pixel art', 256, 256], ['Tiny pixel art', 64, 64],
];

/* A little paper flipbook with three positions of a jumping rabbit. Decorative art only. */
function flipbookArt() {
  return h('div', { class: 'studio-art', 'aria-hidden': 'true', html: `
    <svg viewBox="0 0 460 240" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="book-halftone" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".75" fill="#282135" opacity=".28"/></pattern>
        <g id="rabbit" stroke-linecap="round" stroke-linejoin="round">
          <path d="M-31 10C-41 12-44 7-41 2Q-39-2-32 0C-28-12-14-16 1-13Q9-19 17-20C12-29 3-41 6-43C11-49 24-32 31-23C27-32 22-44 25-45C31-47 40-31 41-21C51-19 55-14 59-8Q64-5 61-2Q56 3 47 4L55 13Q56 17 51 16Q40 12 35 7C26 12 16 15 9 15C4 23-2 28-13 26L-31 23Q-34 21-29 18L-15 16" fill="currentColor" stroke="#30283a" stroke-width="2.5"/>
          <path d="M-4 4C-12 3-18 9-19 14M13-36l11 12M30-38l5 13M44-3l4 1m-6 2 4 1" stroke="#77677c" stroke-width="1.4"/>
          <circle cx="48" cy="-12" r="2" fill="#30283a"/><path d="m57-7 5 2-3 2Z" fill="#30283a"/>
        </g>
      </defs>
      <g stroke="#514069" stroke-linecap="round">
        <path d="m35 176-9 2m14 4-17 7m19-1-6 5M381 43l9-8m-1 17 16-5m-14 15 8 1" stroke-width="2.3"/>
        <path d="M43 80q8-15 23-16m-5-3 8 2-4 6M400 163q14 9 17 21m-5-4 6 7 2-9" stroke-width="1.5"/>
      </g>
      <g transform="translate(84 39) rotate(-7 146 81)">
        <path d="m-5 32 258-21 41 135-32 25-269 9z" fill="#382e4e" opacity=".28" transform="translate(9 9)"/>
        <g stroke="#33293d" stroke-width="2.1" stroke-linejoin="round">
          <path d="m-6 29 267-17 32 131-32 27-267 7z" fill="#65567e"/>
          <path d="m-8 24 268-15 32 132-31 23-266 8z" fill="#e6dbeb"/>
          <path d="m-7 22 267-17 31 133-30 21-266 8z" fill="#a89bb6"/>
          <path d="m-6 18 265-17 33 133-31 20-265 8z" fill="#fff1df"/>
          <path d="M-5 15 252-4l14 7 25 127-31 19-263 9z" fill="#c7bad0"/>
          <path d="M-4 11 253-8q10 37 24 75 9 28 16 58-16 3-33 16L-2 153z" fill="#fff4e5"/>
          <path d="M293 125q-19 0-26 1l-7 15" fill="#e3d3df"/>
        </g>
        <path d="m16 29 226-16m-221 120 227-9" stroke="#d1bfc9" stroke-width="1.1"/>
        <g fill="#9c8ba4" opacity=".6"><ellipse cx="43" cy="116" rx="16" ry="2.5"/><ellipse cx="107" cy="114" rx="19" ry="2"/><ellipse cx="191" cy="109" rx="25" ry="2.2"/></g>
        <g transform="translate(44 99) scale(.43 .46) rotate(-17)" opacity=".58" color="#d7cbe2"><use href="#rabbit"/></g>
        <path d="M58 90Q71 65 89 62m33-3 20-2" stroke="#a699b2" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="3 5"/>
        <g transform="translate(106 77) scale(.58) rotate(-16)" opacity=".75" color="#c7aedc"><use href="#rabbit"/></g>
        <g transform="translate(186 77) rotate(4) scale(.95)" color="#cdb4eb"><use href="#rabbit"/></g>
        <g stroke="#6d597c" stroke-linecap="round" stroke-width="1.6"><path d="m147 68-10 1m11 4-15 3m19 2-8 2"/></g>
        <g fill="#e2d1dc" stroke="#897a92" stroke-width=".85"><ellipse cx="80" cy="11" rx="9" ry="3"/><ellipse cx="129" cy="7" rx="3.8" ry="3"/><ellipse cx="177" cy="4" rx="9" ry="3"/></g>
      </g>
      <path d="M313 209q38-4 58-15l4 9q-25 15-62 17z" fill="url(#book-halftone)"/>
    </svg>` });
}

const Gallery = {
  urls: [],
  request: 0,
  async show() {
    const request = ++this.request;
    Editor.showScreen('gallery');
    const gallery = $('#gallery');
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
    const preferences = h('button', { class: 'studio-prefs', title: 'Preferences', 'aria-label': 'Preferences', onclick: () => Editor.preferences() }, icon('settings'));
    const header = h('header', { class: 'studio-header' }, h('div', { class: 'studio-header-inner' },
      h('div', { class: 'studio-brand' }, h('span', { class: 'studio-logo' }, icon('logo')), APP_NAME), preferences));
    const intro = h('section', { class: 'studio-intro', 'aria-labelledby': 'studio-title' },
      h('div', { class: 'studio-intro-content' },
        h('h1', { id: 'studio-title' }, 'Your animations'),
        h('p', null, 'Your projects save automatically as you draw.'),
        h('p', { class: 'studio-version' }, 'Version ' + APP_VERSION),
        (() => { // the last save problem of the past week, so it can be found out (Saver.log)
          let a = []; try { a = JSON.parse(localStorage.getItem(Saver.PROBLEMS) || '[]'); } catch (_) {}
          const last = a[a.length - 1];
          return last && Date.now() - Date.parse(last.t) < 7 * 86400000 ? h('p', { class: 'studio-version studio-saveproblem' }, 'Last save problem: ' + new Date(last.t).toLocaleString() + ': ' + last.msg) : null;
        })(),
        // iPad and PC keep the same animations (animsync.js); the key is the photo library's
        Pictures.key() ? h('p', { class: 'studio-sync' + (AnimSync.failed ? ' bad' : ''), onclick: () => Pictures.setup() }, AnimSync.state || 'Animations sync with your other devices')
          : h('button', { class: 'studio-sync-btn', onclick: () => Pictures.setup() }, 'Sync animations with iPad and PC'),
        h('div', { class: 'studio-actions' },
          h('button', { class: 'studio-new g-new', onclick: () => this.newProject() }, icon('plus'), 'New animation'),
          h('button', { class: 'studio-import', title: 'Open a .bipa project file or a backup', onclick: () => this.importFile() }, icon('folder'), 'Open project'),
          h('button', { class: 'studio-import studio-backup', title: 'Save every animation in one file (put it in Files or on the PC)', onclick: () => Exporter.backupAll() }, icon('download'), 'Back up all')),
        (() => { // when the last backup was made on this device
          const t = +localStorage.getItem(Exporter.BACKED_UP) || 0, days = t ? Math.floor((Date.now() - t) / 86400000) : -1;
          return h('p', { class: 'studio-version' + (days < 0 || days >= 3 ? ' studio-saveproblem' : '') }, t ? 'Last backup: ' + fmtDate(t) : 'No backup on this device yet: tap Back up all and save it to Files');
        })()),
      flipbookArt());
    const projects = h('section', { class: 'studio-projects', 'aria-labelledby': 'studio-recent' });
    gallery.replaceChildren(header, h('main', { class: 'studio-content' }, intro, projects));
    if (!this.syncing && !AnimSync.busy) { this.syncing = true; setTimeout(() => { this.syncing = false; AnimSync.sync(); }, 300); }
    let list = [];
    try { list = await DB.listIndex(); }
    catch (e) {
      if (request === this.request) projects.append(h('p', { class: 'g-warn', role: 'alert' }, 'Project storage is unavailable. You can still export your drawings as images.'));
    }
    if (request !== this.request) return;
    list = list.filter((item) => !item.character); // characters are in the Characters list in the editor
    list.sort((a, b) => b.modified - a.modified);
    const title = h('h2', { id: 'studio-recent' }, 'Recent projects');
    projects.append(h('div', { class: 'studio-section-heading' }, title,
      list.length ? h('span', { class: 'studio-count', 'aria-label': list.length + ' projects' }, list.length) : null));
    if (list.length) {
      const grid = h('div', { class: 'project-grid' });
      for (const item of list) grid.append(this.card(item, request));
      projects.append(grid);
    } else {
      projects.append(h('div', { class: 'studio-empty' }, icon('frames'), 'No projects yet'));
    }
  },
  card(item, request) {
    const image = h('img', { alt: '', class: 'hidden' });
    const preview = h('div', { class: 'project-thumb' }, icon('film'), image);
    DB.getThumb(item.id).then((blob) => {
      if (!blob || request !== this.request) return;
      const url = URL.createObjectURL(blob);
      this.urls.push(url);
      image.src = url;
      image.classList.remove('hidden');
      preview.firstElementChild.classList.add('hidden');
    }).catch(() => {});
    const mode = Modes.get(item.mode);
    const format = mode ? mode.name : item.width + ' × ' + item.height;
    const card = h('button', { class: 'project-open', 'aria-label': 'Open ' + item.name, onclick: () => Editor.open(item.id) },
      preview, h('span', { class: 'project-name' }, item.name), h('span', { class: 'project-meta' }, format + ' · ' + item.fps + ' fps'),
      h('span', { class: 'project-meta' }, item.frames + (item.frames === 1 ? ' frame' : ' frames') + ' · ' + fmtDate(item.modified)));
    const more = h('button', { class: 'project-more', title: 'Project options', 'aria-label': 'Options for ' + item.name, onclick: (e) => this.cardMenu(e.currentTarget, item) }, icon('more'));
    return h('article', { class: 'project-card' }, card, more);
  },
  cardMenu(anchor, it) {
    UI.menu(anchor, [
      { label: 'Rename', icon: 'text', onClick: async () => {
        const name = await UI.prompt('Rename animation', it.name);
        if (name) { await DB.renameProject(it.id, name); this.show(); }
      } },
      { label: 'Duplicate', icon: 'duplicate', onClick: async () => { await DB.duplicateProject(it.id, it.name + ' copy'); this.show(); } },
      { label: 'Save project file', icon: 'download', onClick: () => Exporter.saveProjectFile(it.id) },
      '-',
      { label: 'Delete', icon: 'trash', danger: true, onClick: async () => {
        if (await UI.confirm('Delete animation?', '"' + it.name + '" will be permanently deleted from your projects.', 'Delete', true)) {
          await DB.deleteProject(it.id); this.show();
        }
      } },
    ]);
  },
  /* Website copy only (the iPad): the example animation goes into the projects once, by itself. Deleting it is for good. */
  async addExample() {
    if (!/^https?:/.test(location.protocol) || window.chrome?.webview || Prefs.d.exampleAdded || this.adding) return;
    this.adding = true;
    try {
      const get = async (name, type) => {
        const r = await fetch('examples/' + name);
        // offline, the saved copy of the app answers with its own page instead of the file
        if (!r.ok || /html/.test(r.headers.get('content-type') || '')) throw new Error('not reachable');
        return new Blob([await r.arrayBuffer()], { type });
      };
      const id = await Exporter.openProjectFile(await get('park-scene.bipa', 'application/zip'));
      Prefs.d.exampleAdded = true;
      Prefs.save();
      await get('park-scene.png', 'image/png').then((pic) => DB.putThumb(id, pic)).catch(() => {});
      if (!Doc.p && !$('#gallery').classList.contains('hidden')) this.show();
    } catch (e) { console.warn('The example animation was not added (it tries again next time)', e); }
    this.adding = false;
  },
  async importFile() {
    const [file] = await pickFiles('.bipa,.zip,application/zip');
    if (!file) return;
    try {
      const id = await Exporter.openProjectFile(file);
      if (!id) return; // a backup of all animations: they are in the list now
      UI.toast('Project opened');
      Editor.open(id);
    } catch (e) { UI.alert('Could not open that file', e.message); }
  },
  async newProject() {
    let n = 1;
    try {
      const names = new Set((await DB.listIndex()).map((project) => project.name));
      while (names.has('Animation ' + n)) n++;
    } catch (_) {}
    const last = Prefs.d.lastMode;
    const defaultMode = Modes.get(last) || last === 'custom' ? last : 'youtube';
    const st = { mode: defaultMode, fps: 12, background: 'white' };
    const name = h('input', { class: 'inp', type: 'text', maxlength: 80, value: 'Animation ' + n });
    const field = (label, input) => h('label', { class: 'create-field' }, h('span', null, label), input);
    const mode = UI.select({
      options: [...MODES.map((m) => [m.id, m.name]), ['custom', 'Custom canvas']],
      value: st.mode, onChange: (value) => { st.mode = value; drawSize(); },
    });
    const width = h('input', { class: 'inp', type: 'number', inputmode: 'numeric', min: 16, max: 8192, required: true, value: 1920 });
    const height = h('input', { class: 'inp', type: 'number', inputmode: 'numeric', min: 16, max: 8192, required: true, value: 1080 });
    const size = UI.select({
      options: [...SIZE_PRESETS.map(([label, w, h], i) => [i, label + ' · ' + w + ' × ' + h]), ['manual', 'Custom dimensions']],
      value: 0, onChange: (value) => {
        if (value !== 'manual') { const [, w, hh] = SIZE_PRESETS[+value]; width.value = w; height.value = hh; }
        drawSize();
      },
    });
    for (const dimension of [width, height]) dimension.addEventListener('input', () => { size.value = 'manual'; drawSize(); });
    const custom = h('div', { class: 'create-custom' }, field('Size preset', size),
      h('div', { class: 'create-dimensions' }, field('Width (px)', width), field('Height (px)', height)));
    const dimensions = h('div', { class: 'create-size-readout' });
    const drawSize = () => {
      const selected = Modes.get(st.mode);
      custom.hidden = !!selected;
      const w = selected ? selected.w : +width.value, hh = selected ? selected.h : +height.value;
      dimensions.replaceChildren();
      if (w > 0 && hh > 0) dimensions.append(Modes.glyph(w, hh, selected ? selected.kind : 'custom', 19), w + ' × ' + hh + ' px');
    };
    drawSize();
    const readout = h('span', { class: 'create-summary' });
    const fps = UI.select({ options: [6, 8, 12, 15, 24, 30, 60].map((v) => [v, v + ' fps']), value: 12,
      onChange: (value) => { st.fps = +value; refreshAdvanced(); } });
    const colour = h('input', { type: 'color', value: '#ffffff', 'aria-label': 'Custom background colour' });
    const backgrounds = [['white', 'White'], ['paper', 'Paper'], ['transparent', 'Transparent'], ['custom', 'Custom colour']];
    const background = UI.select({ options: backgrounds, value: 'white', onChange: (value) => { st.background = value; refreshAdvanced(); } });
    const refreshAdvanced = () => {
      colour.hidden = st.background !== 'custom';
      readout.textContent = st.fps + ' fps · ' + backgrounds.find(([id]) => id === st.background)[1];
    };
    refreshAdvanced();
    const advanced = h('details', { class: 'create-advanced' },
      h('summary', null, icon('chevron-right'), h('span', null, 'Timing & background'), readout),
      h('div', { class: 'create-settings' }, field('Frame rate', fps), h('div', { class: 'create-background' }, field('Background', background), colour)));
    const modal = UI.modal({
      title: 'New animation', cls: 'create-modal',
      body: h('div', { class: 'create-form' }, field('Project name', name), field('Canvas format', mode), dimensions, custom, advanced),
      buttons: [{ label: 'Cancel' }, { label: 'Create animation', primary: true, onClick: () => {
        const m = Modes.get(st.mode);
        if (!m && (!width.reportValidity() || !height.reportValidity())) return false;
        const bg = st.background === 'custom' ? colour.value : st.background === 'paper' ? '#f6f1e4' : '#ffffff';
        Prefs.d.lastMode = st.mode; Prefs.save();
        Editor.create({ name: name.value.trim() || 'Animation ' + n, width: m ? m.w : +width.value,
          height: m ? m.h : +height.value, fps: st.fps, bg, transparent: st.background === 'transparent', mode: m ? m.id : null });
      } }],
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('.m-foot .primary', modal.el).click(); } });
    if (matchMedia('(pointer:fine)').matches) name.addEventListener('focus', () => name.select(), { once: true });
    else mode.setAttribute('autofocus', '');
  },
};

