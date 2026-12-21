'use strict';
/* The Character Rigger: a white page over the editor (Rig tool → New character, or a character layer's menu).
   1 Parts:    pick the layers the character is drawn on. They go into ONE group (the character); backgrounds and
               other characters stay layers of their own. Opened on a group, its layers are the parts.
   2 Skeleton: fit a ready-made skeleton (person, four legs, or build your own), add, split and delete bones.
   3 Test it:  pose it and watch it bend (nothing here changes the animation).
   Done puts the character in the animation as one undo step; the Rig tool then poses it on frames (bonerig.js). */
const Rigger = (() => {
  let R = null, root = null, view = null, vx = null, act = null, toastT = 0;
  let hoverJoint = null, dragJoint = null, hoverBone = -1, hoverMid = null;
  const q = (sel) => root.querySelector(sel);
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const pt2 = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const INK = '#1c2333';
  const SVG = {
    bmove: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
    badd: '<svg viewBox="0 0 24 24"><circle cx="6" cy="18" r="2.5"/><path d="M8 16l8-8"/><path d="M17 3v6M14 6h6"/></svg>',
    bsplit: '<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.2 8.2L20 20M8.2 15.8L20 4"/></svg>',
    bdelete: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
    turn: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/></svg>',
    reach: '<svg viewBox="0 0 24 24"><path d="M5 19l5-7 4 3 5-9"/><circle cx="19" cy="6" r="2"/></svg>',
    move: '<svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg>',
  };
  const T = () => Skel.T(R.skel);
  const asLayers = () => R.parts.map((p) => ({ canvas: p.c, visible: p.visible !== false, x: p.x, y: p.y }));
  // what the skeleton is built from; the parts' order (what is in front) doesn't change the bones, so it is left out:
  // moving a part up or down must never rebuild the bones (and lose ones added by hand)
  const partsSig = () => R.parts.map((p) => p.id + (p.visible !== false ? '+' : '-') + (p.role || '') + '>' + (p.attach || '')).sort().join(',');
  // Once any layer is told what it is (Left leg, Head 2...), the skeleton is built from those (Bones.buildFromParts)
  const usesRoles = () => R.parts.some((p) => p.visible !== false && p.role);
  const viewScale = () => view.getBoundingClientRect().width / R.W || 1;

  function toast(msg, ms = 2600) {
    const t = q('.rg-toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
  }

  /* ---------- page ---------- */
  function build() {
    root = h('div', { class: 'rigger hidden', role: 'dialog', 'aria-label': 'Character Rigger' },
      h('header', { class: 'rg-top' },
        h('button', { class: 'rg-btn rg-ghost', onclick: () => cancel() }, 'Cancel'),
        h('label', { class: 'rg-title' }, 'Character Rigger:', h('input', { class: 'rg-name', maxlength: 40, spellcheck: 'false', 'aria-label': 'Character name', oninput: (e) => { R.name = e.target.value; R.dirty = true; } })),
        h('nav', { class: 'rg-steps' }, [['1', 'Parts'], ['2', 'Skeleton'], ['3', 'Test it']].map(([n, label]) => h('button', { class: 'rg-step', dataset: { step: n }, onclick: () => go(+n) }, h('b', null, n), label))),
        h('div', { class: 'rg-right' },
          h('button', { class: 'rg-ib rg-undo', title: 'Undo (Ctrl+Z)', onclick: () => undo() }, icon('undo')),
          h('button', { class: 'rg-ib rg-redo', title: 'Redo (Ctrl+Y)', onclick: () => redo() }, icon('redo')),
          h('button', { class: 'rg-btn rg-primary', onclick: () => commit() }, 'Done'))),
      h('main', { class: 'rg-main' },
        h('section', { class: 'rg-stage' }, (view = h('canvas', { class: 'rg-view' })), h('div', { class: 'rg-hint' })),
        h('aside', { class: 'rg-side' }, h('h2', { class: 'rg-side-title' }), h('div', { class: 'rg-side-body' }))),
      h('div', { class: 'rg-toast', role: 'status' }));
    document.body.append(root);
    vx = view.getContext('2d');
    new ResizeObserver(() => { if (R) { fitView(); render(); } }).observe(q('.rg-stage'));
    view.addEventListener('pointerdown', onDown);
    view.addEventListener('pointermove', onMove);
    view.addEventListener('pointerup', onUp);
    view.addEventListener('pointercancel', onUp);
    view.addEventListener('pointerleave', () => { if (!act && (hoverJoint || hoverBone >= 0)) { hoverJoint = null; hoverBone = -1; render(); } });
    for (const t of ['touchstart', 'touchmove']) view.addEventListener(t, (e) => e.preventDefault(), { passive: false });
    // While open, keys belong to the Rigger (Ctrl+Z is its own undo; tool keys must not reach the editor).
    window.addEventListener('keydown', (e) => {
      if (!R || document.querySelector('.backdrop')) return; // a question box over the Rigger handles its own keys
      if (e.target.closest && e.target.closest('input, select, textarea')) return;
      e.stopPropagation();
      const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (mod && k === 'y') { e.preventDefault(); redo(); }
      else if (k === 'escape') cancel();
    }, true);
  }
  function fitView() {
    const r = q('.rg-stage').getBoundingClientRect(), k = Math.max(0.05, Math.min((r.width - 36) / R.W, (r.height - 36) / R.H));
    view.style.width = Math.floor(R.W * k) + 'px'; view.style.height = Math.floor(R.H * k) + 'px';
  }

  /* ---------- open, cancel, done ---------- */
  /** Open the Rigger: on a group (rigged or not, or a layer inside one) its layers are the parts; with nothing,
      the drawn layers of this frame are picked and Done puts them in a new group. */
  /* "Rig character": choose what becomes the character, a group of layers or a single layer. */
  function pick(anchor) {
    if (!Doc.p) return;
    const drawn = (l) => { const c = Doc.shownCell(Doc.frame, l); return !!(c && c.canvas && trimBounds(c.canvas)); };
    const groups = Doc.p.layers.filter((l) => l.kind === 'group' && !Doc.riggedGroupOf(l) && Doc.partsOf(l).some(drawn)).reverse();
    const layers = Doc.p.layers.filter((l) => l.kind !== 'group' && !l.rig && !l.parent && drawn(l)).reverse();
    const chars = Doc.p.layers.filter((l) => l.kind === 'group' && BoneRig.is(l.rig)).reverse();
    if (!groups.length && !layers.length && !chars.length) { UI.toast('Draw your character first (each body part on its own layer is best), then rig it.', 3600); return; }
    UI.menu(anchor, [
      ...groups.map((g) => ({ label: `${g.name} (group, ${Doc.partsOf(g).filter(drawn).length} layers)`, icon: 'folder', onClick: () => open(g) })),
      ...layers.map((l) => ({ label: `${l.name} (one layer)`, icon: 'layers', onClick: () => open(l) })),
      chars.length ? '-' : null,
      ...chars.map((g) => ({ label: `Change ${g.name}`, icon: 'figure', onClick: () => open(g) })),
    ]);
  }
  function open(target = null) {
    if (!Doc.p) return;
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    Player.stop();
    if (!root) build();
    const p = Doc.p, group = target && target.kind === 'group' ? target : target ? Doc.riggedGroupOf(target) || Doc.groupOf(target) : null;
    const single = target && !group && target.kind !== 'group' ? target : null; // just one layer
    const editing = group && BoneRig.is(group.rig) ? group : null;
    R = {
      W: p.width, H: p.height, group, layer: editing, frame: Doc.frame, name: group ? group.name : 'Character ' + (Rig.rigLayers().length + 1),
      parts: [], keep: [], skel: null, soft: editing ? editing.rig.soft : 0.5, fitSig: '', fitTouched: !!editing,
      pose: Skel.pose(), pins: {}, rigTool: 'turn', boneTool: 'move', showBones: true, tint: false, mirror: false, playing: null,
      selJoint: null, bonesOpen: false, step: 1, hist: { u: [], r: [] }, dirty: false,
    };
    if (group) {
      for (const l of Doc.partsOf(group)) if (!addPart(l, false)) R.keep.push(l); // empty layers just stay in the group
      if (editing) { R.skel = Skel.clone(editing.rig.skel); R.fitSig = partsSig(); }
    } else if (single) {
      addPart(single, false);
    } else {
      // start with the drawn layers on this frame that are not in a group, except ones that look like a background
      for (const l of available()) if (l.visible && !l.parent && !looksLikeBackground(l)) addPart(l, false);
    }
    q('.rg-name').value = R.name;
    root.classList.remove('hidden');
    document.body.classList.add('rigger-open');
    fitView();
    go(editing ? 2 : 1);
    syncUndo();
    clearInterval(draftT); draftT = setInterval(saveDraft, 2000);
  }

  /* ---------- the unfinished character is kept (Luke, 2026-12-21: "when I leave the app it does not save the guy I made, the bones disappear") ----------
     Nothing made in the Rigger is in the animation until Done, and leaving the app (the iPad may end the page) lost it all.
     So while it is open, what he did is kept in localStorage every 2 s and when the app is left; opening that animation
     again brings the Rigger back where he was (Editor.open → restore). Done or Leave throws it away. */
  const DRAFT = 'bipadipa-rig-draft';
  let draftT = 0;
  function saveDraft() {
    if (!R || !R.dirty || !Doc.p) return;
    try {
      localStorage.setItem(DRAFT, JSON.stringify({ pid: Doc.p.id, at: Date.now(), group: R.group ? R.group.id : null,
        frame: Doc.p.frames.indexOf(R.frame), name: R.name, soft: R.soft, step: R.step, skel: R.skel ? Skel.clone(R.skel) : null,
        parts: R.parts.map((p) => ({ src: p.src, name: p.name, visible: p.visible, bindTo: p.bindTo || '', role: p.role || '', attach: p.attach || '' })) }));
    } catch (e) { console.warn('The unfinished character could not be kept', e); }
  }
  function dropDraft() { clearInterval(draftT); draftT = 0; try { localStorage.removeItem(DRAFT); } catch (_) {} }
  function restore(savedAt = 0) {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(DRAFT) || 'null'); } catch (_) {}
    if (!d || !Doc.p || d.pid !== Doc.p.id || R) return false;
    const layer = (id) => Doc.p.layers.find((l) => l.id === id);
    const group = d.group ? layer(d.group) : null;
    // after Done or Leave the animation changed later than the draft (Done itself is a change): an old draft never comes back
    if (Date.now() - d.at > 30 * 86400000 || (d.group && !group) || savedAt > d.at) { dropDraft(); return false; }
    if (d.frame >= 0 && d.frame < Doc.p.frames.length) Doc.fi = d.frame;
    open(group);
    R.parts = [];
    for (const dp of d.parts || []) {
      const l = layer(dp.src);
      if (l && l.kind !== 'group' && addPart(l, false)) Object.assign(R.parts[R.parts.length - 1], { name: dp.name, visible: dp.visible, bindTo: dp.bindTo, role: dp.role, attach: dp.attach });
    }
    if (!R.parts.length) { close(); return false; }
    if (d.skel) R.skel = Skel.clone(d.skel);
    if (R.skel) cleanBindTo();
    R.name = d.name || R.name; q('.rg-name').value = R.name;
    R.soft = d.soft != null ? d.soft : R.soft;
    R.fitSig = partsSig(); R.fitTouched = true; R.dirty = true;
    go(R.skel ? clamp(d.step || 2, 1, 3) : 1);
    toast('Your character is back where you left it. Press Done to put it in.', 4200);
    return true;
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraft(); });
  window.addEventListener('pagehide', () => saveDraft());
  function looksLikeBackground(l) {
    if (/back ?ground|^bg\b|sky|scene|floor|ground|wall|room/i.test(l.name)) return true;
    const c = Doc.shownCell(Doc.frame, l), b = c && c.canvas && trimBounds(c.canvas);
    return !!b && b.w * b.h > 0.6 * Doc.p.width * Doc.p.height;
  }
  async function cancel() {
    if (R && R.dirty && !(await UI.confirm('Leave the Character Rigger?', 'Your changes to this character will not be kept.', 'Leave', true))) return;
    close();
  }
  function close() {
    dropDraft();
    stopMove();
    R = null; act = null;
    root.classList.add('hidden');
    document.body.classList.remove('rigger-open');
    Stage.dirty();
  }
  function commit() {
    if (!R.parts.some((p) => p.visible !== false)) { toast('Add at least one part first (step 1)'); go(1); return; }
    stopMove();
    if (!R.skel) ensureSkel(true);
    const name = R.name.trim() || 'Character', parts = R.parts.slice();
    const kids = parts.map((pt) => Doc.p.layers.find((l) => l.id === pt.src)).filter(Boolean);
    const editing = R.layer && Doc.p.layers.includes(R.layer) ? R.layer : null;
    Doc.change(editing ? 'Change character' : 'Make character', () => {
      const p = Doc.p;
      let g = R.group && p.layers.includes(R.group) ? R.group : null;
      if (!g) {
        const top = kids.reduce((a, b) => (p.layers.indexOf(b) > p.layers.indexOf(a) ? b : a));
        g = { ...Doc.newGroup(name), open: false };
        if (top.parent && !Doc.riggedGroupOf(top)) g.parent = top.parent; // stays in the group the drawing was in
        p.layers.splice(p.layers.indexOf(top) + 1, 0, g);
      }
      g.name = name;
      if (BoneRig.is(g.rig)) Object.assign(g.rig, { name, skel: Skel.clone(R.skel), soft: R.soft });
      else g.rig = BoneRig.make({ name, skel: R.skel, soft: R.soft });
      // layers taken out of the character leave it; new ones go in on top; groups inside it stay as they are
      for (const l of Doc.partsOf(g)) if (!kids.includes(l) && !R.keep.includes(l)) { if (g.parent) l.parent = g.parent; else delete l.parent; }
      // parts already in the character keep their slots (groups inside it stay where they are) and take the
      // Rigger's order among those slots; new parts go in on top
      const inside = kids.filter((l) => Doc.isUnder(l, g)), fresh = kids.filter((l) => !Doc.isUnder(l, g));
      const slots = inside.map((l) => p.layers.indexOf(l)).sort((a, b) => a - b), order = parts.map((pt) => inside.find((l) => l.id === pt.src)).filter(Boolean);
      const parentAt = slots.map((i) => p.layers[i].parent);
      slots.forEach((i, k) => { p.layers[i] = order[k]; order[k].parent = parentAt[k]; });
      p.layers = p.layers.filter((l) => !fresh.includes(l));
      p.layers.splice(p.layers.indexOf(g), 0, ...fresh);
      for (const l of fresh) l.parent = g.id;
      kids.forEach((l) => { const pt = parts.find((q) => q.src === l.id); l.name = pt.name; l.visible = pt.visible !== false; l.bindTo = pt.bindTo || ''; l.role = pt.role || ''; l.attach = pt.attach || ''; });
      Doc.li = p.layers.indexOf(g);
    });
    Saver.save(); // into the animation at once, before he can leave the app
    close();
    Rig.sel = null;
    Tools.set('rig');
    Rig.changed();
    Editor.toggleOptions(true);
    UI.toast(editing ? `"${name}" updated.` : `"${name}" is ready: a group with your layers in it. Drag its parts to pose it; each pose makes a key frame.`, 4600);
  }

  /* ---------- parts ---------- */
  function addPart(l, record = true) {
    const cell = Doc.shownCell(R.frame, l), b = cell && cell.canvas && trimBounds(cell.canvas);
    if (!b) return false;
    const before = record && snapParts();
    // a picture of what it shows on this frame, only the drawn area (a layer being drawn on is kept full size)
    R.parts.push({ id: uid(), name: l.name, c: cropCanvas(cell.canvas, b.x, b.y, b.w, b.h), x: cell.x + b.x, y: cell.y + b.y, visible: l.visible, bindTo: l.bindTo || '', src: l.id, role: l.role || '', attach: l.attach || '', fresh: record });
    if (record) { pushParts(before); R.dirty = true; }
    return true;
  }
  /* Layers that can join this character: drawn on this frame, not a group, not part of another character. */
  function available() {
    const used = new Set(R.parts.map((p) => p.src));
    return Doc.p.layers.filter((l) => l.kind !== 'group' && !l.rig && !used.has(l.id) && !(Doc.riggedGroupOf(l) && Doc.riggedGroupOf(l) !== R.group)
      && (() => { const c = Doc.shownCell(R.frame, l); return c && c.canvas && trimBounds(c.canvas); })());
  }
  const snapParts = () => R.parts.map((p) => ({ ...p }));
  function pushParts(before) {
    const after = snapParts();
    push({ undo: () => { R.parts = before.map((p) => ({ ...p })); }, redo: () => { R.parts = after.map((p) => ({ ...p })); } });
  }

  /* ---------- skeleton ---------- */
  /* Build the skeleton from what each layer is: every layer gets its own bones and moves only with them. */
  function buildSkel() {
    const res = Bones.buildFromParts(R.parts.map((p) => ({ key: p.src, role: p.visible !== false ? p.role || 'Other' : '', attach: p.attach || '',
      layer: { canvas: p.c, visible: p.visible !== false, x: p.x, y: p.y } })));
    if (!res) return false;
    R.skel = res.skel;
    for (const p of R.parts) p.bindTo = res.bind[p.src] || '';
    R.pose = Skel.pose(); R.pins = {}; R.selJoint = null;
    R.fitSig = partsSig(); R.fitTouched = false;
    return true;
  }
  /* Luke adds the bones himself (2026-12-21: "stop the auto generate bones thing and I just add the bones"). A new character
     starts with ONE bone over the drawing (bones are added from a dot or a bone, so there has to be a first one); every part
     moves with it until a bone is added where that part is drawn (joinNewBone) or picked in the Bones list. Nothing is ever
     placed or rebuilt by itself; a skeleton that exists is never touched. force = start over with one bone. */
  function ensureSkel(force) {
    if (R.skel && !force) {
      const root = R.skel.bones[0].id;
      for (const p of R.parts) if (p.fresh && !p.bindTo) p.bindTo = root; // a part added now moves with the first bone
      return false;
    }
    R.skel = Skel.create('free', { x0: 0, y0: 0, x1: R.W, y1: R.H });
    Skel.autoFit(R.skel, asLayers()); // only puts the one starting bone over the drawing
    const root = R.skel.bones[0].id;
    for (const p of R.parts) p.bindTo = root;
    R.pose = Skel.pose(); R.pins = {}; R.selJoint = null;
    R.fitSig = partsSig(); R.fitTouched = false;
    return true;
  }
  const meshOf = (part) => BoneRig.meshFor({ canvas: part.c, x: part.x, y: part.y }, R.skel, R.soft, part.bindTo);
  function bonesOf(part) {
    const set = new Set();
    for (const pc of meshOf(part).pieces) for (const i of pc.bones) set.add(i);
    return [...set].map((i) => T().bones[i]);
  }
  function partInfo(part) {
    if (part.visible === false) return 'Hidden';
    const bones = bonesOf(part);
    if (!bones.length) return 'Empty';
    return (bones.length > 1 ? 'Bends with: ' : 'Moves with: ') + bones.map((b) => b.name.replace(/^(Left|Right) /, '')).filter((n, k, a) => a.indexOf(n) === k).join(', ');
  }
  const touchingParts = () => R.parts.filter((p) => p.visible !== false && meshOf(p).pieces.some((pc) => pc.touching));
  // bones a part moves with ("a,b,c") that no longer exist are dropped
  function cleanBindTo() { for (const p of R.parts) if (p.bindTo) p.bindTo = p.bindTo.split(',').filter((id) => T().index[id] != null).join(','); }
  function skelChanged(before, msg, bindsBefore = null) {
    const after = Skel.clone(R.skel);
    R.fitTouched = true; R.dirty = true;
    cleanBindTo();
    const bindsAfter = R.parts.map((q) => q.bindTo), setBinds = (list) => { if (list) R.parts.forEach((q, i) => { if (i < list.length) q.bindTo = list[i]; }); };
    push({ undo: () => { R.skel = Skel.clone(before); setBinds(bindsBefore); cleanBindTo(); }, redo: () => { R.skel = Skel.clone(after); setBinds(bindsBefore && bindsAfter); cleanBindTo(); } });
    renderSide();
    if (msg) toast(msg, 3200);
  }
  function setKind(id) {
    if (R.skel.tid === id) return;
    stopMove();
    const before = Skel.clone(R.skel), beforePose = poseState();
    R.skel = Skel.create(id, { x0: 0, y0: 0, x1: R.W, y1: R.H });
    Skel.autoFit(R.skel, asLayers());
    R.fitSig = partsSig(); R.fitTouched = false; R.pose = Skel.pose(); R.pins = {}; R.selJoint = null; R.dirty = true;
    const after = Skel.clone(R.skel);
    cleanBindTo();
    push({ undo: () => { R.skel = Skel.clone(before); setPoseState(beforePose); cleanBindTo(); }, redo: () => { R.skel = Skel.clone(after); R.pose = Skel.pose(); R.pins = {}; cleanBindTo(); } });
    refresh();
    toast(Bones.Templates[id].name + ' skeleton placed on your character');
  }

  /* ---------- undo (the Rigger's own; Done makes one step in the animation) ---------- */
  function push(e) { R.hist.u.push(e); if (R.hist.u.length > 100) R.hist.u.shift(); R.hist.r.length = 0; syncUndo(); }
  function undo() { if (!R) return; stopMove(); const e = R.hist.u.pop(); if (!e) return; e.undo(); R.hist.r.push(e); refresh(); }
  function redo() { if (!R) return; stopMove(); const e = R.hist.r.pop(); if (!e) return; e.redo(); R.hist.u.push(e); refresh(); }
  function syncUndo() { q('.rg-undo').disabled = !R.hist.u.length; q('.rg-redo').disabled = !R.hist.r.length; }
  function refresh() { syncUndo(); renderSide(); render(); }
  const poseState = () => ({ pose: Skel.copyPose(R.pose), pins: JSON.parse(JSON.stringify(R.pins)) });
  function setPoseState(s) { R.pose = Skel.copyPose(s.pose); R.pins = JSON.parse(JSON.stringify(s.pins)); }
  function pushPose(before) { const after = poseState(); push({ undo: () => setPoseState(before), redo: () => setPoseState(after) }); }

  /* ---------- drawing the page ---------- */
  function render() {
    if (!R) return;
    if (view.width !== R.W || view.height !== R.H) { view.width = R.W; view.height = R.H; }
    vx.setTransform(1, 0, 0, 1, 0, 0);
    vx.clearRect(0, 0, R.W, R.H);
    drawContext(R.step === 1 ? 0.28 : 0.14);
    if (R.step === 1) drawFlat();
    else if (R.step === 2) {
      const Wd = Skel.world(R.skel, Skel.pose());
      if (R.tint) drawBent(Wd, 0.6); else drawFlat();
      const marking = R.boneTool === 'split' || R.boneTool === 'delete';
      drawBones(Wd, 0.5, marking ? hoverBone : -1, R.boneTool === 'delete' ? '#e94b4b' : '#6a4fd8');
      drawJointDots();
    } else {
      const Wd = Skel.world(R.skel, R.pose);
      drawBent(Wd, R.tint ? 0.6 : 0);
      if (R.showBones) drawBones(Wd, 0.42);
      drawHandles(Wd);
    }
  }
  /* The rest of the animation on this frame, faint, so you can see where the character stands. */
  function drawContext(alpha) {
    const p = Doc.p, used = new Set(R.parts.map((pt) => pt.src));
    vx.save();
    vx.globalAlpha = alpha;
    for (const l of p.layers) {
      if (l === R.group || (R.group && Doc.isUnder(l, R.group)) || used.has(l.id)) continue;
      const anc = Doc.ancestors(l);
      if (!l.visible || anc.some((g) => !g.visible)) continue;
      if (l.kind === 'group') { if (l.rig && !anc.some((g) => g.rig)) Rig.draw(vx, l, R.frame); continue; }
      if (anc.some((g) => g.rig)) continue;
      if (l.rig) Rig.draw(vx, l, R.frame); else Render.drawCell(vx, R.frame.cells[l.id]);
    }
    vx.restore();
  }
  function drawFlat() { for (const p of R.parts) if (p.visible !== false) vx.drawImage(p.c, p.x, p.y); }
  function drawBent(Wd, tint) {
    const list = [];
    for (const p of R.parts) if (p.visible !== false) for (const pc of meshOf(p).pieces) { Bind.skin(pc, Wd); list.push(pc); }
    MeshDraw.render(vx, list, R.W, R.H, tint);
  }
  function drawBones(Wd, alpha, mark = -1, markColor = '#6a4fd8') {
    const u = 1 / viewScale();
    for (const { b, h: a, t } of Skel.segments(R.skel, Wd)) {
      const L = dist(a, t) || 1, dx = (t.x - a.x) / L, dy = (t.y - a.y) / L, w = Math.min(L * 0.15, 9 * u), m = { x: a.x + dx * L * 0.2, y: a.y + dy * L * 0.2 };
      vx.beginPath(); vx.moveTo(a.x, a.y); vx.lineTo(m.x - dy * w, m.y + dx * w); vx.lineTo(t.x, t.y); vx.lineTo(m.x + dy * w, m.y - dx * w); vx.closePath();
      vx.globalAlpha = b.i === mark ? 0.95 : alpha; vx.fillStyle = b.i === mark ? markColor : b.color; vx.fill();
      vx.globalAlpha = Math.min(1, alpha + 0.35); vx.strokeStyle = b.i === mark ? INK : '#fff'; vx.lineWidth = (b.i === mark ? 2.5 : 1.5) * u; vx.stroke();
      vx.globalAlpha = 1;
    }
    if (mark >= 0) { const sg = Skel.segments(R.skel, Wd)[mark]; label(pt2(sg.h, sg.t, 0.5), sg.b.name, u); }
  }
  function drawJointDots() {
    const u = 1 / viewScale(), J = R.skel.joints;
    for (const [k, p] of Object.entries(J)) {
      if (R.skel.derived[k]) continue;
      const on = k === dragJoint || k === hoverJoint, isRoot = k === T().root;
      if (k === R.selJoint) { vx.beginPath(); vx.arc(p.x, p.y, 14 * u, 0, TAU); vx.strokeStyle = '#6a4fd8'; vx.lineWidth = 3 * u; vx.stroke(); }
      vx.beginPath(); vx.arc(p.x, p.y, (on ? 9 : 7) * u, 0, TAU);
      vx.fillStyle = isRoot ? '#6a4fd8' : '#f08a24'; vx.fill(); vx.lineWidth = 2.5 * u; vx.strokeStyle = on ? INK : '#fff'; vx.stroke();
    }
    if (R.boneTool === 'move' && !dragJoint) {
      for (const s of midDots()) {
        const on = hoverMid && hoverMid.id === s.id;
        vx.beginPath(); vx.arc(s.at.x, s.at.y, (on ? 7 : 5) * u, 0, TAU);
        vx.fillStyle = '#fff'; vx.fill(); vx.lineWidth = 2.5 * u; vx.strokeStyle = '#6a4fd8'; vx.stroke();
      }
    }
    const k = dragJoint || hoverJoint;
    if (k && R.boneTool !== 'split' && R.boneTool !== 'delete') label(J[k], T().names[k] || 'Dot', u);
    if (act && act.add) {
      const a = act.add, e = act.end;
      vx.save(); vx.setLineDash([8 * u, 6 * u]); vx.lineCap = 'round'; vx.strokeStyle = '#6a4fd8'; vx.lineWidth = 4 * u;
      vx.beginPath(); vx.moveTo(a.x, a.y); vx.lineTo(e.x, e.y); vx.stroke(); vx.restore();
      vx.beginPath(); vx.arc(e.x, e.y, 7 * u, 0, TAU); vx.fillStyle = '#f08a24'; vx.fill(); vx.lineWidth = 2.5 * u; vx.strokeStyle = '#fff'; vx.stroke();
    }
  }
  function label(p, text, u) {
    vx.font = `600 ${13 * u}px "Segoe UI", system-ui, sans-serif`;
    const w = vx.measureText(text).width + 16 * u, x = clamp(p.x - w / 2, 4, R.W - w - 4), y = p.y - 34 * u;
    vx.fillStyle = 'rgba(28,35,51,.9)'; vx.beginPath(); vx.roundRect(x, y, w, 22 * u, 6 * u); vx.fill();
    vx.fillStyle = '#fff'; vx.textBaseline = 'middle'; vx.fillText(text, x + 8 * u, y + 11 * u);
  }
  function drawHandles(Wd) {
    const u = 1 / viewScale(), rp = { x: Wd[0].Hx, y: Wd[0].Hy };
    for (const c of Object.keys(T().chains)) {
      const e = Skel.endOf(R.skel, Wd, c), pin = R.pins[c];
      if (pin) {
        vx.beginPath(); vx.moveTo(pin.x, pin.y); vx.lineTo(pin.x + 9 * u, pin.y - 16 * u); vx.lineWidth = 3 * u; vx.strokeStyle = '#d93b3b'; vx.stroke();
        vx.beginPath(); vx.arc(pin.x + 10 * u, pin.y - 18 * u, 6 * u, 0, TAU); vx.fillStyle = '#e94b4b'; vx.fill(); vx.lineWidth = 2 * u; vx.strokeStyle = '#fff'; vx.stroke();
      }
      if (!R.showBones && !pin) continue;
      vx.beginPath(); vx.arc(e.x, e.y, 6 * u, 0, TAU); vx.fillStyle = pin ? '#e94b4b' : '#f08a24'; vx.fill(); vx.lineWidth = 2 * u; vx.strokeStyle = '#fff'; vx.stroke();
    }
    vx.beginPath(); vx.arc(rp.x, rp.y, 10 * u, 0, TAU); vx.fillStyle = '#6a4fd8'; vx.fill(); vx.lineWidth = 3 * u; vx.strokeStyle = '#fff'; vx.stroke();
    vx.beginPath(); vx.moveTo(rp.x - 5 * u, rp.y); vx.lineTo(rp.x + 5 * u, rp.y); vx.moveTo(rp.x, rp.y - 5 * u); vx.lineTo(rp.x, rp.y + 5 * u); vx.lineWidth = 2 * u; vx.stroke();
  }

  /* ---------- input ---------- */
  const pt = (e) => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * R.W / r.width, y: (e.clientY - r.top) * R.H / r.height }; };
  function onDown(e) {
    if (!R || act || e.button > 0) return;
    if (R.playing) { stopMove(); return; }
    const p = pt(e);
    act = { id: e.pointerId, p0: p, moved: false };
    try { view.setPointerCapture(e.pointerId); } catch (_) {}
    if (R.step === 2) downFit(p); else if (R.step === 3) downPose(p); else act.none = true;
    if (act && act.none) act = null;
    render();
  }
  function onMove(e) {
    if (!R) return;
    const p = pt(e);
    if (!act) { hover(p); return; }
    if (e.pointerId !== act.id) return;
    if (dist(p, act.p0) * viewScale() > 4) act.moved = true;
    if (R.step === 2) moveFit(p); else movePose(p);
    render();
  }
  function onUp(e) {
    if (!R || !act || e.pointerId !== act.id) return;
    if (R.step === 2) upFit(); else upPose();
    act = null;
    render();
  }
  function hover(p) {
    if (R.step === 2) {
      const marking = R.boneTool === 'split' || R.boneTool === 'delete';
      const k = marking ? null : jointAt(p), b = marking ? boneNear(p) : -1;
      const m = !k && R.boneTool === 'move' ? midAt(p) : null;
      if (k !== hoverJoint || b !== hoverBone || (m && m.id) !== (hoverMid && hoverMid.id)) { hoverJoint = k; hoverBone = b; hoverMid = m; render(); }
      view.style.cursor = marking ? (b >= 0 ? 'pointer' : 'default') : R.boneTool === 'add' ? 'crosshair' : k || m ? 'grab' : 'default';
    } else view.style.cursor = R.step === 3 ? 'grab' : 'default';
  }

  /* step 2: fit the skeleton; add, split, delete bones */
  function jointAt(p) {
    const r = 24 / viewScale();
    let best = null, bd = r;
    for (const [k, j] of Object.entries(R.skel.joints)) { if (R.skel.derived[k]) continue; const d = dist(p, j); if (d < bd) { bd = d; best = k; } }
    return best;
  }
  function boneNear(p, r = 18 / viewScale()) {
    let best = -1, bd = r;
    for (const { b, h: a, t } of Skel.segments(R.skel, Skel.world(R.skel, Skel.pose()))) {
      const dx = t.x - a.x, dy = t.y - a.y, l2 = dx * dx + dy * dy || 1, u = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
      const d = Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
      if (d < bd) { bd = d; best = b.i; }
    }
    return best;
  }
  function downFit(p) {
    const tool = R.boneTool, J = Skel.allJoints(R.skel);
    if (tool === 'add') {
      const k = jointAt(p);
      act.add = k ? { joint: k, x: J[k].x, y: J[k].y } : { x: p.x, y: p.y, parent: T().bones[Math.max(0, boneNear(p, Infinity))].id };
      act.end = p;
      return;
    }
    if (tool === 'split' || tool === 'delete') {
      act.none = true;
      const bi = boneNear(p);
      if (bi < 0) { toast(tool === 'split' ? 'Tap on a bone to split it in two' : 'Tap on a bone to delete it'); return; }
      const bone = T().bones[bi], before = Skel.clone(R.skel);
      if (tool === 'split') { const binds = R.parts.map((q) => q.bindTo); splitAt(bone.id, p); skelChanged(before, bone.name.replace(/ \d+$/, '') + ' is split in two, so it can bend in the middle', binds); }
      else if (bi === 0) toast('The main bone stays: everything else hangs from it');
      else { const n = Skel.deleteBone(R.skel, bone.id); skelChanged(before, (n > 1 ? 'Deleted ' + bone.name + ' and ' + (n - 1) + ' more hanging from it' : 'Deleted ' + bone.name) + ' (Undo brings it back)'); }
      hoverBone = -1;
      return;
    }
    const k = jointAt(p);
    if (!k) {
      // the small dot in the middle of a bone: drag it to make a new bend there (Luke, 2026-12-06)
      const mid = midAt(p);
      if (mid) { act.split = mid; act.before = Skel.clone(R.skel); act.binds = R.parts.map((q) => q.bindTo); return; }
      act.none = true; return;
    }
    dragJoint = k; act.before = Skel.clone(R.skel); act.off = { x: R.skel.joints[k].x - p.x, y: R.skel.joints[k].y - p.y };
  }
  /* A bone added by hand joins the parts drawn where it lies (or else the parts its parent bone moves), so it really
     moves something when the parts have their own bones (body parts set). Parts that bend with every bone get it anyway. */
  function inkNear(part, x, y, r = 6) {
    const c = part.c, lx = Math.round(x - part.x), ly = Math.round(y - part.y);
    const x0 = Math.max(0, lx - r), y0 = Math.max(0, ly - r), x1 = Math.min(c.width, lx + r + 1), y1 = Math.min(c.height, ly + r + 1);
    if (x1 <= x0 || y1 <= y0) return false;
    const d = c.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 20) return true;
    return false;
  }
  function joinNewBone(bone) {
    const listed = R.parts.filter((q) => q.visible !== false && q.bindTo);
    if (!listed.length) return [];
    const J = Skel.allJoints(R.skel), a = J[bone.from], t = J[bone.to];
    let to = listed.filter((q) => [0.25, 0.5, 0.75, 1].some((u) => inkNear(q, a.x + (t.x - a.x) * u, a.y + (t.y - a.y) * u)));
    if (!to.length) to = listed.filter((q) => q.bindTo.split(',').includes(bone.parent));
    for (const q of to) q.bindTo += ',' + bone.id;
    return to.map((q) => q.name);
  }
  /* Which bones a part moves with: its own list, or (no list) the bones it bends with on its own. */
  const boundIds = (part) => part.bindTo ? part.bindTo.split(',') : bonesOf(part).map((b) => b.id);
  /* Pick by hand which parts a bone moves (the Bones list). */
  function toggleMoves(bone, part) {
    const list = boundIds(part), on = list.includes(bone.id);
    const next = on ? list.filter((id) => id !== bone.id) : [...list, bone.id];
    if (!next.length) { toast(part.name + ' needs at least one bone to move with'); return; }
    const before = R.parts.map((q) => q.bindTo);
    part.bindTo = next.join(',');
    const after = R.parts.map((q) => q.bindTo), set = (l) => R.parts.forEach((q, i) => { if (i < l.length) q.bindTo = l[i]; });
    push({ undo: () => set(before), redo: () => set(after) });
    R.dirty = true;
    renderSide(); render();
  }
  /* Cut a bone in two at p. The new half moves the same layers as the bone it came from. */
  function splitAt(id, p) {
    const c = Skel.splitBone(R.skel, id, p);
    for (const q of R.parts) if (q.bindTo && q.bindTo.split(',').includes(id)) q.bindTo += ',' + c.id;
    return c;
  }
  /* The middle of a bone (long enough to have one) near p: { id, at }. */
  function midAt(p) {
    const r = 18 / viewScale();
    let best = null, bd = r;
    for (const s of midDots()) { const d = dist(p, s.at); if (d < bd) { bd = d; best = s; } }
    return best;
  }
  function midDots() {
    const out = [], k = viewScale();
    for (const { b, h: a, t } of Skel.segments(R.skel, Skel.world(R.skel, Skel.pose()))) if (dist(a, t) * k >= 44) out.push({ id: b.id, at: pt2(a, t, 0.5) });
    return out;
  }
  function moveFit(p) {
    if (act.add) { act.end = p; return; }
    if (act.split && !act.split.done) {
      if (!act.moved) return;
      const bone = R.skel.bones.find((o) => o.id === act.split.id);
      splitAt(bone.id, act.split.at);
      act.split.done = true;
      dragJoint = bone.to; // the new bend
      act.off = { x: 0, y: 0 };
    }
    const J = R.skel.joints, k = dragJoint, v = { x: clamp(p.x + act.off.x, 0, R.W), y: clamp(p.y + act.off.y, 0, R.H) };
    J[k] = v;
    const tw = Bones.twinOf(k);
    if (R.mirror && R.skel.tid === 'person') {
      if (tw && J[tw]) J[tw] = { x: 2 * J.pelvis.x - v.x, y: v.y };
      else if (!tw && k !== 'pelvis' && !k.startsWith('j')) J[k] = { x: J.pelvis.x, y: v.y };
    }
    R.skel.ver++;
  }
  function upFit() {
    if (act.split) {
      if (act.split.done) skelChanged(act.before, 'New bend added. It moves like a joint now; drag it where the part should bend.', act.binds);
      else toast('Drag the small dot to make a new bend in this bone');
      dragJoint = null;
      return;
    }
    if (act.add) {
      const a = act.add, e = act.end;
      if (dist(a, e) * viewScale() < 14) toast('Drag to draw a bone: start on a dot or a bone, then pull out to where it ends');
      else {
        const before = Skel.clone(R.skel), binds = R.parts.map((q) => q.bindTo), bone = Skel.addBone(R.skel, a, { x: clamp(e.x, 0, R.W), y: clamp(e.y, 0, R.H) });
        R.selJoint = bone.to;
        const joined = joinNewBone(bone);
        skelChanged(before, bone.name + ' added' + (joined.length ? ', it moves ' + joined.join(', ') : '') + '. Drag from its end dot to add the next bone. Pick what it moves in the Bones list.', binds);
      }
      return;
    }
    if (act.moved) {
      const before = act.before, after = Skel.clone(R.skel);
      R.fitTouched = true; R.dirty = true;
      push({ undo: () => { R.skel = Skel.clone(before); }, redo: () => { R.skel = Skel.clone(after); } });
      renderSide();
    }
    dragJoint = null;
  }

  /* step 3: test poses */
  function pickBone(p) {
    for (let i = R.parts.length - 1; i >= 0; i--) {
      const part = R.parts[i];
      if (part.visible === false) continue;
      for (const pc of meshOf(part).pieces) { const b = Bind.boneAt(pc, p.x, p.y); if (b >= 0) return b; }
    }
    if (!R.showBones) return -1;
    const Wd = Skel.world(R.skel, R.pose), r = 14 / viewScale();
    let best = -1, bd = r;
    for (const { b, h: a, t } of Skel.segments(R.skel, Wd)) {
      const dx = t.x - a.x, dy = t.y - a.y, l2 = dx * dx + dy * dy || 1, u = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
      const d = Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
      if (d < bd) { bd = d; best = b.i; }
    }
    return best;
  }
  function downPose(p) {
    const Wd = Skel.world(R.skel, R.pose), r = 20 / viewScale(), Tt = T();
    act.before = poseState();
    if (dist(p, { x: Wd[0].Hx, y: Wd[0].Hy }) < r) { act.kind = 'move'; act.t0 = { x: R.pose.tx, y: R.pose.ty }; return; }
    for (const c of Object.keys(Tt.chains)) {
      const e = Skel.endOf(R.skel, Wd, c);
      if ((R.showBones || R.pins[c]) && dist(p, e) < r * 0.8) { act.kind = 'reach'; act.chain = c; act.e0 = e; act.tap = true; return; }
    }
    const bi = pickBone(p);
    if (bi < 0) { act.none = true; toast('Drag a part of the character'); return; }
    const bone = Tt.bones[bi], chain = Tt.chainOf[bone.id];
    if (R.rigTool === 'move') { act.kind = 'move'; act.t0 = { x: R.pose.tx, y: R.pose.ty }; return; }
    if (R.rigTool === 'reach' && chain && bone.id !== Tt.chains[chain].bones[0]) { act.kind = 'reach'; act.chain = chain; act.e0 = Skel.endOf(R.skel, Wd, chain); return; }
    if (R.rigTool === 'reach' && !chain && bone.parent) { act.kind = 'ccd'; act.bi = bi; act.local = Skel.toRest(Wd, bi, p); return; }
    const pv = { x: Wd[bi].Hx, y: Wd[bi].Hy };
    act.kind = 'turn'; act.bone = bone.id; act.chain = chain; act.pivot = pv; act.ang = Math.atan2(p.y - pv.y, p.x - pv.x); act.acc = 0; act.r0 = R.pose.rot[bone.id] || 0;
  }
  function movePose(p) {
    const s = R.skel;
    if (act.kind === 'move') { R.pose.tx = act.t0.x + p.x - act.p0.x; R.pose.ty = act.t0.y + p.y - act.p0.y; Skel.applyPins(s, R.pose, R.pins); }
    else if (act.kind === 'turn') {
      const a = Math.atan2(p.y - act.pivot.y, p.x - act.pivot.x);
      act.acc += Bones.wrapAngle(a - act.ang); act.ang = a;
      R.pose.rot[act.bone] = act.r0 + act.acc;
      Skel.applyPins(s, R.pose, R.pins, act.chain);
    } else if (act.kind === 'reach') {
      if (!act.moved) return;
      Skel.reach(s, R.pose, act.chain, { x: act.e0.x + p.x - act.p0.x, y: act.e0.y + p.y - act.p0.y }, act.e0.th);
      Skel.applyPins(s, R.pose, R.pins, act.chain);
    } else if (act.kind === 'ccd') { Skel.ccd(s, R.pose, act.bi, act.local, p); Skel.applyPins(s, R.pose, R.pins); }
  }
  function upPose() {
    const c = act.chain, name = (ch) => (T().chains[ch] || {}).name || 'It';
    if (act.kind === 'reach' && act.tap && !act.moved) {
      const before = act.before;
      if (R.pins[c]) { delete R.pins[c]; toast(name(c) + ' unpinned'); }
      else { R.pins[c] = Skel.endOf(R.skel, Skel.world(R.skel, R.pose), c); toast(name(c) + ' pinned: it stays put while you move the body'); }
      pushPose(before);
      renderSide();
      return;
    }
    if (!act.moved) return;
    if (c && R.pins[c]) R.pins[c] = Skel.endOf(R.skel, Skel.world(R.skel, R.pose), c);
    pushPose(act.before);
  }

  /* ---------- try a move: short looping animations made from poses ---------- */
  const deg = Math.PI / 180, smooth = (t) => t * t * (3 - 2 * t);
  const bump = (u, a, m, b) => (u <= a || u >= b ? 0 : u < m ? smooth((u - a) / (m - a)) : 1 - smooth((u - m) / (b - m)));
  const MOVES = {
    wave: { name: 'Wave', secs: 1.6, kinds: ['person'], at(u, ht) {
      const ph = u * TAU, r = {};
      r.upperArmL = 150 * deg; r.forearmL = (18 + 30 * Math.sin(ph * 2)) * deg; r.handL = 12 * Math.sin(ph * 2 + 0.6) * deg;
      r.upperArmR = (-6 + 4 * Math.sin(ph)) * deg; r.head = 7 * Math.sin(ph) * deg; r.chest = -3 * Math.sin(ph) * deg; r.spine = 2 * Math.sin(ph) * deg;
      return { rot: r, tx: 0, ty: -0.006 * ht * Math.sin(ph * 2) };
    } },
    dance: { name: 'Dance', secs: 1.4, kinds: ['person'], at(u, ht) {
      const ph = u * TAU, s = Math.sin(ph), r = {};
      r.spine = -7 * s * deg; r.chest = -4 * s * deg; r.head = 9 * Math.sin(ph + 0.7) * deg;
      r.upperArmL = (75 + 50 * s) * deg; r.forearmL = (45 + 35 * Math.sin(ph + 1)) * deg;
      r.upperArmR = -(75 - 50 * s) * deg; r.forearmR = -(45 - 35 * Math.sin(ph + 1)) * deg;
      r.thighL = (6 + 8 * s) * deg; r.shinL = -(6 + 14 * Math.max(0, s)) * deg; r.footL = 8 * Math.max(0, s) * deg;
      r.thighR = -(6 - 8 * s) * deg; r.shinR = (6 + 14 * Math.max(0, -s)) * deg; r.footR = -8 * Math.max(0, -s) * deg;
      return { rot: r, tx: 0.035 * ht * s, ty: 0.012 * ht * (1 - Math.cos(ph * 2)) / 2 };
    } },
    jump: { name: 'Jump', secs: 1.5, kinds: ['person'], at(u, ht) {
      const cr = bump(u, 0, 0.26, 0.4) + bump(u, 0.7, 0.82, 1), up = bump(u, 0.3, 0.52, 0.74), r = {};
      for (const [sd, sg] of [['L', 1], ['R', -1]]) {
        r['thigh' + sd] = sg * (32 * cr + 6 * up) * deg; r['shin' + sd] = -sg * (62 * cr - 10 * up) * deg; r['foot' + sd] = sg * (30 * cr + 10 * up) * deg;
        r['upperArm' + sd] = sg * (25 * cr + 140 * up) * deg; r['forearm' + sd] = sg * (30 * cr + 10 * up) * deg;
      }
      r.head = -6 * up * deg + 4 * cr * deg;
      return { rot: r, tx: 0, ty: 0.06 * ht * cr - 0.2 * ht * up };
    } },
    walk: { name: 'Walk', secs: 1.1, kinds: ['quad'], at(u, ht) {
      const ph = u * TAU, r = {};
      const leg = (up, shin, paw, a, back) => { r[up] = 24 * Math.sin(a) * deg; r[shin] = (back ? 1 : -1) * 26 * Math.max(0, Math.cos(a)) * deg; r[paw] = -0.6 * (r[up] + r[shin]); };
      leg('legFN', 'shinFN', 'pawFN', ph, false); leg('legBF', 'shinBF', 'pawBF', ph, true);
      leg('legFF', 'shinFF', 'pawFF', ph + Math.PI, false); leg('legBN', 'shinBN', 'pawBN', ph + Math.PI, true);
      r.spine = 2 * Math.sin(2 * ph) * deg; r.neck = 3 * Math.sin(2 * ph + 0.5) * deg; r.head = -3 * Math.sin(2 * ph + 0.5) * deg;
      r.tail1 = 14 * Math.sin(2 * ph) * deg; r.tail2 = 20 * Math.sin(2 * ph - 0.9) * deg;
      return { rot: r, tx: 0, ty: -0.012 * ht * Math.abs(Math.sin(ph)) };
    } },
    wiggle: { name: 'Wiggle', secs: 1.6, at(u, ht) {
      const ph = u * TAU, Rr = Skel.rest(R.skel), depth = [], r = {};
      for (const b of Rr) { depth[b.i] = b.parent < 0 ? 0 : depth[b.parent] + 1; if (b.parent >= 0) r[b.id] = (b.core ? 5 : 13) * Math.sin(ph - 0.9 * depth[b.i]) * deg; }
      return { rot: r, tx: 0, ty: -0.01 * ht * Math.sin(2 * ph) };
    } },
  };
  function playMove(id) {
    if (R.playing) { const same = R.playing.id === id; stopMove(); if (same) return; }
    R.playing = { id, t0: performance.now(), keep: poseState() };
    R.pins = {};
    const tick = () => {
      if (!R || !R.playing) return;
      const m = MOVES[R.playing.id], u = ((performance.now() - R.playing.t0) / 1000 / m.secs) % 1;
      R.pose = m.at(u, Skel.height(R.skel));
      render();
      R.playing.raf = requestAnimationFrame(tick);
    };
    tick();
    renderSide();
  }
  function stopMove() {
    if (!R || !R.playing) return;
    cancelAnimationFrame(R.playing.raf);
    const k = R.playing.keep;
    R.playing = null;
    setPoseState(k);
    renderSide(); render();
  }

  /* ---------- right panel ---------- */
  const btn = (label, cls, fn, extra = {}) => h('button', { class: 'rg-btn ' + cls, onclick: fn, ...extra }, label);
  const toggle = (label, on, fn) => h('label', { class: 'rg-toggle' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => fn(e.target.checked) }), label);
  /* Hold a part's grip (or its picture) and drag it up or down: higher in the list = in front (Luke, 2026-12-13: holding
     a part to move it did nothing, "nothing lifts"). The grip and picture don't scroll the list, so a finger, the Pencil
     or the mouse drags straight away; it follows the finger and the other parts slide out of its way (Luke, 2026-12-14: "smooth"); letting go glides it into the gap. One undo step. */
  function dragRow(handle, rowEl, part) {
    handle.addEventListener('touchmove', (ev) => { if (ev.cancelable) ev.preventDefault(); }, { passive: false }); // Safari: never scroll from here
    // the iPad: fingers and the Pencil go through Safari's touch events (see Timeline.layerDrag); elsewhere pointer events
    const ios = () => Timeline.touchPath != null ? Timeline.touchPath : /iPad|iPhone|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    handle.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || !R || (e.pointerType !== 'mouse' && ios())) return;
      e.preventDefault();
      const d = begin(e.clientY);
      const move = (ev) => { if (ev.pointerId !== e.pointerId) return; d.move(ev.clientY, ev); if (d.started() && !handle.hasPointerCapture?.(e.pointerId)) { try { handle.setPointerCapture(e.pointerId); } catch (_) {} } };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
        d.end(ev.type === 'pointerup');
      };
      document.addEventListener('pointermove', move, { passive: false }); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    });
    handle.addEventListener('touchstart', (e) => {
      if (!R || !ios() || e.touches.length > 1) return;
      const t = e.changedTouches[0], id = t.identifier, d = begin(t.clientY);
      const mine = (ev) => [...ev.changedTouches].find((x) => x.identifier === id);
      const move = (ev) => { const x = mine(ev); if (x) d.move(x.clientY, ev); };
      const end = (ev) => {
        if (!mine(ev)) return;
        handle.removeEventListener('touchmove', move); handle.removeEventListener('touchend', end); handle.removeEventListener('touchcancel', end);
        d.end(ev.type === 'touchend');
      };
      handle.addEventListener('touchmove', move, { passive: false }); handle.addEventListener('touchend', end); handle.addEventListener('touchcancel', end);
    }, { passive: true });
    function begin(y0) {
      const list = rowEl.parentElement;
      let sc = list; while (sc && sc !== document.body && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
      let moving = false, to = -1, lastY = y0, timer = 0, rs = [], B = 0, natTop = 0, i0 = 0, startScroll = 0;
      const nat = new Map(); // row → { top, h, c }: where it sits, and where it sits with the dragged row taken out
      const lift = () => {
        startScroll = sc ? sc.scrollTop : 0;
        rs = [...list.children].filter((r) => r !== rowEl && r.dataset && r.dataset.part);
        const b0 = rowEl.getBoundingClientRect(); natTop = b0.top + startScroll; B = b0.height;
        for (const r of rs) { const b = r.getBoundingClientRect(), top = b.top + startScroll; nat.set(r, { top, h: b.height, c: top > natTop ? top - B : top }); r.style.transition = 'transform .16s ease'; }
        i0 = rs.filter((r) => nat.get(r).top < natTop).length;
        rowEl.style.transition = 'none';
        rowEl.classList.add('rg-lifted');
      };
      // the dragged row follows the finger; the rows it has passed half-way slide to its other side
      const place = () => {
        const dy = lastY - y0 + ((sc ? sc.scrollTop : 0) - startScroll), p = natTop + dy;
        rowEl.style.transform = `translateY(${dy}px)`;
        to = rs.filter((r) => { const n = nat.get(r); return p > n.c + n.h / 2; }).length;
        rs.forEach((r, i) => { const n = nat.get(r), d = n.c + (i >= to ? B : 0) - n.top, v = d ? `translateY(${d}px)` : ''; if (r.style.transform !== v) r.style.transform = v; });
      };
      const edge = () => { // near the top or bottom of the panel: it scrolls along
        if (!moving || !sc) return;
        const b = sc.getBoundingClientRect(), d = lastY < b.top + 40 ? -8 : lastY > b.bottom - 40 ? 8 : 0;
        if (d) { sc.scrollTop += d; place(); }
        timer = requestAnimationFrame(edge);
      };
      const move = (y, ev) => {
        lastY = y;
        if (!moving) {
          if (Math.abs(lastY - y0) < 4) { if (ev.cancelable) ev.preventDefault(); return; }
          moving = true;
          lift();
          timer = requestAnimationFrame(edge);
        }
        if (ev.cancelable) ev.preventDefault();
        place();
      };
      const end = (ok) => {
        cancelAnimationFrame(timer);
        if (!moving) return;
        moving = false;
        const go = ok && to >= 0 && to !== i0 && R;
        // glide into the gap (or back home), then make the move
        let off = 0;
        if (go) { const n = rs[to] ? nat.get(rs[to]) : null, last = rs[rs.length - 1]; off = (n ? n.c : last ? nat.get(last).c + nat.get(last).h : natTop) - natTop; }
        else rs.forEach((r) => { r.style.transform = ''; });
        rowEl.style.transition = 'transform .14s ease'; rowEl.style.transform = off ? `translateY(${off}px)` : '';
        setTimeout(() => {
          for (const r of [rowEl, ...rs]) { r.style.transition = 'none'; r.style.transform = ''; }
          rowEl.classList.remove('rg-lifted');
          void list.offsetHeight;
          for (const r of [rowEl, ...rs]) r.style.transition = '';
          if (!go || !R) return;
          const top = R.parts.slice().reverse().filter((p) => p !== part); // top (in front) first, without it
          top.splice(to, 0, part);
          const next = top.reverse();
          if (next.every((p, k) => p === R.parts[k])) return;
          const before = snapParts();
          R.parts.splice(0, R.parts.length, ...next);
          pushParts(before); R.dirty = true; refresh();
        }, 150);
      };
      return { move, end, started: () => moving };
    }
  }
  function thumb(c, x0 = 0, y0 = 0) {
    const t = h('canvas', { width: 108, height: 72 });
    const b = c.width && trimBounds(c);
    if (b) {
      const k = Math.min(100 / (b.w + 12), 64 / (b.h + 12), 0.5), x = t.getContext('2d');
      x.setTransform(k, 0, 0, k, 54 - (b.x + b.w / 2) * k, 36 - (b.y + b.h / 2) * k);
      x.drawImage(c, 0, 0);
    }
    void x0; void y0;
    return t;
  }
  function renderSide() {
    if (!R) return;
    const body = q('.rg-side-body');
    body.textContent = '';
    if (R.step === 1) sideParts(body); else if (R.step === 2) sideFit(body); else sidePose(body);
  }
  /* Tell the Rigger what a layer is: a list of body parts to search (any can have a number: Head 2, Tail 3). */
  function sidePicker(body, part) {
    q('.rg-side-title').textContent = 'What is "' + part.name + '"?';
    const used = new Set(R.parts.filter((p) => p !== part).map((p) => (p.role || '').toLowerCase()));
    const list = h('div', { class: 'rg-picks' });
    const choose = (name) => {
      const before = snapParts();
      let role = name.replace(/ \(.*\)$/, '');
      // a name that is taken gets the next number: Tail, Tail 2, Tail 3...
      if (role && used.has(role.toLowerCase()) && !/\d$/.test(role)) { let n = 2; while (used.has((role + ' ' + n).toLowerCase())) n++; role = role + ' ' + n; }
      part.role = role;
      if (!role) part.attach = '';
      R.picking = null; pushParts(before); R.dirty = true; refresh();
    };
    const fill = (text) => {
      const t = text.trim().toLowerCase(), num = (t.match(/\s(\d+)$/) || [])[1], base = t.replace(/\s*\d+$/, '');
      list.textContent = '';
      for (const [group, names] of Object.entries(Bones.PartNames)) {
        const hits = names.filter((n) => !base || n.toLowerCase().includes(base));
        if (!hits.length) continue;
        list.append(h('div', { class: 'rg-label' }, group));
        const row = h('div', { class: 'rg-pick-row' });
        for (const n of hits) {
          const label = num ? n.replace(/ \(.*\)$/, '') + ' ' + num : n;
          row.append(h('button', { class: 'rg-pick' + (used.has(label.toLowerCase()) ? ' used' : '') + ((part.role || '').toLowerCase() === label.toLowerCase() ? ' on' : ''), onclick: () => choose(label) }, label));
        }
        list.append(row);
      }
      const shown = [...list.querySelectorAll('.rg-pick')].map((b) => b.textContent.toLowerCase());
      if (t && !shown.includes(t)) {
        const custom = text.trim().replace(/^./, (c) => c.toUpperCase());
        list.append(h('div', { class: 'rg-label' }, 'Your own'), h('button', { class: 'rg-pick', onclick: () => choose(custom) }, 'Use "' + custom + '"'));
      }
    };
    const search = h('input', { class: 'rg-search', type: 'search', placeholder: 'Look it up: leg, head 2, tail 3...', 'aria-label': 'Look up a body part', oninput: (e) => fill(e.target.value) });
    body.append(h('div', { class: 'rg-pickhead' }, thumb(part.c), search), list,
      h('div', { class: 'rg-pick-foot' },
        part.role ? btn('Not set', '', () => choose('')) : null,
        btn('Back', '', () => { R.picking = null; renderSide(); })));
    fill('');
    setTimeout(() => search.focus(), 30);
  }
  function sideParts(body) {
    if (R.picking && R.parts.includes(R.picking)) { sidePicker(body, R.picking); return; }
    q('.rg-side-title').textContent = 'Parts';
    body.append(h('p', { class: 'rg-note' }, 'Pick the layers this character is drawn on. Then go to step 2 and add the bones.'));
    const list = h('div', { class: 'rg-list' });
    R.parts.slice().reverse().forEach((part) => {
      const i = R.parts.indexOf(part);
      const mv = (to) => { if (to < 0 || to >= R.parts.length) return; const before = snapParts(); R.parts.splice(i, 1); R.parts.splice(to, 0, part); pushParts(before); R.dirty = true; refresh(); };
      const grip = h('span', { class: 'rg-grip', title: 'Hold and drag to move it up or down' }, icon('grip')), pic = thumb(part.c);
      const rowEl = h('div', { class: 'rg-row on', dataset: { part: part.id } },
        grip, pic,
        h('div', { class: 'rg-nm' }, h('input', { value: part.name, maxlength: 28, spellcheck: 'false', 'aria-label': 'Part name', onchange: (e) => { part.name = e.target.value.trim() || part.name; R.dirty = true; } }),
),
        h('div', { class: 'rg-ud' },
          h('button', { class: 'rg-ib', title: 'Move up (in front)', disabled: i === R.parts.length - 1, onclick: () => mv(i + 1) }, icon('chevron-up')),
          h('button', { class: 'rg-ib', title: 'Move down (behind)', disabled: i === 0, onclick: () => mv(i - 1) }, icon('chevron-down'))),
        h('button', { class: 'rg-ib', title: 'Take this part out', onclick: () => { const before = snapParts(); R.parts.splice(i, 1); pushParts(before); R.dirty = true; refresh(); } }, icon('close')));
      dragRow(grip, rowEl, part); dragRow(pic, rowEl, part);
      list.append(rowEl);
    });
    if (!R.parts.length) list.append(h('p', { class: 'rg-note' }, 'No parts yet. Tap layers below to add them.'));
    const avail = available();
    const more = h('div', { class: 'rg-list' });
    avail.slice().reverse().forEach((l) => {
      const cell = Doc.shownCell(R.frame, l);
      more.append(h('button', { class: 'rg-row add', onclick: () => { addPart(l); refresh(); } }, thumb(cell.canvas), h('div', { class: 'rg-nm' }, h('b', null, l.name), h('small', null, looksLikeBackground(l) ? 'Looks like a background' : 'Tap to add')), icon('plus')));
    });
    body.append(h('div', { class: 'rg-label' }, 'In this character (top is in front)'), list);
    if (avail.length) body.append(h('div', { class: 'rg-label' }, 'Add from your layers'), more);
    body.append(h('div', { class: 'rg-spacer' }), btn('Next: skeleton', 'rg-primary', () => go(2)));
  }
  /* What a part hangs from: worked out (Auto), or another part picked by hand. */
  function attachSelect(part) {
    const others = R.parts.filter((p) => p !== part && p.role && p.visible !== false);
    const sel = h('select', { class: 'rg-attach', 'aria-label': 'What ' + part.name + ' is attached to', onchange: (e) => { const before = snapParts(); part.attach = e.target.value; pushParts(before); R.dirty = true; refresh(); } },
      h('option', { value: '' }, 'Attached to: auto'), ...others.map((p) => h('option', { value: p.src }, 'Attached to: ' + p.role)));
    sel.value = others.some((p) => p.src === part.attach) ? part.attach : '';
    return sel;
  }
  const TOOL_NOTES = {
    move: 'Drag each orange dot onto the joint it names. Drag a bone\'s end dot further out to make it longer. The purple dot is where everything hangs from.',
    add: 'Start on a dot (or anywhere on a bone) and pull out to where the new bone should end. Then pull again from its end dot to add more: tails, ears, hair, capes, tentacles.',
    split: 'Tap a bone to cut it in two, so it can bend in the middle. Split a long tail a few times to make it wavy.',
    delete: 'Tap a bone to delete it, with everything hanging from it. Undo brings it back.',
  };
  function sideFit(body) {
    q('.rg-side-title').textContent = 'Skeleton';
    const tools = h('div', { class: 'rg-seg' });
    for (const [id, label] of [['move', 'Move dots'], ['add', 'Add bone'], ['split', 'Split'], ['delete', 'Delete']])
      tools.append(h('button', { class: R.boneTool === id ? 'on' : '', html: SVG['b' + id] + label, onclick: () => { R.boneTool = id; R.selJoint = null; hoverBone = -1; renderSide(); render(); q('.rg-hint').textContent = HINTS['2' + id]; } }));
    const bones = h('details', { class: 'rg-bones', open: R.bonesOpen, ontoggle: (e) => { R.bonesOpen = e.target.open; } }, h('summary', null, 'Bones (' + T().bones.length + ')'));
    T().bones.forEach((b, i) => {
      const shown = R.parts.filter((q) => q.visible !== false), movers = shown.filter((q) => boundIds(q).includes(b.id)), open = R.boneOpen === b.id;
      bones.append(h('div', { class: 'rg-bone' },
      h('span', { class: 'rg-sw', style: 'background:' + b.color }),
      h('input', { value: b.name, maxlength: 28, spellcheck: 'false', 'aria-label': 'Bone name', onchange: (e) => { Skel.renameBone(R.skel, b.id, e.target.value.trim()); R.dirty = true; renderSide(); render(); } }),
      h('button', { class: 'rg-moves-btn' + (open ? ' on' : '') + (movers.length ? '' : ' none'), title: 'Pick which parts this bone moves',
        onclick: () => { R.boneOpen = open ? null : b.id; renderSide(); } }, movers.length ? movers.map((q) => q.name).join(', ') : 'Moves nothing'),
      i ? h('button', { class: 'rg-ib', title: 'Delete this bone', onclick: () => { const before = Skel.clone(R.skel), n = Skel.deleteBone(R.skel, b.id); skelChanged(before, (n > 1 ? 'Deleted ' + b.name + ' and ' + (n - 1) + ' more hanging from it' : 'Deleted ' + b.name) + ' (Undo brings it back)'); render(); } }, icon('trash')) : h('small', null, 'main')));
      if (open) bones.append(h('div', { class: 'rg-chips' }, h('small', null, 'Moves:'),
        ...shown.map((q) => h('button', { class: 'rg-chip' + (movers.includes(q) ? ' on' : ''), onclick: () => toggleMoves(b, q) }, q.name))));
    });
    body.append(...[
      h('p', { class: 'rg-note' }, 'You add the bones. Pick "Add bone", start on a dot or a bone and pull out. A new bone moves the parts drawn where it lies; pick others in the Bones list.'),
      h('div', { class: 'rg-label' }, 'What dragging does'), tools,
      h('p', { class: 'rg-note' }, TOOL_NOTES[R.boneTool]),
      btn('Start over with one bone', '', () => { const before = Skel.clone(R.skel), binds = R.parts.map((p) => p.bindTo); ensureSkel(true); R.dirty = true; const after = Skel.clone(R.skel), bindsAfter = R.parts.map((p) => p.bindTo), set = (l) => R.parts.forEach((p, i) => { if (i < l.length) p.bindTo = l[i]; }); push({ undo: () => { R.skel = Skel.clone(before); set(binds); }, redo: () => { R.skel = Skel.clone(after); set(bindsAfter); } }); refresh(); toast('Back to one bone. Undo brings your bones back.'); }),
      R.skel.tid === 'person' ? toggle('Move left and right dots together', R.mirror, (v) => { R.mirror = v; }) : null,
      toggle('Show what moves with what (colors)', R.tint, (v) => { R.tint = v; render(); }),
      bones,
      h('div', { class: 'rg-label' }, 'Parts'),
    ].filter(Boolean));
    const list = h('div', { class: 'rg-list' });
    for (const part of R.parts.slice().reverse()) {
      const grip = h('span', { class: 'rg-grip', title: 'Hold and drag to move it up or down' }, icon('grip')), pic = thumb(part.c);
      const rowEl = h('div', { class: 'rg-row', dataset: { part: part.id } }, grip, pic, h('div', { class: 'rg-nm' }, h('b', null, part.name), h('small', null, partInfo(part))));
      dragRow(grip, rowEl, part); dragRow(pic, rowEl, part);
      list.append(rowEl);
    }
    body.append(list);
    const touching = touchingParts();
    if (touching.length) body.append(h('p', { class: 'rg-note rg-tip' }, 'Tip: on "' + touching[0].name + '" an arm or leg touches the body, so it cannot swing away from it cleanly. For the cleanest bends, draw arms and legs on their own layers.'));
    body.append(h('div', { class: 'rg-spacer' }), btn('Next: test it', 'rg-primary', () => go(3)));
  }
  function sidePose(body) {
    q('.rg-side-title').textContent = 'Test it';
    const seg = h('div', { class: 'rg-seg' });
    for (const [id, label] of [['turn', 'Turn'], ['reach', 'Reach'], ['move', 'Move']])
      seg.append(h('button', { class: R.rigTool === id ? 'on' : '', html: SVG[id] + label, onclick: () => { R.rigTool = id; renderSide(); q('.rg-hint').textContent = HINTS['3' + id]; } }));
    const footChains = Object.keys(T().chains).filter((c) => T().chains[c].foot), feet = footChains.length > 0 && footChains.every((c) => R.pins[c]);
    const moves = h('div', { class: 'rg-moves' });
    for (const [id, m] of Object.entries(MOVES)) if (!m.kinds || m.kinds.includes(R.skel.tid)) moves.append(btn(R.playing && R.playing.id === id ? 'Stop' : m.name, R.playing && R.playing.id === id ? 'on' : '', () => playMove(id)));
    body.append(...[seg,
      footChains.length ? toggle('Feet stay on the floor', feet, (v) => {
        stopMove();
        const before = poseState(), Wd = Skel.world(R.skel, R.pose);
        for (const c of footChains) if (v) R.pins[c] = Skel.endOf(R.skel, Wd, c); else delete R.pins[c];
        pushPose(before); render(); if (v) toast('Now drag the purple dot down to crouch');
      }) : null,
      toggle('Show bones', R.showBones, (v) => { R.showBones = v; render(); }),
      toggle('Show what moves with what (colors)', R.tint, (v) => { R.tint = v; render(); if (v && !MeshDraw.ok) toast('Colors need WebGL, which is turned off here'); }),
      h('div', { class: 'rg-slider' },
        h('span', null, 'How joints bend'),
        h('input', { type: 'range', min: 0, max: 1.5, step: 0.05, value: R.soft, oninput: (e) => { R.soft = +e.target.value; R.dirty = true; render(); } }),
        h('div', null, h('span', null, 'Sharp'), h('span', null, 'Soft'))),
      h('div', { class: 'rg-label' }, 'Try a move'), moves,
      btn('Reset pose', '', () => { stopMove(); const before = poseState(); R.pose = Skel.pose(); R.pins = {}; pushPose(before); refresh(); }),
      h('div', { class: 'rg-label' }, 'Parts')].filter(Boolean));
    const list = h('div', { class: 'rg-list' });
    for (const part of R.parts.slice().reverse()) {
      const sel = h('select', { 'aria-label': 'What ' + part.name + ' moves with', onchange: (e) => { part.bindTo = e.target.value; R.dirty = true; refresh(); } },
        h('option', { value: '' }, 'Bends with its bones (auto)'), ...T().bones.map((b) => h('option', { value: b.id }, 'Stuck to: ' + b.name)));
      sel.value = part.bindTo || '';
      list.append(h('div', { class: 'rg-row' }, thumb(part.c), h('div', { class: 'rg-nm' }, h('b', null, part.name),
        R.skel.tid === 'built' ? h('small', null, (part.role || 'Other') + ': ' + partInfo(part)) : R.skel.tid === 'free' ? h('small', null, partInfo(part)) : sel)));
    }
    body.append(list, h('p', { class: 'rg-note' }, 'This is only a test. Press Done, then pose the character on your frames with the Rig tool.'),
      btn('Something bends wrong? Fix the skeleton', '', () => go(2)));
  }

  /* ---------- steps ---------- */
  const HINTS = {
    1: 'Tap layers on the right to add them as parts. Faint drawings are the rest of the frame.',
    '2move': 'Drag the dots onto the joints: shoulders, elbows, wrists, hips, knees, ankles. Drag a small white dot in the middle of a bone to make a new bend there.',
    '2add': 'Add bone: start on a dot or a bone and pull out to where the new bone ends.',
    '2split': 'Split: tap a bone to cut it in two so it bends in the middle.',
    '2delete': 'Delete: tap a bone to remove it (and what hangs from it).',
    '3turn': 'Turn: drag any part and it swings at its joint.',
    '3reach': 'Reach: drag a hand, foot or tail tip and the bones above it bend to follow. Tap an orange dot to pin it.',
    '3move': 'Move: drag anywhere to move the whole character.',
  };
  function go(n) {
    stopMove();
    if (n > 1 && !R.parts.some((p) => p.visible !== false)) { toast('Add at least one part first'); n = 1; }
    if (n > 1) {
      if (ensureSkel(false) && R.step === 1) toast('Here is your first bone. Pick "Add bone" and pull out from its dots to add more.', 4000);
    }
    R.step = n;
    root.querySelectorAll('.rg-step').forEach((b) => b.classList.toggle('on', +b.dataset.step === n));
    q('.rg-hint').textContent = n === 3 ? HINTS['3' + R.rigTool] : n === 2 ? HINTS['2' + R.boneTool] : HINTS[1];
    hoverJoint = null; hoverBone = -1; hoverMid = null; R.selJoint = null;
    renderSide(); render();
  }

  return { open, pick, close, cancel, commit, restore, isOpen: () => !!R, state: () => R, go, setKind, playMove, stopMove, MOVES };
})();
