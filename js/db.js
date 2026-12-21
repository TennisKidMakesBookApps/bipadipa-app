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
const Saver = {
  timer: 0, busy: null, savedAudio: new Set(), failed: false,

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
        if (Selection.floating || Tools.strokeActive) { this.schedule(); return false; }
        clearTimeout(this.timer);
        const p = Doc.p;
        Doc.dirty = false;
        this.status('Saving…');
        try {
          await this._save(p, this.savedAudio);
        } catch (err) {
          console.error(err);
          if (Doc.p !== p) continue;
          Doc.dirty = true;
          this.status('Not saved');
          if (!this.failed) UI.toast('Saving failed: ' + err.message, 5000);
          this.failed = true;
          return false;
        }
        if (Doc.p === p) {
          this.failed = false;
          if (!Doc.dirty) this.status('Saved');
        }
      }
      return true;
    } finally {
      this.busy = null;
    }
  },

  async _save(p, savedAudio) {
    // Capture one coherent revision before yielding. Cropped canvases are replaced
    // when editing starts. Full canvases are still editable, so copy their pixels.
    const images = [], metaFrames = [], queued = new Set();
    for (const frame of p.frames) {
      const refs = {};
      for (const l of p.layers) {
        const c = frame.cells[l.id];
        if (!c || !c.canvas) continue;
        if (c.version !== c.saved && !queued.has(c)) { // a stretched drawing is stored once
          queued.add(c);
          let src = c.canvas, x = c.x, y = c.y;
          if (c.full) {
            const b = trimBounds(c.canvas);
            if (!b) continue;
            src = cropCanvas(c.canvas, b.x, b.y, b.w, b.h); x = b.x; y = b.y;
          }
          images.push({ cell: c, version: c.version, src, x, y });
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
    for (const { cell, src, x, y } of images) {
      cellRecs.push([cell.id, { x, y, blob: await canvasToBlob(src) }]);
    }
    const thumb = await thumbPromise;
    await DB.saveProject(p.id, { index, meta, cells: cellRecs, audio: audioRecs, thumb });
    for (const { cell, version } of images) cell.saved = version;
    for (const [id] of audioRecs) savedAudio.add(id);
  },
};
