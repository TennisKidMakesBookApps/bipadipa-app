'use strict';

/* The Windows host signals this page after app files change. Only the page knows when it
   can release the project safely. Browser and iPad sessions start normally. */
const DesktopUpdates = (() => {
  const resumeKey = 'bipadipa.native-update.resume';
  const restartKey = 'bipadipa.native-update.restart';
  const restartPrefix = 'bipadipa:restart:';
  const heldPointers = new Set();
  let native = false, pending = false, checking = false, reloading = false;
  let canRestart = false, handoff = null;
  let timer = 0, jobs = 0, activity = 0, lastActivity = 0;

  function noteActivity() {
    activity++;
    lastActivity = performance.now();
  }

  // Include the part of an import, recording or export that runs after its dialog closes.
  function track(promise) {
    if (!native) return promise;
    jobs++;
    return Promise.resolve(promise).finally(() => {
      jobs--;
      noteActivity();
    });
  }

  function trackMethods(owner, names) {
    for (const name of names) {
      const run = owner[name];
      owner[name] = function (...args) { return track(run.apply(this, args)); };
    }
  }

  function busy(manual) {
    if (jobs || Tween.working || heldPointers.size || Player.playing || Selection.floating || Selection.drag ||
        Stage.pointers.size || Stage.mode || Tools.strokeActive) return true;
    if (document.querySelector('.backdrop, .menu, .pop, input[type=file]')) return true;
    if (document.activeElement?.matches('input, textarea, select, [contenteditable=true]')) return true;
    return !manual && !canRestart && Doc.p && (Editor.optionsOpen || LayersPanel.open);
  }

  function hasSessionWork() {
    return Doc.p && (History.undos.length || History.redos.length || Selection.clip || Doc.clip);
  }

  function schedule(ms = 1000) {
    clearTimeout(timer);
    if (pending && !reloading && !handoff) timer = setTimeout(check, ms);
  }

  function snapshot() {
    return {
      id: Doc.p.id, frame: Doc.frame.id, layer: Doc.layer.id, tool: Tools.id, prevTool: Tools.prev,
      ruler: Tools.id === 'ruler' ? Ruler.guide() : undefined,
      zoom: Stage.zoom, autoFit: Stage.autoFit, flip: Stage.flip, rotation: Stage.rot,
      panX: Stage.panX / Stage.w, panY: Stage.panY / Stage.h,
      audio: Timeline.audioVisible, layers: LayersPanel.open, options: Editor.optionsOpen,
      playhead: Timeline.playheadUnit, scrollX: Timeline.scroll.scrollLeft, scrollY: Timeline.scroll.scrollTop,
    };
  }

  function cancelHandoff() {
    if (!handoff) return;
    clearTimeout(handoff.timer);
    handoff = null;
    try { localStorage.removeItem(restartKey); } catch (_) { /* An unmatched token cannot reopen a project. */ }
  }

  function requestRestart(project) {
    const token = crypto.randomUUID();
    // Only the replacement executable launched with this exact token can restore the drawing.
    if (project) localStorage.setItem(restartKey, JSON.stringify({ token, created: Date.now(), project: snapshot() }));
    handoff = { token, project, revision: Doc.rev, activity, timer: 0 };
    handoff.timer = setTimeout(() => { cancelHandoff(); schedule(15000); }, 15000);
    try { window.chrome.webview.postMessage(restartPrefix + token); }
    catch (error) { cancelHandoff(); throw error; }
  }

  function confirmRestart(token) {
    const request = handoff;
    if (!request || request.token !== token) return false;
    if (!pending || request.activity !== activity || request.project !== Doc.p ||
        request.revision !== Doc.rev || Doc.dirty || Saver.busy || busy(true)) {
      cancelHandoff();
      schedule(1000);
      return false;
    }
    // The host has disabled input and prepared the replacement process. Its next action closes this window.
    clearTimeout(request.timer);
    return true;
  }

  async function check(manual = false) {
    if (!pending || checking || reloading || handoff) return;
    const project = Doc.p;
    const blocked = () => busy(manual) || (!manual && ((!canRestart && hasSessionWork()) ||
      performance.now() - lastActivity < (Doc.p ? 6500 : 1600)));
    if (blocked()) { schedule(); return; }
    checking = true;
    const before = activity;
    let retry = 1000;
    try {
      if (project && !await Saver.save()) { retry = 30000; return; }
      // Saving may take time. A new stroke, project, dialog or cancelled request wins.
      if (!pending || before !== activity || Doc.p !== project || Doc.dirty || blocked()) return;
      if (canRestart) requestRestart(project);
      else {
        if (project) sessionStorage.setItem(resumeKey, JSON.stringify(snapshot()));
        else sessionStorage.removeItem(resumeKey);
        reloading = true;
        location.reload();
      }
    } catch (error) {
      reloading = false;
      retry = 30000;
      console.warn('The app update is waiting.', error);
    } finally {
      checking = false;
      schedule(retry);
    }
  }

  async function reopen(saved) {
    await Editor.open(saved.id);
    if (Doc.p?.id !== saved.id) {
      if (!Doc.p) await Gallery.show();
      return;
    }
    const fi = Doc.p.frames.findIndex(f => f.id === saved.frame);
    const li = Doc.p.layers.findIndex(l => l.id === saved.layer);
    Doc.go(fi < 0 ? Doc.fi : fi, li < 0 ? Doc.li : li);
    if (Tools.defs[saved.tool]) Tools.set(saved.tool);
    if (saved.tool === 'ruler' && saved.ruler && Tools.defs.ruler) Ruler.restore(saved.ruler);
    if (Tools.defs[saved.prevTool]) Tools.prev = saved.prevTool;
    LayersPanel.toggle(!!saved.layers, false);
    if (saved.audio) Timeline.setAudioVisible(true);
    if (Number.isFinite(saved.playhead) && Doc.frameAtUnit(saved.playhead, Timeline.starts) === Doc.fi) {
      Timeline.seekUnit(saved.playhead, false);
    }
    Timeline.setViewportLeft(saved.scrollX || 0);
    Timeline.scroll.scrollTop = saved.scrollY || 0;
    Stage.flip = !!saved.flip;
    if (!saved.autoFit && [saved.zoom, saved.rotation, saved.panX, saved.panY].every(Number.isFinite)) {
      Stage.autoFit = false;
      Stage.zoom = clamp(saved.zoom, .05, 40);
      Stage.rot = saved.rotation;
      Stage.panX = saved.panX * Stage.w;
      Stage.panY = saved.panY * Stage.h;
    }
    Stage.dirty();
    Bus.emit('view');
    if (saved.options) Editor.toggleOptions(true);
  }

  function restartSnapshot() {
    try {
      const record = JSON.parse(localStorage.getItem(restartKey));
      if (!record) return null;
      const token = window.__bipaRestartToken;
      const age = Date.now() - record.created;
      if (token && token === record.token && Number.isFinite(age) && age >= 0 && age < 600000 &&
          typeof record.project?.id === 'string' && record.project.id) return record.project;
      localStorage.removeItem(restartKey);
    } catch (_) { /* Storage can be unavailable on first launch. */ }
    return null;
  }

  function start() {
    native = !!window.chrome?.webview && location.protocol === 'file:';
    if (!native) return false;
    for (const event of ['pointermove', 'keydown', 'keyup', 'input', 'wheel', 'change', 'drop']) {
      document.addEventListener(event, noteActivity, { capture: true, passive: true });
    }
    document.addEventListener('focusin', () => { if (!handoff) noteActivity(); }, true);
    window.addEventListener('pointerdown', e => { heldPointers.add(e.pointerId); noteActivity(); }, true);
    for (const event of ['pointerup', 'pointercancel']) {
      window.addEventListener(event, e => { heldPointers.delete(e.pointerId); noteActivity(); }, true);
    }
    window.addEventListener('blur', () => {
      heldPointers.clear();
      // Disabling the WebView for its final save check can itself blur the window.
      if (!handoff) noteActivity();
    });
    const host = window.chrome.webview;
    host.addEventListener?.('message', ({ data }) => {
      if (data === restartPrefix + 'ready') canRestart = true;
      else if (handoff && data === restartPrefix + 'failed:' + handoff.token) {
        cancelHandoff();
        schedule(15000);
      }
    });
    host.postMessage?.(restartPrefix + 'hello');
    trackMethods(Gallery, ['show', 'importFile', 'newProject']);
    trackMethods(Editor, ['open', 'close', 'setBackgroundImage']);
    trackMethods(DB, ['renameProject', 'duplicateProject', 'deleteProject']);
    trackMethods(Importer, ['imageFile', 'pickBackground', 'pickAudio', 'videoFile', 'extractVideo', 'pickGif', 'extractGif', 'pickSequence']);
    trackMethods(Exporter, ['run', 'saveProjectFile', 'openProjectFile']);
    trackMethods(AudioEngine, ['addSound']);
    const resumed = restartSnapshot();
    if (resumed) return track(reopen(resumed)).then(() => localStorage.removeItem(restartKey));
    let saved;
    try {
      const raw = sessionStorage.getItem(resumeKey);
      saved = JSON.parse(raw);
    } catch (_) { return false; }
    if (!saved || typeof saved.id !== 'string') return false;
    // Consume the token after the destination is ready. A broken build can retry it on the next update.
    return track(reopen(saved)).then(() => sessionStorage.removeItem(resumeKey));
  }

  return {
    start, track, confirmRestart,
    get pending() { return pending; },
    request() {
      if (!native || reloading) return;
      pending = true;
      schedule();
    },
    cancel() {
      pending = false;
      activity++;
      cancelHandoff();
      clearTimeout(timer);
    },
    async apply() {
      if (!pending) return;
      if (busy(true)) {
        UI.toast('Finish the current action before applying the update.');
        return;
      }
      const project = Doc.p;
      if (hasSessionWork() && !await UI.confirm('Restart to update?',
        'Your animation will be saved and reopened. Restarting clears undo history and the in-app clipboard.', 'Restart now')) return;
      if (project === Doc.p && pending) await check(true);
    },
  };
})();
if (!window.BipaUpdates) window.BipaUpdates = DesktopUpdates;
