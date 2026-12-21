'use strict';
/* Animations the same on the iPad and the PC (Luke, 2026-12-21: "the ones I make on my iPad do not come to the PC";
   he chose automatic sync both ways). It goes through the same PRIVATE repo and key as My Pictures (pictures.js):
   folder animations/, one project file per animation, named <project id>.bipa (the same id on every device).
   This device remembers, per animation, the file it last matched online (sha) and its own `modified` then
   (IndexedDB bipadipa-sync). From that a round knows what happened:
   - only here changed (or new here)        → sent
   - only online changed (or new online)    → taken in
   - both changed                           → the newest one wins (`modified` inside the file)
   - deleted here (was synced, now missing) → deleted online, unless it was changed online meanwhile (then it comes back)
   - deleted online                         → deleted here, unless it was changed here meanwhile (then it is sent again)
   Safety: a list that can't be read never deletes anything, and an empty list never deletes anything here.
   The animation open in the editor is never replaced or deleted under him; it is sent at most every 5 minutes. */
const AnimSync = {
  dir: 'animations', OPEN_EVERY: 5 * 60000,
  state: '', failed: false, sentOpen: 0,

  key() { return Pictures.key(); },
  /* The memory is in IndexedDB (bipadipa-sync), not localStorage: Chrome and Safari can lose recent localStorage writes when the
     app is killed, and a lost memory would bring deleted animations back. A write is safe once its transaction completes. */
  db() {
    if (!this._db) {
      this._db = new Promise((res, rej) => {
        const rq = indexedDB.open('bipadipa-sync', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('mem');
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error || new Error('Storage could not be opened'));
      });
      this._db.catch(() => { this._db = null; });
    }
    return this._db;
  },
  async memory() {
    const db = await this.db();
    return new Promise((res, rej) => {
      const t = db.transaction('mem', 'readonly'), rq = t.objectStore('mem').get('all');
      t.oncomplete = () => res(rq.result || {});
      t.onerror = t.onabort = () => rej(t.error);
    });
  },
  async remember(m) {
    const db = await this.db();
    return new Promise((res, rej) => {
      const t = db.transaction('mem', 'readwrite');
      t.objectStore('mem').put(m, 'all');
      t.oncomplete = () => res();
      t.onerror = t.onabort = () => rej(t.error);
    });
  },
  file(id) { return '/contents/' + this.dir + '/' + encodeURIComponent(id + '.bipa'); },
  say(text, failed = false) {
    this.state = text; this.failed = failed;
    const el = document.querySelector('.studio-sync');
    if (el) { el.textContent = text; el.classList.toggle('bad', failed); }
  },
  /* What is online: Map id → sha. null = the folder is not there yet. */
  async list() {
    let l;
    try { l = await Pictures.call('/contents/' + this.dir); } catch (e) { if (e.status === 404) return null; throw e; }
    if (!Array.isArray(l)) throw new Error("Syncing didn't work. It will try again.");
    return new Map(l.filter((x) => x.type === 'file' && /\.bipa$/i.test(x.name)).map((x) => [x.name.slice(0, -5), x.sha]));
  },
  editing(id) { return !!(Doc.p && Doc.p.id === id); },

  async sync() {
    if (!this.key()) { this.say(''); return; }
    if (this.busy) { this.again = true; return this.busy; }
    this.busy = (async () => {
      let changed = false;
      do {
        this.again = false;
        this.say('Syncing animations…');
        try { if (await this.round()) changed = true; this.say('Animations synced'); }
        catch (e) { console.warn('Animation sync:', e.message); this.say(e.message, true); }
      } while (this.again);
      if (changed && !Doc.p && !$('#gallery').classList.contains('hidden')) Gallery.show();
    })();
    try { await this.busy; } finally { this.busy = null; }
  },
  async round() {
    let online = await this.list();
    if (!online) { // first time: make the folder (keep.txt also keeps it there when the last animation is deleted)
      await Pictures.call('/contents/' + this.dir + '/keep.txt', { method: 'PUT', body: { message: 'Start syncing animations', content: btoa('BipaDipa keeps your animations here.\n') } });
      online = new Map();
    }
    const mem = await this.memory();
    const local = new Map((await DB.listIndex()).map((it) => [it.id, it]));
    const safeToDelete = online.size > 0; // an empty list never deletes anything here
    let changed = false;
    const save = () => this.remember(mem);

    // animations here
    for (const [id, it] of local) {
      const m = mem[id], there = online.get(id);
      const changedHere = !m || (it.modified || 0) > m.mod;
      if (m && there === m.sha) { // online is what we last matched
        if (changedHere) await this.send(id, it, there, mem);
      } else if (!there) {
        if (m && !changedHere && safeToDelete) { // deleted on the other device
          if (this.editing(id)) continue;
          await DB.deleteProject(id); delete mem[id]; changed = true;
        } else await this.send(id, it, null, mem); // new here (or changed here after it was deleted there)
      } else if (!m || changedHere) { // changed on both, or both have it and this device never matched it: newest wins
        const got = await this.fetch(there);
        if ((got.modified || 0) > (it.modified || 0) && !this.editing(id)) { await this.take(id, got.blob, there, mem); changed = true; }
        else await this.send(id, it, there, mem);
      } else { // changed online only
        if (this.editing(id)) continue;
        const got = await this.fetch(there);
        await this.take(id, got.blob, there, mem); changed = true;
      }
      await save();
    }
    // animations only online
    for (const [id, sha] of online) {
      if (local.has(id)) continue;
      const m = mem[id];
      if (m && m.sha === sha) { // deleted here: delete it online too
        await Pictures.call(this.file(id), { method: 'DELETE', body: { message: 'Delete an animation', sha } });
        delete mem[id];
      } else { // new on the other device (or changed there after it was deleted here)
        const got = await this.fetch(sha);
        await this.take(id, got.blob, sha, mem); changed = true;
      }
      await save();
    }
    // forget animations that are gone everywhere
    for (const id of Object.keys(mem)) if (!local.has(id) && !online.has(id)) delete mem[id];
    await save();
    return changed;
  },
  async send(id, it, sha, mem) {
    if (this.editing(id)) { // the open one: not every minute while he draws
      if (Date.now() - this.sentOpen < this.OPEN_EVERY) return;
      if (Saver.save) await Saver.save();
      this.sentOpen = Date.now();
    }
    const fresh = await DB.get('index', id);
    if (!fresh) return; // deleted meanwhile
    const blob = await Exporter.projectBlob(id);
    if (!blob) return;
    const body = { message: (sha ? 'Change ' : 'Add ') + (fresh.name || 'an animation'), content: await Pictures.base64(blob) };
    if (sha) body.sha = sha;
    const out = await Pictures.call(this.file(id), { method: 'PUT', body });
    mem[id] = { sha: out.content.sha, mod: fresh.modified || 0 };
  },
  /* The file online with this sha: { blob, modified }. */
  async fetch(sha) {
    const raw = await Pictures.call('/git/blobs/' + sha, { raw: true });
    const blob = new Blob([raw], { type: 'application/zip' });
    let modified = 0;
    try {
      const zr = await ZipKit.Reader.open(blob);
      modified = JSON.parse(await zr.read('project.json', 'text')).meta.modified || 0;
    } catch (_) { /* unreadable: treated as old */ }
    return { blob, modified };
  },
  async take(id, blob, sha, mem) {
    await Exporter.readProjectFile(blob, id);
    const it = await DB.get('index', id);
    mem[id] = { sha, mod: (it && it.modified) || 0 };
  },

  init() {
    setTimeout(() => this.sync(), 4000);
    setInterval(() => { if (!document.hidden) this.sync(); }, 60000);
    window.addEventListener('online', () => this.sync());
    document.addEventListener('visibilitychange', () => this.sync());
  },
};
