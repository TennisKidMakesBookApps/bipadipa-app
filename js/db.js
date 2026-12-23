'use strict';
/* Storage in the browser's IndexedDB. Stores:
   index    → small summaries for the project gallery
   projects → full project metadata (layers, frames, sound clips, settings)
   cells    → the drawing on one layer of one frame, as a PNG blob + position
   audio    → raw bytes of imported / recorded sounds
   thumbs   → gallery pictures                                                  */
const DB = (() => {
  const STORES = ['index', 'projects', 'cells', 'audio', 'thumbs'];
  let dbPromise = null;

  function open() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('This browser has no storage (IndexedDB)')); return; }
      const rq = indexedDB.open('bipadipa', 1);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error || new Error('Storage could not be opened'));
      rq.onblocked = () => reject(new Error('Storage is blocked by another open tab of this app'));
    });
    return dbPromise;
  }
  const range = (pid) => IDBKeyRange.bound(pid + '/', pid + '/￿');

  /* Runs body(tx) inside one transaction; resolves after the transaction commits. */
  async function run(stores, mode, body) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const out = {};
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction was aborted'));
      try { body(tx, out); } catch (e) { try { tx.abort(); } catch (_) {} reject(e); }
    });
  }

  async function get(store, key) {
    const o = await run([store], 'readonly', (tx, out) => { tx.objectStore(store).get(key).onsuccess = (e) => (out.v = e.target.result); });
    return o.v;
  }

  async function listIndex() {
    const o = await run(['index'], 'readonly', (tx, out) => { tx.objectStore('index').getAll().onsuccess = (e) => (out.v = e.target.result); });
    return o.v || [];
  }

  async function loadProject(pid) {
    const o = await run(['projects', 'cells', 'audio'], 'readonly', (tx, out) => {
      tx.objectStore('projects').get(pid).onsuccess = (e) => (out.meta = e.target.result);
      const cs = tx.objectStore('cells');
      cs.getAllKeys(range(pid)).onsuccess = (e) => (out.cellKeys = e.target.result);
      cs.getAll(range(pid)).onsuccess = (e) => (out.cells = e.target.result);
      const as = tx.objectStore('audio');
      as.getAllKeys(range(pid)).onsuccess = (e) => (out.audioKeys = e.target.result);
      as.getAll(range(pid)).onsuccess = (e) => (out.audio = e.target.result);
    });
    if (!o.meta) throw new Error('That project could not be found');
    const strip = (k) => k.slice(pid.length + 1);
    const cells = new Map(), audio = new Map();
    o.cellKeys.forEach((k, i) => cells.set(strip(k), o.cells[i]));
    o.audioKeys.forEach((k, i) => audio.set(strip(k), o.audio[i]));
    return { meta: o.meta, cells, audio };
  }

  /* cells / audio: arrays of [id, record] */
  async function saveProject(pid, { index, meta, cells = [], audio = [], thumb = null }) {
    await run(STORES, 'readwrite', (tx) => {
      tx.objectStore('index').put(index, pid);
      tx.objectStore('projects').put(meta, pid);
      const cs = tx.objectStore('cells');
      for (const [id, rec] of cells) cs.put(rec, pid + '/' + id);
      const as = tx.objectStore('audio');
      for (const [id, rec] of audio) as.put(rec, pid + '/' + id);
      if (thumb) tx.objectStore('thumbs').put(thumb, pid);
    });
  }

  /* Delete stored cells / sounds the project no longer uses. */
  async function removeUnused(pid, keepCells, keepAudio) {
    await run(['cells', 'audio'], 'readwrite', (tx) => {
      for (const [store, keep] of [['cells', keepCells], ['audio', keepAudio]]) {
        const os = tx.objectStore(store);
        os.getAllKeys(range(pid)).onsuccess = (e) => {
          for (const k of e.target.result) if (!keep.has(k.slice(pid.length + 1))) os.delete(k);
        };
      }
    });
  }

  async function deleteProject(pid) {
    await run(STORES, 'readwrite', (tx) => {
      tx.objectStore('index').delete(pid);
      tx.objectStore('projects').delete(pid);
      tx.objectStore('thumbs').delete(pid);
      tx.objectStore('cells').delete(range(pid));
      tx.objectStore('audio').delete(range(pid));
    });
  }

  const getThumb = (pid) => get('thumbs', pid);
  const putThumb = (pid, blob) => run(['thumbs'], 'readwrite', (tx) => tx.objectStore('thumbs').put(blob, pid));

  async function renameProject(pid, name) {
    const [idx, meta] = await Promise.all([get('index', pid), get('projects', pid)]);
    if (!idx || !meta) return;
    idx.name = meta.name = name;
    idx.modified = meta.modified = Date.now(); // a new name is a change: it syncs to the other devices
    await run(['index', 'projects'], 'readwrite', (tx) => { tx.objectStore('index').put(idx, pid); tx.objectStore('projects').put(meta, pid); });
  }

  async function duplicateProject(pid, newName) {
    const src = await loadProject(pid);
    const idx = await get('index', pid);
    const thumb = await getThumb(pid);
    const nid = uid();
    const now = Date.now();
    const meta = { ...src.meta, id: nid, name: newName, created: now, modified: now };
    await saveProject(nid, {
      index: { ...idx, id: nid, name: newName, created: now, modified: now },
      meta, cells: [...src.cells], audio: [...src.audio], thumb,
    });
    return nid;
  }

  return { open, listIndex, loadProject, saveProject, removeUnused, deleteProject, getThumb, putThumb, renameProject, duplicateProject, get };
})();

/* Autosave: writes changed drawings a moment after you stop, and always before leaving the editor. */
/* 2026-12-23 (Luke lost 8 hours on the iPad: the animation opened as it was hours before). Saving was all or nothing: one
   drawing the iPad could not turn into a PNG (it runs short of canvas memory after hours of frames) made every save fail,
   with only a 5-second message. Now: a drawing that can't be a PNG is kept as raw pixels (recToCanvas reads both), one that
   can't be read at all is skipped while everything else is saved, a lasso left floating no longer stops saving (the
   drawing is saved as it was before the lift), and while anything is not saved a red bar stays on screen. */
const Saver = {
  timer: 0, busy: null, savedAudio: new Set(), failed: false, waitedAt: 0, retry: 0,
  PROBLEMS: 'bipadipa-save-problems',

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), 1200);
    this.status('Unsaved changes');
  },
  status(text) { const el = $('#save-state'); if (el) el.textContent = text; },

  save() {
    clearTimeout(this.timer);
    if (!this.busy) this.busy = Promise.resolve().then(() => this._flush());
    return this.busy;
  },

  async _flush() {
    try {
      while (Doc.p && Doc.dirty) {
        // a line being drawn is waited for, a few seconds at most (a lost pen lift must never stop saving)
        if (Tools.strokeActive) {
          if (!this.waitedAt) this.waitedAt = Date.now();
          if (Date.now() - this.waitedAt < 8000) { this.schedule(); return false; }
        }
        this.waitedAt = 0;
        clearTimeout(this.timer); clearTimeout(this.retry);
        const p = Doc.p;
        Doc.dirty = false;
        this.status('Saving…');
        let skipped = 0;
        try {
          skipped = await this._save(p, this.savedAudio);
        } catch (err) {
          console.error(err);
          if (Doc.p !== p) continue;
          Doc.dirty = true;
          this.status('Not saved');
          this.alarm('saving failed (' + err.message + ')');
          this.failed = true;
          this.again(p);
          return false;
        }
        if (Doc.p === p) {
          if (skipped) {
            this.status('Not saved');
            this.alarm(skipped + (skipped > 1 ? ' drawings' : ' drawing') + ' could not be saved (everything else was)');
            this.failed = true;
            this.again(p);
          } else {
            this.failed = false;
            this.calm();
            if (!Doc.dirty) this.status('Saved');
          }
        }
      }
      return true;
    } finally {
      this.busy = null;
    }
  },

  /* Try again in a few seconds after a problem, even if nothing else changes. */
  again(p) { clearTimeout(this.retry); this.retry = setTimeout(() => { if (Doc.p === p) { Doc.dirty = true; this.save(); } }, 5000); },
  /* The red bar: stays until a save works. */
  alarm(msg) {
    let el = document.getElementById('save-alarm');
    if (!el) { el = h('div', { id: 'save-alarm', role: 'alert' }); document.body.append(el); }
    el.textContent = 'NOT SAVED: ' + msg + '. Keep the app open; trying again. To keep a copy now: Export → Project file.';
    el.classList.remove('hidden');
    if (this.lastLogged !== msg) { this.lastLogged = msg; this.log(msg); }
  },
  calm() { const el = document.getElementById('save-alarm'); if (el) el.classList.add('hidden'); this.lastLogged = ''; },
  log(msg) {
    try {
      const a = JSON.parse(localStorage.getItem(this.PROBLEMS) || '[]');
      a.push({ t: new Date().toISOString(), v: typeof APP_VERSION !== 'undefined' ? APP_VERSION : '', msg: String(msg).slice(0, 240) });
      localStorage.setItem(this.PROBLEMS, JSON.stringify(a.slice(-10)));
    } catch (_) {}
  },
  /* What is saved of one drawing, taken now (before anything yields): a canvas, or its pixels when no canvas can be made. */
  grab(src, b) {
    if (!b) return { src };
    try { const c = cropCanvas(src, b.x, b.y, b.w, b.h); if (c && c.width === b.w) return { src: c, own: true }; } catch (e) { console.warn(e); }
    try { return { data: src.getContext('2d').getImageData(b.x, b.y, b.w, b.h) }; } catch (e) { console.warn(e); return {}; }
  },
  /* One drawing as a record: a PNG, or (no memory for a PNG) its raw pixels, or null when it can't even be read. */
  async encode(im) {
    if (im.src) {
      try { return { x: im.x, y: im.y, blob: await canvasToBlob(im.src) }; }
      catch (e) { console.warn('A drawing could not be made into a PNG; keeping its pixels', e); }
    }
    try {
      if (typeof Render !== 'undefined' && Render.onionCache) Render.onionCache.clear(); // give canvas memory back
      const d = im.data || im.src.getContext('2d').getImageData(0, 0, im.src.width, im.src.height);
      return { x: im.x, y: im.y, raw: d.data.buffer, w: d.width, h: d.height };
    } catch (e) { console.warn('A drawing could not be saved', e); return null; }
  },

  async _save(p, savedAudio) {
    // Capture one coherent revision before yielding. Cropped canvases are replaced
    // when editing starts. Full canvases are still editable, so copy their pixels.
    const images = [], metaFrames = [], queued = new Set();
    // a lasso selection that floats has cut its pixels out of the drawing: save the drawing as it was before (its backup)
    const lifted = new Map(), fl = typeof Selection !== 'undefined' && Selection.floating;
    if (fl && fl.parts) for (const pt of fl.parts) if (pt.cell && pt.backup) lifted.set(pt.cell, pt.backup);
    for (const frame of p.frames) {
      const refs = {};
      for (const l of p.layers) {
        const c = frame.cells[l.id];
        if (!c || !c.canvas) continue;
        const held = lifted.get(c);
        if ((held || c.version !== c.saved) && !queued.has(c)) { // a stretched drawing is stored once
          queued.add(c);
          const src = held || c.canvas;
          let x = c.x, y = c.y, b = null;
          if (c.full || held) {
            b = trimBounds(src);
            if (!b) continue;
            x = c.x + b.x; y = c.y + b.y;
          }
          // a floating lasso's drawing is saved again once it is put down (version null = not marked saved)
          images.push({ cell: c, version: held ? null : c.version, x, y, ...this.grab(src, b) });
        }
        refs[l.id] = c.id;
      }
      const once = frame.once && Object.keys(frame.once).filter((id) => frame.once[id] && refs[id]);
      metaFrames.push(once && once.length ? { id: frame.id, hold: frame.hold, cells: refs, once: Object.fromEntries(once.map((id) => [id, true])) } : { id: frame.id, hold: frame.hold, cells: refs });
      const gone = Object.keys(frame.gone || {}).filter((id) => frame.gone[id] && !refs[id] && p.layers.some((l) => l.id === id)); // deleted frame boxes
      if (gone.length) metaFrames[metaFrames.length - 1].gone = Object.fromEntries(gone.map((id) => [id, true]));
    }
    const audioRecs = [];
    for (const id in p.audio.assets) {
      if (savedAudio.has(id)) continue;
      const a = p.audio.assets[id];
      audioRecs.push([id, { name: a.name, mime: a.mime, bytes: a.bytes }]);
    }
    const meta = Doc.serialize(metaFrames);
    meta.audio.tracks = JSON.parse(JSON.stringify(meta.audio.tracks));
    meta.settings = JSON.parse(JSON.stringify(meta.settings));
    const index = { id: p.id, name: p.name, width: p.width, height: p.height, fps: p.fps, mode: p.mode || null, frames: p.frames.length, created: p.created, modified: p.modified, character: !!p.character };
    const thumbPromise = Render.projectThumb().catch((e) => { console.warn(e); return null; });
    const cellRecs = [];
    let skipped = 0;
    for (const im of images) {
      const rec = await this.encode(im);
      if (rec) cellRecs.push([im.cell.id, rec]); else { im.failed = true; skipped++; }
      if (im.own) freeCanvas(im.src);
    }
    const thumb = await thumbPromise;
    await DB.saveProject(p.id, { index, meta, cells: cellRecs, audio: audioRecs, thumb });
    for (const im of images) if (!im.failed && im.version != null) im.cell.saved = im.version;
    for (const [id] of audioRecs) savedAudio.add(id);
    return skipped;
  },
};
