'use strict';
/* The lock on the website copy (Luke, 2026-12-15: "lock to everyone's but my iPad"). The app doesn't start until the code is
   typed; a device remembers it. It is the same code that opens the picture box (pictures.js, UserData/box-code.txt), so typing
   it once does both. Only a one-way check of the code is here, never the code. BipaDipa.exe (a page from disk) has no lock.
   It keeps people out, but not somebody who knows coding: the app's files are public. Nothing of Luke's is in them.
   If the code changes: make a new SALT and CHECK = sha256(PBKDF2-SHA256(code, SALT, 600000, 32 bytes)). */
const Gate = {
  ON: false, // Luke, 2026-12-16: "for now just take the code off entirely". true = the lock is back, same code
  SALT: 'VR5Zl9+jLyWDjX8wXzbUOQ==',
  CHECK: 'fae41ba0834c09afdbf8fdb35b43db4b6115227a9bfde5bb5f0e81777674e346',
  KEY: 'bipadipa-gate', BOX: 'bipadipa-box-code',
  needed() {
    if (!this.ON) return false;
    if (!/^https?:$/.test(location.protocol)) return false;
    try { return localStorage.getItem(this.KEY) !== this.CHECK; } catch (_) { return true; }
  },
  async fits(code) {
    const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(this.SALT), iterations: 600000 }, raw, 256);
    const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', bits));
    return [...sum].map((b) => b.toString(16).padStart(2, '0')).join('') === this.CHECK;
  },
  keep(code) { try { localStorage.setItem(this.KEY, this.CHECK); localStorage.setItem(this.BOX, code); } catch (_) { /* asks again next time */ } },
  /* Resolves once the right code is in. */
  async pass() {
    let saved = '';
    try { saved = localStorage.getItem(this.BOX) || ''; } catch (_) { /* no storage */ }
    if (saved && await this.fits(saved).catch(() => false)) { this.keep(saved); return; } // typed before, in My Pictures
    return new Promise((done) => {
      const inp = h('input', { type: 'text', class: 'inp', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Code', placeholder: 'Code' });
      const note = h('p', { role: 'status' }), btn = h('button', { class: 'primary', type: 'submit' }, 'Open');
      let wrong = 0;
      const form = h('form', { class: 'gate', onsubmit: async (e) => {
        e.preventDefault();
        const code = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!code || btn.disabled) return;
        btn.disabled = true; note.textContent = 'Checking…';
        const ok = await this.fits(code).catch(() => false);
        if (ok) { this.keep(code); inp.blur(); form.remove(); done(); return; }
        wrong++;
        note.textContent = wrong < 4 ? 'That code is not right.' : 'That code is not right. Wait 30 seconds.';
        setTimeout(() => { btn.disabled = false; if (wrong >= 4) note.textContent = ''; }, wrong < 4 ? 0 : 30000);
      } }, h('h1', null, 'Private'), inp, btn, note);
      document.body.append(form);
    });
  },
};
