'use strict';
/* My Pictures (Luke, 2026-12-15): the app's own little picture library, opened from the Photo button.
   - Works on every device by itself: the pictures are in this device's own storage (IndexedDB "bipadipa-pictures").
   - With a key, the iPad and the PC keep the same pictures through a PRIVATE GitHub repo (folder pictures/): added on
     one = added on the other, deleted on one = deleted on the other. The key is typed in by Luke on each device, stays
     in that device's localStorage, and is never in a project, an export or this code.
   A record: { id, name (its file name online), blob, thumb, hash (git's id of the bytes), sha (that id once it is online,
   null before), sent (when it went online), gone (deleted here, still to be deleted online), added }.
   Safety: a list that can't be read never deletes anything; only a good list that lacks a picture does. */
const Pictures = {
  api: 'https://api.github.com', owner: 'TennisKidMakesBookApps', repo: 'bipadipa-pictures', dir: 'pictures',
  MAX: 2560, KEY: 'bipadipa-pictures-key',
  state: '', failed: false, justDeleted: new Map(),

  /* ---------- this device's storage ---------- */
  db() {
    if (!this._db) {
      this._db = new Promise((res, rej) => {
        const rq = indexedDB.open('bipadipa-pictures', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('pics', { keyPath: 'id' });
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error || new Error('Storage could not be opened'));
      });
      this._db.catch(() => { this._db = null; });
    }
    return this._db;
  },
  async tx(mode, fn) {
    const db = await this.db();
    return new Promise((res, rej) => {
      const t = db.transaction('pics', mode), rq = fn(t.objectStore('pics'));
      t.oncomplete = () => res(rq && rq.result);
      t.onerror = t.onabort = () => rej(t.error || new Error('The picture could not be saved'));
    });
  },
  all() { return this.tx('readonly', (s) => s.getAll()); },
  get(id) { return this.tx('readonly', (s) => s.get(id)); },
  put(r) { return this.tx('readwrite', (s) => s.put(r)); },
  drop(id) { return this.tx('readwrite', (s) => s.delete(id)); },

  /* ---------- adding and deleting ---------- */
  async hash(blob) { // the id git gives these bytes, so the same picture is known on every device
    const data = new Uint8Array(await blob.arrayBuffer()), head = new TextEncoder().encode('blob ' + data.length + '\0');
    const all = new Uint8Array(head.length + data.length);
    all.set(head); all.set(data, head.length);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
  },
  shrink(c, max) {
    const k = Math.min(1, max / Math.max(c.width, c.height)), t = createCanvas(c.width * k, c.height * k), x = t.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(c, 0, 0, t.width, t.height);
    return t;
  },
  async thumb(c) { const t = this.shrink(c, 320), b = await canvasToBlob(t, 'image/png'); freeCanvas(t); return b; },
  freeName(name, recs, type) {
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[type] || 'png';
    const base = (String(name || '').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'picture').slice(0, 50).trim();
    const used = new Set(recs.map((r) => r.name.toLowerCase()));
    let n = `${base}.${ext}`;
    // not a plain number: two devices adding "image" at the same time must not pick the same name
    while (used.has(n.toLowerCase())) n = `${base} ${uid().slice(-4)}.${ext}`;
    return n;
  },
  /* Photos are saved again as JPEG (at most 2560 px): quick to sync, and where they were taken is not kept. */
  async add(files) {
    let added = 0, same = 0, bad = 0;
    for (const f of files) {
      try {
        const c = await blobToCanvas(f);
        let blob = f, type = f.type;
        const big = Math.max(c.width, c.height) > this.MAX;
        if (type === 'image/png' || type === 'image/webp') {
          const t = this.shrink(c, this.MAX); blob = await canvasToBlob(t, type = 'image/png'); freeCanvas(t);
        } else if (type !== 'image/gif' || big) {
          const t = this.shrink(c, this.MAX); blob = await canvasToBlob(t, type = 'image/jpeg', 0.9); freeCanvas(t);
        }
        const thumb = await this.thumb(c), hash = await this.hash(blob), recs = await this.all();
        freeCanvas(c);
        if (recs.some((r) => !r.gone && r.hash === hash)) { same++; continue; }
        await this.put({ id: uid(), name: this.freeName(f.name, recs, type), blob, thumb, hash, sha: null, sent: 0, gone: false, added: Date.now() });
        added++;
      } catch (e) { console.warn('My Pictures:', e); bad++; }
    }
    this.lastBad = bad;
    if (bad) UI.toast(bad === 1 ? "One picture couldn't be added" : `${bad} pictures couldn't be added`, 3500);
    else if (same && !added) UI.toast(same === 1 ? 'That picture is already here' : 'Those pictures are already here');
    this.draw();
    this.sync();
    return added;
  },
  async remove(id) {
    const r = await this.get(id);
    if (!r) return;
    if (r.sha || this.key()) await this.put({ ...r, gone: true, blob: null, thumb: null }); // remembered until it is gone online too
    else await this.drop(id);
    this.draw();
    this.sync();
  },

  /* ---------- keeping the iPad and the PC the same ---------- */
  key() { try { return localStorage.getItem(this.KEY) || ''; } catch (_) { return ''; } },
  async call(path, opt = {}, key = this.key()) {
    let res;
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 60000);
    try {
      res = await fetch(`${this.api}/repos/${this.owner}/${this.repo}${path}`, {
        method: opt.method || 'GET', cache: 'no-store', signal: ctl.signal, body: opt.body && JSON.stringify(opt.body),
        headers: { Authorization: 'Bearer ' + key, Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      });
      if (res.ok) return opt.raw ? await res.blob() : await res.json();
    } catch (_) { throw Object.assign(new Error('No internet. It will sync later.'), { status: 0 }); } finally { clearTimeout(timer); }
    const why = res.status === 401 ? 'The key is wrong or too old. Put in a new one.'
      : res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429 ? 'GitHub is busy. It will try again later.'
        : res.status === 403 ? 'The key is not allowed to change pictures. It needs Contents: Read and write.'
          : res.status === 404 ? 'The private space was not found with this key.' : `Syncing didn't work (${res.status}). It will try again.`;
    throw Object.assign(new Error(why), { status: res.status });
  },
  file(name) { return '/contents/' + this.dir + '/' + encodeURIComponent(name); },
  async list() {
    const l = await this.call('/contents/' + this.dir);
    if (!Array.isArray(l)) throw new Error("Syncing didn't work. It will try again.");
    return new Map(l.filter((x) => x.type === 'file' && /\.(png|jpe?g|gif|webp)$/i.test(x.name)).map((x) => [x.name, x.sha]));
  },
  /* Check a key and get the private space ready. Refuses a public one: everybody could see the pictures. */
  async connect(key) {
    const info = await this.call('', {}, key);
    if (info.private !== true) throw new Error('That space is public, so anyone could see your pictures. Make it private on GitHub first.');
    // writing this file proves the key may write; it also keeps the folder there when the last picture is deleted
    try { await this.call(this.file('keep.txt'), {}, key); } catch (e) {
      if (e.status !== 404) throw e;
      await this.call(this.file('keep.txt'), { method: 'PUT', body: { message: 'Start My Pictures', content: btoa('BipaDipa keeps My Pictures here.\n') } }, key);
    }
    localStorage.setItem(this.KEY, key);
  },
  base64(blob) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  },
  say(text, failed = false) { this.state = text; this.failed = failed; if (this.status) { this.status.textContent = text; this.status.classList.toggle('bad', failed); } },
  async sync() {
    if (!this.key()) { this.say(''); return; }
    if (this.busy) { this.again = true; return this.busy; }
    this.busy = (async () => {
      do {
        this.again = false;
        this.say('Syncing…');
        try { await this.round(); this.say('Synced'); } catch (e) { console.warn('My Pictures sync:', e.message); this.say(e.message, true); }
      } while (this.again);
    })();
    try { await this.busy; } finally { this.busy = null; }
  },
  async round() {
    const online = await this.list(), now = Date.now();
    let changed = false;
    for (const r of await this.all()) {
      const there = online.get(r.name);
      if (r.gone) { // deleted here: delete it online (only if it is still the same picture)
        if (there && (there === r.sha || there === r.hash)) {
          await this.call(this.file(r.name), { method: 'DELETE', body: { message: 'Delete a picture', sha: there } });
          this.justDeleted.set(r.name, { sha: there, at: now });
          online.delete(r.name);
        }
        await this.drop(r.id);
      } else if (!r.sha) { // new here: send it
        if (there !== r.hash) {
          if (there) { // another device used the name meanwhile
            r.name = this.freeName(r.name, [...online.keys()].map((name) => ({ name })), r.blob.type);
            if (!(await this.still(r.id, { name: r.name }))) { this.again = true; continue; }
          }
          const out = await this.call(this.file(r.name), { method: 'PUT', body: { message: 'Add a picture', content: await this.base64(r.blob) } });
          r.hash = out.content.sha;
        }
        online.set(r.name, r.hash);
        // deleted here while it was being sent: the delete goes online on the next round
        if (!(await this.still(r.id, { name: r.name, hash: r.hash, sha: r.hash, sent: Date.now() }))) this.again = true;
      } else if (there !== r.sha) {
        // deleted (or changed) on another device. A list can be a little behind, so a picture sent just now stays.
        if (!there && now - r.sent < 120000) continue;
        await this.drop(r.id); changed = true;
      }
    }
    const have = new Set((await this.all()).map((r) => r.name));
    for (const [name, sha] of online) { // added on another device
      if (have.has(name)) continue;
      const d = this.justDeleted.get(name);
      if (d && d.sha === sha && now - d.at < 300000) continue; // deleted just now, the list is a little behind
      const raw = await this.call('/git/blobs/' + sha, { raw: true });
      const type = { png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[name.split('.').pop().toLowerCase()] || 'image/jpeg';
      const blob = new Blob([raw], { type });
      let thumb = null;
      try { const c = await blobToCanvas(blob); thumb = await this.thumb(c); freeCanvas(c); } catch (_) { /* shown by name only */ }
      await this.put({ id: uid(), name, blob, thumb, hash: sha, sha, sent: 0, gone: false, added: Date.now() });
      this.draw();
    }
    if (changed) this.draw();
  },
  /* Change a record in one step, keeping a delete that happened meanwhile. True if it is still wanted. */
  async still(id, change) {
    let ok = false;
    await this.tx('readwrite', (s) => {
      const q = s.get(id);
      q.onsuccess = () => { if (q.result) { ok = !q.result.gone; s.put({ ...q.result, ...change }); } };
      return q;
    });
    return ok;
  },

  /* ---------- the box: pictures sent to the iPad with a push (Luke, 2026-12-15) ----------
     The website is public, so a sent picture is locked (AES-256-GCM, name included) before it goes there, by
     tools/send-pictures.mjs. box/box.json = { v, salt, iter, items: [{ id, iv }] }, box/<id>.bin = the locked picture.
     The code is typed in once on the iPad (localStorage) and is never on the website. Each picture comes in once, so a
     deleted one stays deleted. Only on the website copy (a page opened from disk can't read the box). */
  BOX: 'bipadipa-box-code', GOT: 'bipadipa-box-got',
  hasBox() { return /^https?:$/.test(location.protocol); },
  boxCode() { try { return localStorage.getItem(this.BOX) || ''; } catch (_) { return ''; } },
  async boxKey(code, box) {
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: this.bytes(box.salt), iterations: box.iter }, raw, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  },
  bytes(b64) { return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); },
  /* Take in what is new in the box. Throws with .wrong when the code doesn't fit. Returns how many came in. */
  async openBox(code = this.boxCode()) {
    if (!code || !this.hasBox() || this.boxBusy) return 0;
    this.boxBusy = true;
    try {
      const res = await fetch('box/box.json', { cache: 'no-store' });
      if (!res.ok) throw new Error('The box could not be reached. Try again in a minute.');
      const box = await res.json(), got = new Set(JSON.parse(localStorage.getItem(this.GOT) || '[]'));
      const fresh = box.items.filter((it) => !got.has(it.id));
      let n = 0;
      if (!fresh.length && code === this.boxCode()) return 0;
      const key = await this.boxKey(code, box);
      for (const it of fresh.length ? fresh : box.items.slice(-1)) { // (none new: one is opened just to check the code)
        const r = await fetch(`box/${it.id}.bin`, { cache: 'no-store' });
        if (!r.ok) throw new Error('The box could not be reached. Try again in a minute.');
        let d;
        try { d = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this.bytes(it.iv), additionalData: new TextEncoder().encode(it.id) }, key, await r.arrayBuffer())); } catch (_) { throw Object.assign(new Error("That code isn't right. Check it and try again."), { wrong: true }); }
        if (got.has(it.id)) continue;
        const len = d[0] * 256 + d[1], head = JSON.parse(new TextDecoder().decode(d.subarray(2, 2 + len)));
        n += await this.add([new File([d.subarray(2 + len)], head.name, { type: head.type })]);
        if (this.lastBad) throw new Error('This device could not save the picture.');
        got.add(it.id);
        localStorage.setItem(this.GOT, JSON.stringify([...got]));
      }
      if (n) UI.toast(n === 1 ? 'A new picture is in your photo library' : `${n} new pictures are in your photo library`, 4000);
      return n;
    } finally { this.boxBusy = false; }
  },
  askCode() {
    const inp = h('input', { type: 'text', class: 'inp', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'Code', 'aria-label': 'Your code', autofocus: true });
    const note = h('p', { class: 'pics-status', role: 'status' });
    const go = async () => {
      const code = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!code) { note.textContent = 'Type your code first.'; return false; }
      note.classList.remove('bad'); note.textContent = 'Opening…';
      try { await this.openBox(code); } catch (e) { note.classList.add('bad'); note.textContent = e instanceof TypeError ? 'No internet. Try again when you are online.' : e.message; return false; }
      localStorage.setItem(this.BOX, code);
      this.draw();
      return true;
    };
    const m = UI.modal({ title: 'Enter your code', body: h('div', { class: 'pics-key' }, h('p', null, 'Pictures sent to you open with your code. You only do this once on this device.'), inp, note),
      buttons: [{ label: 'Cancel' }, { label: 'Open', primary: true, onClick: go }] });
    inp.addEventListener('keydown', async (e) => { if (e.key === 'Enter') { e.preventDefault(); if (await go()) m.close(); } });
  },
  checkBox() { this.openBox().catch((e) => console.warn('My Pictures box:', e.message)); },

  /* ---------- the window ---------- */
  open() {
    if (this.win) return;
    this.grid = h('div', { class: 'pics-grid' });
    this.status = h('span', { class: 'pics-status', role: 'status' });
    this.syncBtn = h('button', { class: 'btn small', onclick: () => this.setup() });
    this.body = h('div', { class: 'pics' },
      h('div', { class: 'pics-bar' },
        h('button', { class: 'primary', onclick: async () => { const f = await pickFiles('image/*', true); if (f.length) this.add(f); } }, icon('plus'), 'Add pictures'),
        this.status, this.codeBtn = h('button', { class: 'btn small', onclick: () => this.askCode() }, 'Enter code'), this.syncBtn),
      this.grid);
    this.urls = [];
    const timer = setInterval(() => { if (!document.hidden) this.sync(); }, 60000);
    this.win = UI.modal({ title: 'In-app photo library', body: this.body, cls: 'wide', onClose: () => {
      clearInterval(timer);
      this.urls.forEach((u) => URL.revokeObjectURL(u));
      this.win = this.grid = this.status = this.syncBtn = this.codeBtn = null;
    } });
    this.draw();
    this.say(this.state, this.failed);
    this.sync();
    this.checkBox();
  },
  async draw() {
    if (!this.grid) return;
    let recs;
    try { recs = (await this.all()).filter((r) => !r.gone).sort((a, b) => b.added - a.added || a.name.localeCompare(b.name)); } catch (e) { this.say('This device has no storage for pictures', true); return; }
    if (!this.grid) return;
    this.urls.forEach((u) => URL.revokeObjectURL(u));
    this.urls = [];
    this.codeBtn.classList.toggle('hidden', !this.hasBox() || !!this.boxCode());
    this.syncBtn.textContent = this.key() ? 'Sync settings' : 'Sync iPad and PC';
    this.grid.replaceChildren(...(recs.length ? recs.map((r) => {
      const u = r.thumb ? URL.createObjectURL(r.thumb) : '', label = r.name.replace(/\.[^.]*$/, '');
      if (u) this.urls.push(u);
      const b = h('button', { class: 'pic', title: label, 'aria-label': label, 'aria-haspopup': 'menu', onclick: () => this.menu(b, r) },
        u ? h('img', { src: u, alt: '', draggable: 'false' }) : icon('image'), h('span', null, label));
      return b;
    }) : [h('p', { class: 'pics-empty' }, 'No pictures yet. Tap Add pictures to keep some here.' + (this.hasBox() && !this.boxCode() ? ' To get the pictures that were sent to you, tap Enter code.' : ''))]));
  },
  menu(anchor, r) {
    const use = (fn) => () => { const f = new File([r.blob], r.name, { type: r.blob.type }); this.win.close(); fn(f); };
    UI.menu(anchor, [
      { label: 'Trace it', icon: 'layers', onClick: use((f) => Reference.use(f, 'trace')) },
      { label: 'Put it beside my paper', icon: 'image', onClick: use((f) => Reference.use(f, 'side')) },
      { label: 'Add it to my drawing', icon: 'plus', onClick: use((f) => Importer.imageFile(f)) },
      '-',
      { label: 'Delete', icon: 'trash', danger: true, onClick: async () => {
        if (await UI.confirm('Delete this picture?', this.key() ? 'It will be deleted on your iPad and your PC. Drawings that already use it keep it.' : 'It will be deleted from your photo library. Drawings that already use it keep it.', 'Delete', true)) this.remove(r.id);
      } },
    ]);
  },
  setup() {
    if (this.key()) {
      UI.modal({ title: 'Sync settings', body: h('p', null, 'This device shares your photo library and your animations with your other devices. If you turn it off, everything here stays, but changes are not shared any more.'), buttons: [
        { label: 'Turn off', danger: true, onClick: () => { localStorage.removeItem(this.KEY); this.say(''); this.draw(); } },
        { label: 'Put in a new key', onClick: () => { setTimeout(() => this.askKey(), 0); } },
        { label: 'Sync now', primary: true, onClick: () => { this.sync(); AnimSync.sync(); } }] });
    } else this.askKey();
  },
  askKey() {
    const inp = h('input', { type: 'password', class: 'inp', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Paste your key', 'aria-label': 'Your key', autofocus: true });
    const note = h('p', { class: 'pics-status', role: 'status' });
    const go = async () => {
      const key = inp.value.trim();
      if (!key) { note.textContent = 'Paste your key first.'; return false; }
      if (!/^[\x21-\x7e]+$/.test(key)) { note.classList.add('bad'); note.textContent = "That doesn't look like a key. Copy it again."; return false; }
      note.classList.remove('bad'); note.textContent = 'Checking…';
      try { await this.connect(key); } catch (e) { note.classList.add('bad'); note.textContent = e.status === 0 ? 'No internet. Try again when you are online.' : e.message; return false; }
      UI.toast('Connected. Your pictures and animations are syncing.');
      this.draw(); this.sync(); AnimSync.sync();
      return true;
    };
    const m = UI.modal({ title: 'Sync iPad and PC', body: h('div', { class: 'pics-key' },
      h('p', null, 'Paste the key for your private GitHub space. Do this once on each device.'), inp,
      h('p', { class: 'note' }, 'Never show your key to anyone or in a video. It stays on this device.'), note),
    buttons: [{ label: 'Cancel' }, { label: 'Connect', primary: true, onClick: go }] });
    inp.addEventListener('keydown', async (e) => { if (e.key === 'Enter') { e.preventDefault(); if (await go()) m.close(); } });
  },
  init() {
    setTimeout(() => { this.sync(); this.checkBox(); }, 3000);
    window.addEventListener('online', () => this.sync());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { this.sync(); this.checkBox(); } });
  },
};
