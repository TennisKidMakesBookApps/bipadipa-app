'use strict';
/* Bones for the Character Rigger (and the prototype page in prototypes/character-maker).
   - Templates: ready-made skeletons (a person for now).
   - Skel: fit a skeleton onto a drawing, work out where every bone is in a pose, turn, reach (2-bone IK), pins.
   - Bind: turn a layer's drawing into bendable pieces (a triangle mesh per piece) and work out which bones
     move each part of it (weights), then bend it for a pose (skinning).
   Classic script (no modules) so it runs from file://. Everything lives inside Bones; only Bones, Skel and Bind
   are global, so names like clamp() never clash with the app's own.
   Layers given to the fitting functions are { canvas, visible, x, y }: x/y is where the canvas sits (0 if full size). */
const Bones = (() => {

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapAngle = (a) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

/* Ready-made skeletons. A skeleton made from one gets its own copy of everything, so bones can be added, split,
   renamed and deleted. core: part of the main body (not an arm, leg, tail, ear...). chains: 3-bone limbs that
   Reach bends with the law of cosines (other bones reach with CCD); foot chains can be pinned to the floor. */
const Templates = {
  person: {
    name: 'Person',
    width: 0.5, // hand to hand, compared to the height
    // x: 0 is the middle, y: 0 is the top of the head and 1 the soles (both measured in heights)
    joints: {
      headTop: [0, 0], neck: [0, 0.2], chest: [0, 0.33], pelvis: [0, 0.5],
      shoulderL: [-0.1, 0.24], elbowL: [-0.16, 0.37], wristL: [-0.2, 0.5], handL: [-0.215, 0.56],
      shoulderR: [0.1, 0.24], elbowR: [0.16, 0.37], wristR: [0.2, 0.5], handR: [0.215, 0.56],
      hipL: [-0.055, 0.55], kneeL: [-0.06, 0.74], ankleL: [-0.065, 0.925], toeL: [-0.125, 0.975],
      hipR: [0.055, 0.55], kneeR: [0.06, 0.74], ankleR: [0.065, 0.925], toeR: [0.125, 0.975],
    },
    names: {
      headTop: 'Top of head', neck: 'Neck', chest: 'Chest', pelvis: 'Hips',
      shoulderL: 'Left shoulder', elbowL: 'Left elbow', wristL: 'Left wrist', handL: 'Left fingertips',
      shoulderR: 'Right shoulder', elbowR: 'Right elbow', wristR: 'Right wrist', handR: 'Right fingertips',
      hipL: 'Left hip', kneeL: 'Left knee', ankleL: 'Left ankle', toeL: 'Left toes',
      hipR: 'Right hip', kneeR: 'Right knee', ankleR: 'Right ankle', toeR: 'Right toes',
    },
    // parents come before their children
    bones: [
      { id: 'hips', name: 'Hips', from: 'pelvis', to: 'crotch', parent: null, core: true },
      { id: 'spine', name: 'Belly', from: 'pelvis', to: 'chest', parent: 'hips', core: true },
      { id: 'chest', name: 'Chest', from: 'chest', to: 'neck', parent: 'spine', core: true },
      { id: 'head', name: 'Head', from: 'neck', to: 'headTop', parent: 'chest', core: true },
      { id: 'upperArmL', name: 'Left upper arm', from: 'shoulderL', to: 'elbowL', parent: 'chest' },
      { id: 'forearmL', name: 'Left forearm', from: 'elbowL', to: 'wristL', parent: 'upperArmL' },
      { id: 'handL', name: 'Left hand', from: 'wristL', to: 'handL', parent: 'forearmL' },
      { id: 'upperArmR', name: 'Right upper arm', from: 'shoulderR', to: 'elbowR', parent: 'chest' },
      { id: 'forearmR', name: 'Right forearm', from: 'elbowR', to: 'wristR', parent: 'upperArmR' },
      { id: 'handR', name: 'Right hand', from: 'wristR', to: 'handR', parent: 'forearmR' },
      { id: 'thighL', name: 'Left thigh', from: 'hipL', to: 'kneeL', parent: 'hips' },
      { id: 'shinL', name: 'Left shin', from: 'kneeL', to: 'ankleL', parent: 'thighL' },
      { id: 'footL', name: 'Left foot', from: 'ankleL', to: 'toeL', parent: 'shinL' },
      { id: 'thighR', name: 'Right thigh', from: 'hipR', to: 'kneeR', parent: 'hips' },
      { id: 'shinR', name: 'Right shin', from: 'kneeR', to: 'ankleR', parent: 'thighR' },
      { id: 'footR', name: 'Right foot', from: 'ankleR', to: 'toeR', parent: 'shinR' },
    ],
    derived: { crotch: ['hipL', 'hipR'] }, // halfway between these joints, while they exist
    chains: {
      armL: { bones: ['upperArmL', 'forearmL', 'handL'], name: 'Left hand' }, armR: { bones: ['upperArmR', 'forearmR', 'handR'], name: 'Right hand' },
      legL: { bones: ['thighL', 'shinL', 'footL'], name: 'Left foot', foot: true }, legR: { bones: ['thighR', 'shinR', 'footR'], name: 'Right foot', foot: true },
    },
    root: 'pelvis',
  },
  // side view, facing right
  quad: {
    name: 'Four legs',
    width: 1.45,
    joints: {
      pelvis: [-0.33, 0.36], tailBase: [-0.48, 0.32], tailMid: [-0.6, 0.2], tailTip: [-0.66, 0.04], chest: [0.24, 0.36], neck: [0.38, 0.16], nose: [0.66, 0.2],
      shoulderN: [0.2, 0.46], elbowN: [0.16, 0.67], wristN: [0.2, 0.88], toeFN: [0.29, 0.97],
      shoulderF: [0.3, 0.46], elbowF: [0.26, 0.67], wristF: [0.3, 0.88], toeFF: [0.39, 0.97],
      hipN: [-0.34, 0.46], kneeN: [-0.23, 0.65], hockN: [-0.33, 0.86], toeBN: [-0.24, 0.97],
      hipF: [-0.25, 0.46], kneeF: [-0.14, 0.65], hockF: [-0.24, 0.86], toeBF: [-0.15, 0.97],
    },
    names: {
      pelvis: 'Hips', tailBase: 'Start of tail', tailMid: 'Middle of tail', tailTip: 'Tip of tail', chest: 'Chest', neck: 'Back of head', nose: 'Nose',
      shoulderN: 'Near front shoulder', elbowN: 'Near front elbow', wristN: 'Near front wrist', toeFN: 'Near front toes',
      shoulderF: 'Far front shoulder', elbowF: 'Far front elbow', wristF: 'Far front wrist', toeFF: 'Far front toes',
      hipN: 'Near back hip', kneeN: 'Near back knee', hockN: 'Near back heel', toeBN: 'Near back toes',
      hipF: 'Far back hip', kneeF: 'Far back knee', hockF: 'Far back heel', toeBF: 'Far back toes',
    },
    bones: [
      { id: 'hips', name: 'Hips', from: 'pelvis', to: 'tailBase', parent: null, core: true },
      { id: 'spine', name: 'Back', from: 'pelvis', to: 'chest', parent: 'hips', core: true },
      { id: 'neck', name: 'Neck', from: 'chest', to: 'neck', parent: 'spine', core: true },
      { id: 'head', name: 'Head', from: 'neck', to: 'nose', parent: 'neck', core: true },
      { id: 'tail1', name: 'Tail', from: 'tailBase', to: 'tailMid', parent: 'hips' },
      { id: 'tail2', name: 'Tail tip', from: 'tailMid', to: 'tailTip', parent: 'tail1' },
      { id: 'legFN', name: 'Near front leg', from: 'shoulderN', to: 'elbowN', parent: 'spine' },
      { id: 'shinFN', name: 'Near front shin', from: 'elbowN', to: 'wristN', parent: 'legFN' },
      { id: 'pawFN', name: 'Near front paw', from: 'wristN', to: 'toeFN', parent: 'shinFN' },
      { id: 'legFF', name: 'Far front leg', from: 'shoulderF', to: 'elbowF', parent: 'spine' },
      { id: 'shinFF', name: 'Far front shin', from: 'elbowF', to: 'wristF', parent: 'legFF' },
      { id: 'pawFF', name: 'Far front paw', from: 'wristF', to: 'toeFF', parent: 'shinFF' },
      { id: 'legBN', name: 'Near back thigh', from: 'hipN', to: 'kneeN', parent: 'hips' },
      { id: 'shinBN', name: 'Near back shin', from: 'kneeN', to: 'hockN', parent: 'legBN' },
      { id: 'pawBN', name: 'Near back paw', from: 'hockN', to: 'toeBN', parent: 'shinBN' },
      { id: 'legBF', name: 'Far back thigh', from: 'hipF', to: 'kneeF', parent: 'hips' },
      { id: 'shinBF', name: 'Far back shin', from: 'kneeF', to: 'hockF', parent: 'legBF' },
      { id: 'pawBF', name: 'Far back paw', from: 'hockF', to: 'toeBF', parent: 'shinBF' },
    ],
    chains: {
      legFN: { bones: ['legFN', 'shinFN', 'pawFN'], name: 'Near front paw', foot: true }, legFF: { bones: ['legFF', 'shinFF', 'pawFF'], name: 'Far front paw', foot: true },
      legBN: { bones: ['legBN', 'shinBN', 'pawBN'], name: 'Near back paw', foot: true }, legBF: { bones: ['legBF', 'shinBF', 'pawBF'], name: 'Far back paw', foot: true },
    },
    root: 'pelvis',
  },
  // one bone up the middle; add your own from there (blobs, snakes, monsters, liquid, objects)
  free: {
    name: 'Build your own',
    width: 0.4,
    joints: { base: [0, 0.75], top: [0, 0.25] },
    names: { base: 'Bottom of the body bone', top: 'Top of the body bone' },
    bones: [{ id: 'body', name: 'Body', from: 'base', to: 'top', parent: null, core: true }],
    chains: {},
    root: 'base',
  },
};
const BONE_COLORS = ['#8e6cdf', '#4f86e8', '#2fb3c6', '#f0b000', '#ee5d5d', '#f5913e', '#e9c53c', '#3fb47b', '#86c548', '#b9d23c', '#b45fd6', '#e36fb8', '#f29ac4', '#4a9fe0', '#4fcbd6', '#90b8f0'];
const hexRgb = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16) / 255);
const twinOf = (name) => (/L$/.test(name) ? name.slice(0, -1) + 'R' : /R$/.test(name) ? name.slice(0, -1) + 'L' : null);

const Skel = {
  /** Lookups for a skeleton: its bones, index by id, which chain each bone is in, names, root joint. */
  T(s) {
    if (s._info && s._infoVer === s.ver) return s._info;
    const index = {}, chainOf = {};
    s.bones.forEach((b, i) => (index[b.id] = i));
    for (const [c, ch] of Object.entries(s.chains)) for (const id of ch.bones) chainOf[id] = c;
    s._info = { kind: s.tid, bones: s.bones, index, chainOf, chains: s.chains, names: s.names, root: s.root };
    s._infoVer = s.ver;
    return s._info;
  },
  pose: () => ({ rot: {}, scl: {}, tx: 0, ty: 0 }),
  /** A short text that changes whenever the skeleton's bones or dots change (for caching weights). */
  sig(s) {
    if (s._sig && s._sigVer === s.ver) return s._sig;
    Object.defineProperty(s, '_sig', { value: JSON.stringify([s.joints, s.bones.map((b) => [b.id, b.from, b.to, b.parent, b.core])]), writable: true, configurable: true });
    Object.defineProperty(s, '_sigVer', { value: s.ver, writable: true, configurable: true });
    return s._sig;
  },
  copyPose: (p) => ({ rot: { ...p.rot }, scl: { ...(p.scl || {}) }, tx: p.tx, ty: p.ty }),
  /** A plain copy (for undo), without the caches. */
  clone: (s) => ({ ...JSON.parse(JSON.stringify({ tid: s.tid, joints: s.joints, bones: s.bones, names: s.names, chains: s.chains, derived: s.derived, root: s.root, next: s.next })), ver: s.ver + 1 }),

  create(tid, box) {
    const T = Templates[tid];
    const s = {
      tid, joints: {}, ver: 1, next: 1, root: T.root, derived: JSON.parse(JSON.stringify(T.derived || {})),
      bones: T.bones.map((b, i) => ({ ...b, color: BONE_COLORS[i % BONE_COLORS.length] })),
      names: { ...T.names }, chains: JSON.parse(JSON.stringify(T.chains)),
    };
    this.fitBox(s, box);
    return s;
  },

  /** Put the template over a box (the drawing's outline): head at the top, feet at the bottom. */
  fitBox(s, box) {
    const T = Templates[s.tid], h = Math.max(40, box.y1 - box.y0), w = box.x1 - box.x0;
    const kx = clamp(w / T.width, 0.6 * h, 1.6 * h), cx = (box.x0 + box.x1) / 2, used = new Set(s.bones.flatMap((b) => [b.from, b.to]));
    for (const [k, [x, y]] of Object.entries(T.joints)) if (used.has(k)) s.joints[k] = { x: cx + x * kx, y: box.y0 + y * h };
    for (const [k, src] of Object.entries(s.derived)) if (src.every((j) => s.joints[j])) s.joints[k] = mid(s.joints, src);
    s.ver++;
  },

  allJoints(s) {
    const J = { ...s.joints };
    for (const [k, src] of Object.entries(s.derived)) if (src.every((j) => J[j])) J[k] = mid(J, src);
    return J;
  },

  height(s) { let a = Infinity, b = -Infinity; for (const j of Object.values(s.joints)) { a = Math.min(a, j.y); b = Math.max(b, j.y); } return Math.max(40, b - a); },

  /** Rest pose of every bone: head h, tail t, unit direction, length, angle, parent, and how its ends blend. */
  rest(s) {
    if (s._rest && s._restVer === s.ver) return s._rest;
    const T = this.T(s), J = this.allJoints(s);
    const out = T.bones.map((b, i) => {
      const h = J[b.from], t = J[b.to], dx = t.x - h.x, dy = t.y - h.y, L = Math.hypot(dx, dy) || 1;
      return {
        i, id: b.id, name: b.name, color: b.color, rgb: hexRgb(b.color), core: !!b.core, h: { ...h }, t: { ...t }, dx: dx / L, dy: dy / L, L, a0: Math.atan2(dy, dx),
        parent: b.parent == null ? -1 : T.index[b.parent],
        // a point past this end belongs to the next bone, unless nothing continues there
        penHead: b.parent != null || T.bones.some((o) => o !== b && o.from === b.from),
        penTail: T.bones.some((o) => o.from === b.to),
      };
    });
    s._rest = out; s._restVer = s.ver;
    return out;
  },

  /** Where each bone is in a pose: turned by th from rest, its head now at (Hx, Hy), and stretched along itself by
      pose.scl[id] (squash and stretch: it gets thinner as it gets longer, 1/sqrt, so it keeps its weight). A stretched
      bone carries the bones hanging from it along, without stretching them. */
  world(s, pose) {
    const R = this.rest(s), out = new Array(R.length), scl = pose.scl || {};
    for (const b of R) {
      const r = pose.rot[b.id] || 0, st = scl[b.id] || 1;
      if (b.parent < 0) out[b.i] = mkXf(r, b.h.x + (pose.tx || 0), b.h.y + (pose.ty || 0), b.h, b, st);
      else { const p = out[b.parent], H = xf(p, b.h.x, b.h.y); out[b.i] = mkXf(p.th + r, H.x, H.y, b.h, b, st); }
    }
    return out;
  },

  /** World head and tail of every bone. */
  segments(s, Wd) { return this.rest(s).map((b) => ({ b, h: { x: Wd[b.i].Hx, y: Wd[b.i].Hy }, t: xf(Wd[b.i], b.t.x, b.t.y) })); },

  /** The wrist or ankle of a chain, and the hand or foot's turn. */
  endOf(s, Wd, chain) {
    const T = this.T(s), R = this.rest(s), [, lo, en] = T.chains[chain].bones.map((id) => T.index[id]);
    const p = xf(Wd[lo], R[lo].t.x, R[lo].t.y);
    return { x: p.x, y: p.y, th: Wd[en].th };
  },

  /** Reach: bend a 2-bone limb so its wrist or ankle lands on target (law of cosines). The elbow or knee keeps
      bending the way it bends now; the hand or foot keeps its angle (endTh) unless told otherwise. */
  reach(s, pose, chain, target, endTh) {
    const T = this.T(s), R = this.rest(s), [iu, il, ie] = T.chains[chain].bones.map((id) => T.index[id]);
    const Wd = this.world(s, pose), u = R[iu], l = R[il];
    const S = { x: Wd[iu].Hx, y: Wd[iu].Hy }, E = { x: Wd[il].Hx, y: Wd[il].Hy }, Wr = xf(Wd[il], l.t.x, l.t.y);
    const keep = endTh != null ? endTh : Wd[ie].th;
    const L1 = u.L, L2 = l.L, dx = target.x - S.x, dy = target.y - S.y;
    const d = clamp(Math.hypot(dx, dy), Math.abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
    const A = Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1)), a = Math.atan2(dy, dx);
    // bend the way it is bent now; a (nearly) straight limb bends outward, away from the middle of the body
    const cross = (Wr.x - S.x) * (E.y - S.y) - (Wr.y - S.y) * (E.x - S.x);
    let side = Math.sign(cross);
    if (Math.abs(cross) < 0.17 * u.L * l.L) {
      const mid = Wd[u.parent >= 0 ? u.parent : 0].Hx, out = (sd) => Math.abs(S.x + L1 * Math.cos(a + sd * A) - mid);
      side = out(1) >= out(-1) ? 1 : -1;
    }
    const phi1 = a + side * A;
    const E2 = { x: S.x + L1 * Math.cos(phi1), y: S.y + L1 * Math.sin(phi1) };
    const phi2 = Math.atan2(target.y - E2.y, target.x - E2.x);
    const thP = u.parent >= 0 ? Wd[u.parent].th : 0, thU = phi1 - u.a0, thL = phi2 - l.a0;
    pose.rot[u.id] = wrapAngle(thU - thP);
    pose.rot[l.id] = wrapAngle(thL - thU);
    pose.rot[R[ie].id] = wrapAngle(keep - thL);
  },

  /** Pinned hands and feet stay where they were pinned while the rest of the body moves. */
  applyPins(s, pose, pins, skip) {
    for (const [c, p] of Object.entries(pins)) if (p && c !== skip && s.chains[c]) this.reach(s, pose, c, p, p.th);
  },

  /** Reach for any bone (tails, tentacles, bones you added): turn it and up to 3 bones above it, a little at a
      time, until the grabbed point (local: where it was grabbed, in rest position) gets to target (CCD). */
  ccd(s, pose, bi, local, target, depth = 4) {
    const R = this.rest(s), chain = [];
    for (let j = bi; j >= 0 && chain.length < depth && R[j].parent >= 0; j = R[j].parent) chain.push(j);
    for (let it = 0; it < 10; it++) for (const k of chain) {
      const Wd = this.world(s, pose), end = xf(Wd[bi], local.x, local.y), pv = { x: Wd[k].Hx, y: Wd[k].Hy };
      if (Math.hypot(end.x - pv.x, end.y - pv.y) < 1) continue;
      const turn = wrapAngle(Math.atan2(target.y - pv.y, target.x - pv.x) - Math.atan2(end.y - pv.y, end.x - pv.x));
      pose.rot[R[k].id] = (pose.rot[R[k].id] || 0) + turn * 0.5;
    }
  },
  /** Where a point in the drawing (world, in pose Wd) sits on bone bi in its rest position. */
  toRest(Wd, bi, p) {
    const m = Wd[bi], dx = p.x - m.Hx, dy = p.y - m.Hy, det = m.a * m.d - m.b * m.e || 1;
    return { x: (m.d * dx - m.b * dy) / det + m.hx, y: (-m.e * dx + m.a * dy) / det + m.hy };
  },

  /* ----- editing the skeleton ----- */
  newId(s, p) { let id; do id = p + s.next++; while (s.joints[id] || s.bones.some((b) => b.id === id)); return id; },

  /** Add a bone. start: { joint } grows it from a dot; { x, y, parent } starts it on a bone (the parent). */
  addBone(s, start, end) {
    let from, parent;
    if (start.joint) {
      from = start.joint;
      const ends = s.bones.find((b) => b.to === from), starts = s.bones.find((b) => b.from === from);
      parent = ends ? ends.id : starts ? starts.parent || starts.id : s.bones[0].id;
    } else {
      from = this.newId(s, 'j'); s.joints[from] = { x: start.x, y: start.y };
      parent = start.parent || s.bones[0].id;
    }
    const n = s.bones.filter((b) => b.custom).length + 1, to = this.newId(s, 'j');
    const bone = { id: this.newId(s, 'b'), name: 'Bone ' + n, from, to, parent, custom: true, color: BONE_COLORS[s.bones.length % BONE_COLORS.length] };
    s.joints[to] = { x: end.x, y: end.y };
    if (!start.joint) s.names[from] = 'Start of ' + bone.name;
    s.names[to] = 'End of ' + bone.name;
    s.bones.push(bone);
    s.ver++;
    return bone;
  },

  /** Cut a bone in two at the point nearest p (for bendier bodies, tails, tentacles). */
  splitBone(s, id, p) {
    const b = s.bones.find((o) => o.id === id), J = this.allJoints(s), h = J[b.from], t = J[b.to];
    const dx = t.x - h.x, dy = t.y - h.y, L2 = dx * dx + dy * dy || 1, u = clamp(((p.x - h.x) * dx + (p.y - h.y) * dy) / L2, 0.15, 0.85);
    const m = this.newId(s, 'j'), oldTo = b.to, base = b.name.replace(/ \d+$/, '');
    const count = s.bones.filter((o) => o.name.replace(/ \d+$/, '') === base).length;
    if (count === 1) b.name = base + ' 1';
    const c = { id: this.newId(s, 'b'), name: base + ' ' + (count + 1), from: m, to: oldTo, parent: b.id, custom: true, core: b.core, color: BONE_COLORS[s.bones.length % BONE_COLORS.length] };
    s.joints[m] = { x: h.x + dx * u, y: h.y + dy * u };
    s.names[m] = 'Bend in ' + base;
    b.to = m;
    for (const o of s.bones) if (o.parent === b.id) {
      if (o.from === oldTo) o.parent = c.id;
      else { const q = J[o.from]; if (q && ((q.x - h.x) * dx + (q.y - h.y) * dy) / L2 > u) o.parent = c.id; }
    }
    s.bones.splice(s.bones.indexOf(b) + 1, 0, c);
    // a cut arm or leg is not a simple 3-bone limb any more: Reach uses the general way for it
    for (const [k, ch] of Object.entries(s.chains)) if (ch.bones.includes(b.id)) delete s.chains[k];
    s.ver++;
    return c;
  },

  /** Delete a bone and everything hanging from it. The first (main) bone stays. Returns how many went. */
  deleteBone(s, id) {
    if (s.bones[0].id === id) return 0;
    const kill = new Set([id]);
    for (let grew = true; grew;) { grew = false; for (const o of s.bones) if (o.parent && kill.has(o.parent) && !kill.has(o.id)) { kill.add(o.id); grew = true; } }
    s.bones = s.bones.filter((o) => !kill.has(o.id));
    const used = new Set();
    for (const o of s.bones) { used.add(o.from); used.add(o.to); }
    for (const k of Object.keys(s.joints)) if (!used.has(k) && !s.derived[k] && !Object.values(s.derived).some((src) => src.includes(k) && used.has(k))) delete s.joints[k];
    for (const [k, ch] of Object.entries(s.chains)) if (ch.bones.some((b) => kill.has(b))) delete s.chains[k];
    s.ver++;
    return kill.size;
  },

  renameBone(s, id, name) {
    const b = s.bones.find((o) => o.id === id);
    if (!b || !name) return;
    b.name = name;
    if (b.custom) s.names[b.to] = 'End of ' + name;
    s.ver++;
  },

  /** Fit the skeleton onto the drawing. Bones added by hand move along with the dot they hang from. */
  autoFit(s, layers) {
    const before = JSON.parse(JSON.stringify(s.joints));
    const ok = s.tid === 'person' ? this.fitPerson(s, layers) : this.fitPlain(s, layers);
    if (!ok) return false;
    const T = Templates[s.tid], done = new Set(Object.keys(T.joints).concat(Object.keys(s.derived)));
    const delta = (j) => (before[j] && s.joints[j] ? { x: s.joints[j].x - before[j].x, y: s.joints[j].y - before[j].y } : { x: 0, y: 0 });
    const shift = (j, d) => { if (s.joints[j]) s.joints[j] = { x: s.joints[j].x + d.x, y: s.joints[j].y + d.y }; done.add(j); };
    for (const b of s.bones) {
      if (!done.has(b.from)) { const p = s.bones.find((o) => o.id === b.parent); shift(b.from, p ? delta(p.from) : delta(s.root)); }
      if (!done.has(b.to)) shift(b.to, delta(b.from));
    }
    s.ver++;
    return true;
  },
  /** Any skeleton: stretch it over the box around everything drawn. */
  fitPlain(s, layers) {
    const box = inkBox(layers);
    if (!box) return false;
    this.fitBox(s, box);
    snapToInk(s, layers, 0.12 * (box.y1 - box.y0));
    return true;
  },

  /** Person: find the drawing on the layers and fit onto it. Long thin layers are taken as arms and legs
      (the end nearest a shoulder or hip is where they join); the biggest other layer gives head, neck and hips. */
  fitPerson(s, layers) {
    const infos = [];
    let X0 = Infinity, Y0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
    for (const L of layers) {
      if (!L.visible) continue;
      const { W, H, d, ox, oy } = pixelsOf(L);
      const xs = [], ys = [];
      for (let y = 1; y < H; y += 3) for (let x = 1; x < W; x += 3) if (d[(y * W + x) * 4 + 3] > 40) { xs.push(x + ox); ys.push(y + oy); }
      const n = xs.length;
      if (n < 25) continue;
      let mx = 0, my = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let k = 0; k < n; k++) { mx += xs[k]; my += ys[k]; x0 = Math.min(x0, xs[k]); x1 = Math.max(x1, xs[k]); y0 = Math.min(y0, ys[k]); y1 = Math.max(y1, ys[k]); }
      mx /= n; my /= n;
      let cxx = 0, cyy = 0, cxy = 0;
      for (let k = 0; k < n; k++) { const a = xs[k] - mx, b = ys[k] - my; cxx += a * a; cyy += b * b; cxy += a * b; }
      infos.push({ L, xs, ys, n, mx, my, cxx: cxx / n, cyy: cyy / n, cxy: cxy / n, x0, y0, x1: x1 + 2, y1: y1 + 2 });
      X0 = Math.min(X0, x0); Y0 = Math.min(Y0, y0); X1 = Math.max(X1, x1 + 2); Y1 = Math.max(Y1, y1 + 2);
    }
    if (!infos.length) return false;
    this.fitBox(s, { x0: X0, y0: Y0, x1: X1, y1: Y1 });
    const J = s.joints, hgt = Y1 - Y0;

    // arms and legs
    const cands = [];
    for (const f of infos) {
      if (f.y1 - f.y0 > 0.8 * hgt) continue;
      const tr = f.cxx + f.cyy, det = f.cxx * f.cyy - f.cxy * f.cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
      if (Math.sqrt(l1 / l2) < 1.9) continue;
      let ex = f.cxy, ey = l1 - f.cxx;
      if (Math.hypot(ex, ey) < 1e-9) { ex = f.cxx >= f.cyy ? 1 : 0; ey = 1 - ex; }
      const el = Math.hypot(ex, ey); ex /= el; ey /= el;
      let tmin = Infinity, tmax = -Infinity;
      for (let k = 0; k < f.n; k++) { const t = (f.xs[k] - f.mx) * ex + (f.ys[k] - f.my) * ey; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
      f.axis = { ex, ey, tmin, tmax };
      const ends = [{ x: f.mx + ex * tmin, y: f.my + ey * tmin, fromMin: true }, { x: f.mx + ex * tmax, y: f.my + ey * tmax, fromMin: false }];
      for (const [limb, root] of [['armL', 'shoulderL'], ['armR', 'shoulderR'], ['legL', 'hipL'], ['legR', 'hipR']].filter(([l]) => s.chains[l]))
        for (const e of ends) cands.push({ f, limb, fromMin: e.fromMin, d: Math.hypot(e.x - J[root].x, e.y - J[root].y) });
    }
    cands.sort((a, b) => a.d - b.d);
    const usedF = new Set(), got = {};
    for (const c of cands) {
      if (usedF.has(c.f) || got[c.limb] || c.d > 0.35 * hgt) continue;
      usedF.add(c.f); got[c.limb] = c;
    }
    const before = { neck: { ...J.neck }, pelvis: { ...J.pelvis } };
    for (const [limb, c] of Object.entries(got)) {
      const at = centerline(c.f, c.fromMin), sd = limb.slice(-1);
      if (limb.startsWith('arm')) {
        J['shoulder' + sd] = at(0.1); J['elbow' + sd] = at(0.47); J['wrist' + sd] = at(0.82); J['hand' + sd] = at(0.96);
      } else {
        J['hip' + sd] = at(0.1); J['knee' + sd] = at(0.48);
        const ank = (J['ankle' + sd] = at(0.85));
        // toes: the far end of the foot, measured from the ankle, in the last part of the leg
        const { ex, ey, tmin, tmax } = c.f.axis, span = tmax - tmin;
        let far = null, fd = 0;
        for (let k = 0; k < c.f.n; k++) {
          const t = (c.f.xs[k] - c.f.mx) * ex + (c.f.ys[k] - c.f.my) * ey, fr = c.fromMin ? (t - tmin) / span : (tmax - t) / span;
          if (fr < 0.8) continue;
          const d = Math.hypot(c.f.xs[k] - ank.x, c.f.ys[k] - ank.y);
          if (d > fd) { fd = d; far = { x: c.f.xs[k], y: c.f.ys[k] }; }
        }
        J['toe' + sd] = far && fd > 0.05 * span ? { x: ank.x + 0.78 * (far.x - ank.x), y: ank.y + 0.78 * (far.y - ank.y) } : { x: ank.x + (sd === 'L' ? -1 : 1) * 0.1 * span, y: ank.y + 0.08 * span };
      }
    }
    // head, neck and hips from the biggest layer that is not an arm or leg
    const body = infos.filter((f) => !usedF.has(f)).sort((a, b) => b.n - a.n)[0];
    if (Object.keys(got).length && body && body.y1 - body.y0 > 0.3 * hgt && J.neck && J.headTop && J.chest) {
      const rows = new Map();
      for (let k = 0; k < body.n; k++) { const y = body.ys[k], r = rows.get(y); if (r) { r[0] = Math.min(r[0], body.xs[k]); r[1] = Math.max(r[1], body.xs[k]); } else rows.set(y, [body.xs[k], body.xs[k]]); }
      const top = body.y0, bottom = body.y1, hb = bottom - top, ys = [...rows.keys()].sort((a, b) => a - b);
      const mid = (y) => { let best = null, bd = Infinity; for (const yy of ys) { const d = Math.abs(yy - y); if (d < bd) { bd = d; best = rows.get(yy); } } return best ? (best[0] + best[1]) / 2 : J.neck.x; };
      let minW = Infinity;
      for (const y of ys) if (y >= top + 0.15 * hb && y <= top + 0.55 * hb) minW = Math.min(minW, rows.get(y)[1] - rows.get(y)[0]);
      const narrow = ys.filter((y) => y >= top + 0.15 * hb && y <= top + 0.55 * hb && rows.get(y)[1] - rows.get(y)[0] <= minW + 2);
      if (narrow.length) {
        const neckY = narrow[Math.floor(narrow.length / 2)], pelvisY = neckY + 0.76 * (bottom - neckY);
        J.headTop = { x: mid(top + 3), y: top };
        J.neck = { x: mid(neckY), y: neckY };
        J.pelvis = { x: mid(pelvisY), y: pelvisY };
        J.chest = { x: (J.neck.x + J.pelvis.x) / 2, y: J.neck.y + 0.433 * (pelvisY - neckY) };
      }
    }
    // nothing to go on but one drawing (a stick figure, say): put every dot that is off the drawing onto the
    // nearest line, so the bones lie along what was drawn
    if (!Object.keys(got).length) snapToInk(s, layers, 0.12 * hgt);
    // arms or legs that were not found move along with the neck or hips
    const dn = J.neck ? { x: J.neck.x - before.neck.x, y: J.neck.y - before.neck.y } : { x: 0, y: 0 }, dp = { x: J.pelvis.x - before.pelvis.x, y: J.pelvis.y - before.pelvis.y };
    for (const sd of ['L', 'R']) {
      if (!got['arm' + sd]) for (const k of ['shoulder', 'elbow', 'wrist', 'hand']) if (J[k + sd]) { J[k + sd].x += dn.x; J[k + sd].y += dn.y; }
      if (!got['leg' + sd]) for (const k of ['hip', 'knee', 'ankle', 'toe']) if (J[k + sd]) { J[k + sd].x += dp.x; J[k + sd].y += dp.y; }
    }
    s.ver++;
    return true;
  },
};

/* A bone's place: turned th, head at (Hx, Hy), and stretched st along its rest direction (bone b: dx, dy) and
   1/sqrt(st) across it. The 2x2 matrix [a b; e d] takes a rest point (minus the rest head hx, hy) to the drawing. */
function mkXf(th, Hx, Hy, h, bone, st = 1) {
  const c = Math.cos(th), s = Math.sin(th);
  let l00 = 1, l01 = 0, l11 = 1;
  if (st !== 1 && bone) { const w = 1 / Math.sqrt(st), ux = bone.dx, uy = bone.dy; l00 = st * ux * ux + w * uy * uy; l01 = (st - w) * ux * uy; l11 = st * uy * uy + w * ux * ux; }
  return { th, c, s, Hx, Hy, hx: h.x, hy: h.y, a: c * l00 - s * l01, b: c * l01 - s * l11, e: s * l00 + c * l01, d: s * l01 + c * l11 };
}
function xf(m, x, y) { const dx = x - m.hx, dy = y - m.hy; return { x: m.a * dx + m.b * dy + m.Hx, y: m.e * dx + m.d * dy + m.Hy }; }

/* The middle line of a long shape, as a function from 0 (the joined end) to 1 (the free end). */
function centerline(f, fromMin) {
  const K = 24, { ex, ey, tmin, tmax } = f.axis, span = tmax - tmin || 1;
  const sx = new Float64Array(K), sy = new Float64Array(K), sn = new Uint32Array(K);
  for (let k = 0; k < f.n; k++) {
    const t = (f.xs[k] - f.mx) * ex + (f.ys[k] - f.my) * ey, b = Math.min(K - 1, Math.floor((t - tmin) / span * K));
    sx[b] += f.xs[k]; sy[b] += f.ys[k]; sn[b]++;
  }
  const pts = [];
  for (let b = 0; b < K; b++) if (sn[b]) pts.push({ x: sx[b] / sn[b], y: sy[b] / sn[b], t: tmin + (b + 0.5) / K * span });
  const a = pts[0], z = pts[pts.length - 1];
  a.x += ex * (tmin - a.t); a.y += ey * (tmin - a.t); z.x += ex * (tmax - z.t); z.y += ey * (tmax - z.t);
  if (!fromMin) pts.reverse();
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y));
  const total = cum[cum.length - 1] || 1;
  return (fr) => {
    const want = fr * total;
    let k = 1; while (k < pts.length - 1 && cum[k] < want) k++;
    const p = pts[k - 1], q = pts[k] || p, seg = cum[k] - cum[k - 1] || 1, u = clamp((want - cum[k - 1]) / seg, 0, 1);
    return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u };
  };
}


/* ---------- skeletons built from what each layer is ----------
   Luke assigns every layer a body part ("Left leg", "Head 2", "Tail 3"...). Each part gets its own bones, fitted to
   its drawing, attached where it meets the part it hangs from; each layer then moves only with its own bones.
   Kinds: how many bones a part gets and what it hangs from by default. */
const PartKinds = [
  // [kind, words that mean it, bones, hangs from (kinds, first found wins), chain]
  ['upperArm', /upper ?arm/, 1, ['body']],
  ['forearm', /fore ?arm|lower ?arm/, 1, ['upperArm', 'arm', 'body']],
  ['thigh', /thigh|upper ?leg/, 1, ['body']],
  ['shin', /shin|lower ?leg|calf/, 1, ['thigh', 'leg', 'body']],
  ['hand', /hand|paw|claw|fist/, 1, ['forearm', 'arm', 'body']],
  ['foot', /foot|feet|hoof/, 1, ['shin', 'leg', 'body']],
  ['arm', /arm/, 3, ['body'], 'arm'],
  ['leg', /leg/, 3, ['body'], 'leg'],
  ['neck', /neck/, 2, ['body']],
  ['jaw', /jaw/, 1, ['head', 'body']],
  ['stuck', /eye|mouth|nose|brow|hat|cheek|face|mask|glasses|teeth|tongue|beak|whisker/, 0, ['head', 'body']],
  ['headBit', /ear|hair|horn|antenna|crest|mane/, 1, ['head', 'body']],
  ['head', /head|skull/, 1, ['neck', 'body']],
  ['tail', /tail/, 4, ['body']],
  ['tentacle', /tentacle|snake|vine|rope|whip|trunk/, 5, ['body']],
  ['wing', /wing/, 2, ['body']],
  ['body', /body|torso|chest|belly|hips|pelvis|back|spine/, 2, ['body']],
  ['other', /./, 1, ['body']],
];
/* The list Luke looks parts up in (typing finds them; any of them can have a number: "Head 3"). */
const PartNames = {
  Body: ['Body', 'Chest', 'Belly', 'Hips'],
  Head: ['Head', 'Neck', 'Jaw', 'Eye', 'Left eye', 'Right eye', 'Eyebrow', 'Mouth', 'Nose', 'Ear', 'Left ear', 'Right ear', 'Hair', 'Horn', 'Antenna', 'Hat'],
  Arms: ['Left arm', 'Right arm', 'Arm', 'Left upper arm', 'Left forearm', 'Left hand', 'Right upper arm', 'Right forearm', 'Right hand', 'Hand', 'Claw'],
  Legs: ['Left leg', 'Right leg', 'Leg', 'Front left leg', 'Front right leg', 'Back left leg', 'Back right leg', 'Left thigh', 'Left shin', 'Left foot', 'Right thigh', 'Right shin', 'Right foot', 'Foot', 'Paw'],
  More: ['Tail', 'Tentacle', 'Wing', 'Left wing', 'Right wing', 'Fin', 'Cape', 'Other (one stiff piece)'],
};
function partInfoOf(role) {
  const r = String(role || '').toLowerCase().trim(), num = +(r.match(/(\d+)\s*$/) || [0, 1])[1];
  const base = r.replace(/\s*\d+\s*$/, '');
  const side = /\bleft\b/.test(r) ? 'L' : /\bright\b/.test(r) ? 'R' : '';
  const k = PartKinds.find((x) => x[1].test(base)) || PartKinds[PartKinds.length - 1];
  return { kind: k[0], bones: k[2], hangs: k[3], chain: k[4] || null, side, num, base };
}

/** Build a skeleton from parts: [{ key, role, attach (another part's key, or ''), layer: {canvas, visible, x, y} }].
    Returns { skel, bind: { key: 'boneId,boneId' }, order } or null when nothing is drawn. */
function buildFromParts(parts) {
  const info = [];
  for (const p of parts) {
    if (!p.role || !p.layer || p.layer.visible === false) continue;
    const { W, H, d, ox, oy } = pixelsOf(p.layer);
    const xs = [], ys = [];
    const step = Math.max(2, Math.round(Math.sqrt(W * H / 6000)));
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (d[(y * W + x) * 4 + 3] > 40) { xs.push(x + ox); ys.push(y + oy); }
    if (xs.length < 3) continue;
    const n = xs.length;
    let mx = 0, my = 0;
    for (let k = 0; k < n; k++) { mx += xs[k]; my += ys[k]; }
    mx /= n; my /= n;
    let cxx = 0, cyy = 0, cxy = 0;
    for (let k = 0; k < n; k++) { const a = xs[k] - mx, b = ys[k] - my; cxx += a * a; cyy += b * b; cxy += a * b; }
    cxx /= n; cyy /= n; cxy /= n;
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det));
    let ex = cxy, ey = l1 - cxx;
    if (Math.hypot(ex, ey) < 1e-9) { ex = cxx >= cyy ? 1 : 0; ey = 1 - ex; }
    const el = Math.hypot(ex, ey); ex /= el; ey /= el;
    let tmin = Infinity, tmax = -Infinity;
    for (let k = 0; k < n; k++) { const t = (xs[k] - mx) * ex + (ys[k] - my) * ey; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
    info.push({ p, ...partInfoOf(p.role), f: { xs, ys, n, mx, my, axis: { ex, ey, tmin, tmax } } });
  }
  if (!info.length) return null;
  const byKey = new Map(info.map((q) => [q.p.key, q]));
  // ink-to-ink: the point of a that is nearest b's drawing (ties: the one nearest b's middle)
  const sample = (f, max = 900) => { const st = Math.max(1, Math.ceil(f.n / max)), out = []; for (let k = 0; k < f.n; k += st) out.push([f.xs[k], f.ys[k]]); return out; };
  const near = (a, b) => {
    const A = sample(a.f), B = sample(b.f);
    const ds = A.map(([x, y]) => { let m = Infinity; for (const [u, v] of B) { const d = (x - u) ** 2 + (y - v) ** 2; if (d < m) m = d; } return Math.sqrt(m); });
    const lo = Math.min(...ds);
    let best = 0, bd = Infinity;
    ds.forEach((d, k) => { if (d <= lo + 4) { const c = Math.hypot(A[k][0] - b.f.mx, A[k][1] - b.f.my); if (c < bd) { bd = c; best = k; } } });
    return { x: A[best][0], y: A[best][1], d: lo };
  };
  const inkDist = (q, x, y) => { let m = Infinity; for (const [u, v] of sample(q.f, 600)) m = Math.min(m, (x - u) ** 2 + (y - v) ** 2); return Math.sqrt(m); };
  // the root: the body (Body/Torso first, then Hips, Belly, Chest), else the biggest part
  const rank = (q) => (q.kind !== 'body' ? 9 : /body|torso/.test(q.base) ? 0 : /hip|pelvis/.test(q.base) ? 1 : /belly/.test(q.base) ? 2 : 3);
  const root = info.slice().sort((a, b) => rank(a) - rank(b) || b.f.n - a.f.n)[0];
  // what each part hangs from
  const parentOf = (q) => {
    if (q === root) return null;
    if (q.p.attach && byKey.has(q.p.attach) && byKey.get(q.p.attach) !== q) return byKey.get(q.p.attach);
    for (const kind of q.hangs) {
      const c = info.filter((o) => o !== q && o.kind === kind);
      if (!c.length) continue;
      const same = c.filter((o) => o.num === q.num && (!q.side || !o.side || o.side === q.side));
      const pool = same.length ? same : c.filter((o) => !q.side || !o.side || o.side === q.side).length ? c.filter((o) => !q.side || !o.side || o.side === q.side) : c;
      return pool.sort((a, b) => inkDist(a, q.f.mx, q.f.my) - inkDist(b, q.f.mx, q.f.my))[0];
    }
    // nothing of the usual kind: the nearest part of the body, else the root
    const bodies = info.filter((o) => o !== q && o.kind === 'body');
    return (bodies.length ? bodies : [root]).sort((a, b) => inkDist(a, q.f.mx, q.f.my) - inkDist(b, q.f.mx, q.f.my))[0];
  };
  const s = { tid: 'built', joints: {}, bones: [], names: {}, chains: {}, derived: {}, root: null, next: 1, ver: 1 };
  const J = (x, y, name) => { const id = 'j' + s.next++; s.joints[id] = { x, y }; s.names[id] = name; return id; };
  const bind = {}, placed = new Map(); // part → its bones [{id, from, to}]
  const addBone = (name, from, to, parent, core) => {
    const b = { id: 'b' + s.next++, name, from, to, parent, core: !!core, color: BONE_COLORS[s.bones.length % BONE_COLORS.length] };
    s.bones.push(b);
    return b;
  };
  const role = (q) => q.p.role;
  const segNames = { arm: ['upper arm', 'forearm', 'hand'], leg: ['thigh', 'shin', 'foot'] };
  const make = (q, parentQ) => {
    const f = q.f, { ex, ey, tmin, tmax } = f.axis;
    let start, parentBone = null;
    if (parentQ) {
      const at = near(q, parentQ);
      // the parent's bone nearest where this part joins it
      const pb = placed.get(parentQ);
      let bd = Infinity;
      for (const b of pb) {
        const h = s.joints[b.from], t = s.joints[b.to], dx = t.x - h.x, dy = t.y - h.y, L2 = dx * dx + dy * dy || 1;
        const u = clamp(((at.x - h.x) * dx + (at.y - h.y) * dy) / L2, 0, 1), d = Math.hypot(h.x + dx * u - at.x, h.y + dy * u - at.y);
        if (d < bd) { bd = d; parentBone = b; }
      }
      start = at;
    }
    if (q.bones === 0) { bind[q.p.key] = parentBone ? parentBone.id : ''; placed.set(q, parentBone ? [parentBone] : []); return; }
    // long parts follow their middle line from the end that joins the parent; short ones point at their far end
    const e0 = { x: f.mx + ex * tmin, y: f.my + ey * tmin }, e1 = { x: f.mx + ex * tmax, y: f.my + ey * tmax };
    let fromMin = true;
    if (parentQ) fromMin = inkDist(parentQ, e0.x, e0.y) <= inkDist(parentQ, e1.x, e1.y);
    else if (q.kind === 'body') {
      // the body's upper (or front) end: towards a head or neck if there is one, else the top
      const hq = info.find((o) => o.kind === 'head' || o.kind === 'neck');
      const towards = hq ? { x: hq.f.mx, y: hq.f.my } : { x: f.mx, y: -1e9 };
      fromMin = Math.hypot(e0.x - towards.x, e0.y - towards.y) > Math.hypot(e1.x - towards.x, e1.y - towards.y);
    }
    const line = centerline(f, fromMin), bones = [];
    if (!parentQ && q.kind === 'body') {
      // root body: the middle is where everything hangs from; one bone down/back (hips), one up/front (chest)
      const c = line(0.5), lo = line(0.02), hi = line(0.98);
      const jc = J(c.x, c.y, role(q) + ': middle'), jl = J(lo.x, lo.y, role(q) + ': lower end'), jh = J(hi.x, hi.y, role(q) + ': upper end');
      s.root = jc;
      const hips = addBone(role(q) + ' (lower)', jc, jl, null, true), chest = addBone(role(q) + ' (upper)', jc, jh, hips.id, true);
      bones.push(hips, chest);
    } else {
      const k = q.bones, long = k > 1 || ['arm', 'leg', 'tail', 'tentacle', 'neck', 'wing', 'body', 'upperArm', 'forearm', 'thigh', 'shin'].includes(q.kind);
      let pts;
      if (long) {
        const cuts = q.kind === 'leg' ? [0, 0.48, 0.86, 1] : q.kind === 'arm' ? [0, 0.46, 0.84, 1] : Array.from({ length: k + 1 }, (_, i) => i / k);
        // arms, legs, necks, tails join at their end nearest the part they hang from (not halfway along their side)
        pts = cuts.map((t) => line(clamp(t, 0.02, 0.98)));
      } else {
        // from where it joins to the far end of its drawing
        const a = start || { x: f.mx, y: f.my };
        let far = a, fd = 0;
        for (let i = 0; i < f.n; i++) { const d = Math.hypot(f.xs[i] - a.x, f.ys[i] - a.y); if (d > fd) { fd = d; far = { x: f.xs[i], y: f.ys[i] }; } }
        if (fd < 4) far = { x: a.x, y: a.y - 10 };
        pts = [a, { x: a.x + (far.x - a.x) * 0.92, y: a.y + (far.y - a.y) * 0.92 }];
      }
      const ids = pts.map((pt, i) => J(pt.x, pt.y, i === 0 ? 'Where ' + role(q) + ' joins' : i === pts.length - 1 ? 'End of ' + role(q) : role(q) + ' bend ' + i));
      if (!parentQ) s.root = ids[0];
      let par = parentBone ? parentBone.id : null;
      for (let i = 0; i < ids.length - 1; i++) {
        const nm = segNames[q.kind] ? role(q) + ' (' + segNames[q.kind][i] + ')' : ids.length > 2 ? role(q) + ' · ' + (i + 1) : role(q);
        const b = addBone(nm, ids[i], ids[i + 1], par, q.kind === 'body' || (!parentQ && i === 0));
        bones.push(b); par = b.id;
      }
      if (q.chain && bones.length === 3) s.chains['c' + bones[0].id] = { bones: bones.map((b) => b.id), name: role(q), foot: q.chain === 'leg' };
    }
    placed.set(q, bones);
    bind[q.p.key] = bones.map((b) => b.id).join(',');
  };
  // parents first; a part whose parent is not placed yet waits; anything left hangs from the root
  const todo = info.filter((q) => q !== root);
  make(root, null);
  for (let guard = 0; todo.length && guard < 400; guard++) {
    const i = todo.findIndex((q) => placed.has(parentOf(q)));
    const q = todo.splice(i >= 0 ? i : 0, 1)[0];
    let par = parentOf(q);
    if (!placed.has(par) || par === q) par = root;
    make(q, par);
  }
  if (!s.bones.length) { // nothing but stuck-on parts: give the root one bone
    const f = root.f, b0 = J(f.mx, f.my + 20, 'Bottom'), b1 = J(f.mx, f.my - 20, 'Top');
    s.root = b0; const b = addBone(role(root), b0, b1, null, true); bind[root.p.key] = b.id;
    for (const q of info) if (!bind[q.p.key]) bind[q.p.key] = b.id;
  }
  // stuck-on parts placed before any bone existed hang on the root's first bone
  for (const q of info) if (bind[q.p.key] === '') bind[q.p.key] = s.bones[0].id;
  s.ver++;
  return { skel: s, bind };
}

/* ---------- binding drawings to bones ---------- */
const Bind = {
  G: 8, // mesh grid size in drawing pixels

  /** Split a layer into pieces (separate blobs of drawing; tiny bits such as eyes join the piece around them)
      and give each piece its own see-through texture and a grid mesh that covers only where it is drawn. */
  mesh(canvas, offX = 0, offY = 0) {
    const W = canvas.width, H = canvas.height, G = this.G;
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const N = W * H, lab = new Int32Array(N), TH = 12, P = [null], stack = new Int32Array(N);
    for (let i = 0; i < N; i++) {
      if (lab[i] || data[i * 4 + 3] <= TH) continue;
      const id = P.length, f = { id, n: 0, x0: W, y0: H, x1: -1, y1: -1, sx: 0, sy: 0, to: id };
      P.push(f);
      let sp = 0; stack[sp++] = i; lab[i] = id;
      while (sp) {
        const j = stack[--sp], x = j % W, y = (j - x) / W;
        f.n++; f.sx += x; f.sy += y;
        if (x < f.x0) f.x0 = x; if (x > f.x1) f.x1 = x; if (y < f.y0) f.y0 = y; if (y > f.y1) f.y1 = y;
        const xa = x > 0 ? -1 : 0, xb = x < W - 1 ? 1 : 0, ya = y > 0 ? -1 : 0, yb = y < H - 1 ? 1 : 0;
        for (let oy = ya; oy <= yb; oy++) for (let ox = xa; ox <= xb; ox++) {
          const k = j + oy * W + ox;
          if (!lab[k] && data[k * 4 + 3] > TH) { lab[k] = id; stack[sp++] = k; }
        }
      }
    }
    if (P.length === 1) return { pieces: [] };
    // faint soft edges join the piece they touch
    for (let pass = 0; pass < 2; pass++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (lab[i] || !data[i * 4 + 3]) continue;
      const id = (x > 0 && lab[i - 1]) || (x < W - 1 && lab[i + 1]) || (y > 0 && lab[i - W]) || (y < H - 1 && lab[i + W]) || 0;
      if (id > 0) { lab[i] = id; const f = P[id]; if (x < f.x0) f.x0 = x; if (x > f.x1) f.x1 = x; if (y < f.y0) f.y0 = y; if (y > f.y1) f.y1 = y; }
    }
    let total = 0;
    for (let k = 1; k < P.length; k++) total += P[k].n;
    const minBig = Math.max(120, total * 0.012);
    let big = P.filter((f, k) => k && f.n >= minBig);
    if (!big.length) big = [P.slice(1).reduce((a, b) => (b.n > a.n ? b : a))];
    for (let k = 1; k < P.length; k++) {
      const f = P[k];
      if (big.includes(f)) continue;
      const cx = f.sx / f.n, cy = f.sy / f.n;
      let best = big[0], bd = Infinity;
      for (const b of big) {
        const pad = 0.06 * Math.max(b.x1 - b.x0, b.y1 - b.y0) + 6;
        const inside = cx >= b.x0 - pad && cx <= b.x1 + pad && cy >= b.y0 - pad && cy <= b.y1 + pad;
        const d = inside ? -1e12 + (b.x1 - b.x0) * (b.y1 - b.y0) : Math.hypot(Math.max(b.x0 - cx, 0, cx - b.x1), Math.max(b.y0 - cy, 0, cy - b.y1));
        if (d < bd) { bd = d; best = b; }
      }
      f.to = best.id;
      best.x0 = Math.min(best.x0, f.x0); best.y0 = Math.min(best.y0, f.y0); best.x1 = Math.max(best.x1, f.x1); best.y1 = Math.max(best.y1, f.y1);
    }
    const owner = new Int32Array(P.length);
    for (let k = 1; k < P.length; k++) owner[k] = P[k].to;

    const pieces = [];
    for (const b of big) {
      const ox = Math.floor(b.x0 / G) * G - G, oy = Math.floor(b.y0 / G) * G - G;
      const cols = Math.floor((b.x1 - ox) / G) + 2, rows = Math.floor((b.y1 - oy) / G) + 2, tw = cols * G, th = rows * G;
      const ink = new Uint8Array(cols * rows), alpha = new Uint8Array(tw * th);
      const tex = document.createElement('canvas'); tex.width = tw; tex.height = th;
      const tctx = tex.getContext('2d'), out = tctx.createImageData(tw, th), od = out.data;
      let n = 0, sx = 0, sy = 0;
      for (let y = Math.max(0, oy); y < Math.min(H, oy + th); y++) for (let x = Math.max(0, ox); x < Math.min(W, ox + tw); x++) {
        const i = y * W + x, l = lab[i];
        if (!l || owner[l] !== b.id) continue;
        const tx = x - ox, ty = y - oy, o = (ty * tw + tx) * 4, s4 = i * 4;
        od[o] = data[s4]; od[o + 1] = data[s4 + 1]; od[o + 2] = data[s4 + 2]; od[o + 3] = data[s4 + 3];
        alpha[ty * tw + tx] = data[s4 + 3];
        ink[((ty / G) | 0) * cols + ((tx / G) | 0)] = 1;
        n++; sx += x; sy += y;
      }
      tctx.putImageData(out, 0, 0);
      const cell = dilate(ink, cols, rows, 1);
      // vertices on the grid corners of the cells in use, two triangles per cell
      const vmap = new Int32Array((cols + 1) * (rows + 1)).fill(-1), vx = [], vy = [];
      const vert = (gx, gy) => { const k = gy * (cols + 1) + gx; if (vmap[k] < 0) { vmap[k] = vx.length; vx.push(gx); vy.push(gy); } return vmap[k]; };
      const idx = [], triInk = [];
      for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
        if (!cell[cy * cols + cx]) continue;
        const a = vert(cx, cy), bb = vert(cx + 1, cy), c = vert(cx, cy + 1), d = vert(cx + 1, cy + 1), hasInk = ink[cy * cols + cx];
        idx.push(a, bb, c, bb, d, c); triInk.push(hasInk, hasInk);
      }
      const nv = vx.length;
      if (nv > 65535) continue; // far too big for one piece; never happens at this paper size
      const rest = new Float32Array(nv * 2), uv = new Float32Array(nv * 2), nbr = new Int32Array(nv * 4).fill(-1);
      for (let v = 0; v < nv; v++) {
        rest[v * 2] = ox + vx[v] * G; rest[v * 2 + 1] = oy + vy[v] * G;
        uv[v * 2] = vx[v] * G / tw; uv[v * 2 + 1] = vy[v] * G / th;
        const gx = vx[v], gy = vy[v], at = (x, y) => (x < 0 || y < 0 || x > cols || y > rows ? -1 : vmap[y * (cols + 1) + x]);
        nbr[v * 4] = at(gx - 1, gy); nbr[v * 4 + 1] = at(gx + 1, gy); nbr[v * 4 + 2] = at(gx, gy - 1); nbr[v * 4 + 3] = at(gx, gy + 1);
      }
      // the shape with its holes filled in (so an outline-only arm still covers its bones)
      const D = dilate(ink, cols, rows, 2), outside = new Uint8Array(cols * rows), q = [];
      for (let cx = 0; cx < cols; cx++) for (const cy of [0, rows - 1]) q.push(cy * cols + cx);
      for (let cy = 0; cy < rows; cy++) for (const cx of [0, cols - 1]) q.push(cy * cols + cx);
      while (q.length) {
        const k = q.pop();
        if (outside[k] || D[k]) continue;
        outside[k] = 1;
        const cx = k % cols, cy = (k - cx) / cols;
        if (cx > 0) q.push(k - 1); if (cx < cols - 1) q.push(k + 1); if (cy > 0) q.push(k - cols); if (cy < rows - 1) q.push(k + cols);
      }
      // shrink back to the drawn size (closing), so a body does not reach out over the arm bones beside it
      const filled = new Uint8Array(cols * rows);
      for (let k = 0; k < filled.length; k++) filled[k] = outside[k] ? 0 : 1;
      const closed = erode(filled, cols, rows, 2);
      for (let k = 0; k < closed.length; k++) if (ink[k]) closed[k] = 1;
      // a finer map (4 px cells) of where the drawing is, holes filled, for measuring distance through the drawing
      const F = G / 2, fcols = tw / F, frows = th / F, fine = new Uint8Array(fcols * frows);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) if (alpha[y * tw + x] > 20) fine[((y / F) | 0) * fcols + ((x / F) | 0)] = 1;
      const fout = new Uint8Array(fcols * frows), fq = [];
      for (let cx = 0; cx < fcols; cx++) fq.push(cx, (frows - 1) * fcols + cx);
      for (let cy = 0; cy < frows; cy++) fq.push(cy * fcols, cy * fcols + fcols - 1);
      while (fq.length) {
        const k = fq.pop();
        if (fout[k] || fine[k]) continue;
        fout[k] = 1;
        const cx = k % fcols, cy = (k - cx) / fcols;
        if (cx > 0) fq.push(k - 1); if (cx < fcols - 1) fq.push(k + 1); if (cy > 0) fq.push(k - fcols); if (cy < frows - 1) fq.push(k + fcols);
      }
      for (let k = 0; k < fine.length; k++) if (!fout[k]) fine[k] = 1;
      pieces.push({
        tex, ox, oy, tw, th, cols, rows, nv, rest, uv, idx: new Uint16Array(idx), triInk: new Uint8Array(triInk), alpha, nbr, ink, closed,
        fine, fcols, frows, n, cx: sx / n, cy: sy / n, pos: new Float32Array(rest), wVer: 0, bones: [],
      });
    }
    if (offX || offY) for (const pc of pieces) {
      pc.ox += offX; pc.oy += offY; pc.cx += offX; pc.cy += offY;
      for (let v = 0; v < pc.nv; v++) { pc.rest[v * 2] += offX; pc.rest[v * 2 + 1] += offY; }
      pc.pos.set(pc.rest);
    }
    return { pieces };
  },

  /** Which bones move each part of each piece. Every point first belongs to its nearest bone (a point past the
      end of a bone that carries on into another bone belongs to that other bone), then the edges between bones
      are blended over a band (softness) so joints bend smoothly instead of creasing. */
  weigh(mesh, s, soft, bindTo) {
    const T = Skel.T(s), R = Skel.rest(s), G = this.G;
    const sigma = (0.15 + 1.6 * soft) * 0.022 * Skel.height(s), iters = Math.min(40, Math.round((sigma / G) ** 2 / 0.4));
    // how much of each bone each piece covers (out of 12 points along the bone, holes filled in)
    const coverOf = (pc) => R.map((b) => {
      let hit = 0;
      for (let k = 0; k < 12; k++) {
        const t = (k + 0.5) / 12, x = b.h.x + (b.t.x - b.h.x) * t, y = b.h.y + (b.t.y - b.h.y) * t;
        const cx = Math.floor((x - pc.ox) / G), cy = Math.floor((y - pc.oy) / G);
        if (cx >= 0 && cy >= 0 && cx < pc.cols && cy < pc.rows && pc.closed[cy * pc.cols + cx]) hit++;
      }
      return hit;
    });
    const cover = mesh.pieces.map(coverOf);
    // Limbs side by side (a dog's near and far legs overlap at the hip): the layer keeps only the limbs it really
    // covers, judged over the whole limb and the whole layer (a haunch drawn apart from its leg still counts).
    const limbOf = (i) => { let j = i; while (R[j].parent >= 0 && !R[R[j].parent].core) j = R[j].parent; return j; };
    const score = new Map();
    for (const b of R) if (!b.core) {
      const r = limbOf(b.i), sc = score.get(r) || [0, 0];
      sc[0] += Math.min(12, cover.reduce((a, c) => a + c[b.i], 0)); sc[1] += 12; score.set(r, sc);
    }
    const mean = (r) => score.get(r)[0] / score.get(r)[1];
    const limbs = [...new Set(R.filter((b) => !b.core && cover.some((c) => c[b.i] >= 6)).map((b) => limbOf(b.i)))];
    const drop = new Set(limbs.filter((r) => limbs.some((o) => o !== r && R[o].parent === R[r].parent && mean(r) < 0.7 * mean(o))));
    const allowed = (i) => R[i].core || !drop.has(limbOf(i));
    mesh.pieces.forEach((pc, pi) => {
      let bound = [];
      const listed = String(bindTo || '').split(',').map((id) => T.index[id]).filter((i) => i != null);
      if (listed.length) bound = listed;
      else {
        for (const b of R) if (cover[pi][b.i] >= 6 && allowed(b.i)) bound.push(b.i);
        if (!bound.length) {
          // a piece that covers no bone (a hat, an eye, a bag) goes stiffly with the bone most of it is nearest to
          const votes = new Float64Array(R.length);
          for (let k = 0; k < pc.ink.length; k++) {
            if (!pc.ink[k]) continue;
            const x = pc.ox + (k % pc.cols + 0.5) * G, y = pc.oy + (Math.floor(k / pc.cols) + 0.5) * G;
            let best = 0, bd = Infinity;
            for (const b of R) { if (!allowed(b.i)) continue; const d = boneDist(b, x, y); if (d < bd) { bd = d; best = b.i; } }
            votes[best]++;
          }
          bound = [votes.indexOf(Math.max(...votes))];
        }
      }
      const nb = bound.length, nv = pc.nv;
      // An arm or leg only takes the drawing within its own thickness, measured on its outer side. So when an
      // arm is drawn touching the body on the same layer, the body beside it does not get dragged along.
      const reachOf = bound.map((bi) => (nb > 1 && !listed.length && !R[bi].core ? limbReach(pc, R[bi], G) : null));
      // distance measured through the drawing: from the body to a hanging forearm the way goes up round the shoulder
      const geo = nb > 1 ? bound.map((bi) => geodesic(pc, R[bi], G / 2)) : null;
      const near = nb > 1 ? vertexCells(pc, G / 2) : null;
      let w = new Float32Array(nv * nb);
      for (let v = 0; v < nv; v++) {
        const x = pc.rest[v * 2], y = pc.rest[v * 2 + 1];
        const D = new Array(nb);
        let viaDrawing = false;
        for (let k = 0; k < nb; k++) {
          const b = R[bound[k]], plain = boneDist(b, x, y, 1);
          let g = Infinity;
          if (geo && geo[k]) for (const [c, off] of near[v]) g = Math.min(g, geo[k][c] + off);
          if (g < Infinity) viaDrawing = true;
          D[k] = { b, plain, extra: boneDist(b, x, y) - plain, g };
        }
        let best = -1, bd = Infinity, any = 0, ad = Infinity;
        for (let k = 0; k < nb; k++) {
          const { b, plain, extra, g } = D[k], d = (viaDrawing ? g : plain) + extra, r = reachOf[k];
          if (d < ad) { ad = d; any = k; }
          if (r && plain + extra > r.lim && Math.sign((x - b.h.x) * r.nx + (y - b.h.y) * r.ny) === r.inner) continue;
          if (d < bd) { bd = d; best = k; }
        }
        w[v * nb + (best >= 0 ? best : any)] = 1;
      }
      if (nb > 1 && iters > 0) {
        let t = new Float32Array(w.length);
        for (let it = 0; it < iters; it++) {
          for (let v = 0; v < nv; v++) {
            let cnt = 1;
            for (let k = 0; k < nb; k++) t[v * nb + k] = w[v * nb + k];
            for (let e = 0; e < 4; e++) {
              const u = pc.nbr[v * 4 + e];
              if (u < 0) continue;
              cnt++;
              for (let k = 0; k < nb; k++) t[v * nb + k] += w[u * nb + k];
            }
            for (let k = 0; k < nb; k++) t[v * nb + k] /= cnt;
          }
          const sw = w; w = t; t = sw;
        }
      }
      // keep the 4 strongest bones per point
      const wi = new Uint8Array(nv * 4), ww = new Float32Array(nv * 4), col = new Float32Array(nv * 3);
      const order = new Array(nb).fill(0).map((_, k) => k);
      for (let v = 0; v < nv; v++) {
        order.sort((a, b) => w[v * nb + b] - w[v * nb + a]);
        let sum = 0;
        for (let k = 0; k < Math.min(4, nb); k++) sum += w[v * nb + order[k]];
        for (let k = 0; k < Math.min(4, nb); k++) {
          const val = w[v * nb + order[k]] / (sum || 1), bi = bound[order[k]];
          wi[v * 4 + k] = bi; ww[v * 4 + k] = val < 0.004 ? 0 : val;
          const rgb = R[bi].rgb;
          col[v * 3] += rgb[0] * val; col[v * 3 + 1] += rgb[1] * val; col[v * 3 + 2] += rgb[2] * val;
        }
        // tiny weights were dropped: the rest must still add up to exactly 1, or the drawing drifts
        let kept = 0;
        for (let k = 0; k < 4; k++) kept += ww[v * 4 + k];
        if (kept > 0 && Math.abs(kept - 1) > 1e-6) for (let k = 0; k < 4; k++) ww[v * 4 + k] /= kept;
      }
      pc.wi = wi; pc.ww = ww; pc.colors = col; pc.bones = bound; pc.wVer++;
      // an arm or leg drawn touching the body on the same layer cannot come away from it cleanly
      pc.touching = reachOf.some((r) => r) && bound.some((bi) => R[bi].core);
    });
    return mesh;
  },

  /** Bend a piece into a pose: every mesh point follows its bones, mixed by its weights. */
  skin(pc, Wd) {
    const { rest, wi, ww, pos, nv } = pc;
    for (let v = 0; v < nv; v++) {
      const x = rest[v * 2], y = rest[v * 2 + 1];
      let X = 0, Y = 0;
      for (let k = 0; k < 4; k++) {
        const w = ww[v * 4 + k];
        if (!w) continue;
        const m = Wd[wi[v * 4 + k]], dx = x - m.hx, dy = y - m.hy;
        X += w * (m.a * dx + m.b * dy + m.Hx);
        Y += w * (m.e * dx + m.d * dy + m.Hy);
      }
      pos[v * 2] = X; pos[v * 2 + 1] = Y;
    }
  },

  /** What is drawn at point (x, y) of a bent piece: the bone that moves it most, or -1 for nothing. */
  boneAt(pc, x, y) {
    const { idx, pos, uv, alpha, tw, th, wi, ww } = pc;
    for (let t = 0; t < idx.length; t += 3) {
      if (!pc.triInk[t / 3]) continue;
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const ax = pos[a * 2], ay = pos[a * 2 + 1], bx = pos[b * 2], by = pos[b * 2 + 1], cx = pos[c * 2], cy = pos[c * 2 + 1];
      const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(den) < 1e-9) continue;
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den, l3 = 1 - l1 - l2;
      if (l1 < -0.001 || l2 < -0.001 || l3 < -0.001) continue;
      const u = l1 * uv[a * 2] + l2 * uv[b * 2] + l3 * uv[c * 2], v = l1 * uv[a * 2 + 1] + l2 * uv[b * 2 + 1] + l3 * uv[c * 2 + 1];
      const px = clamp(Math.floor(u * tw), 0, tw - 1), py = clamp(Math.floor(v * th), 0, th - 1);
      if (alpha[py * tw + px] < 40) continue;
      const acc = new Map();
      for (const [vert, l] of [[a, l1], [b, l2], [c, l3]]) for (let k = 0; k < 4; k++) { const wv = ww[vert * 4 + k] * l; if (wv) acc.set(wi[vert * 4 + k], (acc.get(wi[vert * 4 + k]) || 0) + wv); }
      let best = -1, bw = 0;
      for (const [bi, wv] of acc) if (wv > bw) { bw = wv; best = bi; }
      return best;
    }
    return -1;
  },
};

/* Distance from a point to a bone. Past an end that carries on into another bone, distance counts 3 times as
   much, so the point goes to the bone it really belongs to (the cheek to the head, not to the chest). */
function boneDist(b, x, y, k = 3) {
  const px = x - b.h.x, py = y - b.h.y, u = px * b.dx + py * b.dy, perp = Math.abs(px * b.dy - py * b.dx);
  if (u < 0) return Math.hypot(perp, u * (b.penHead ? k : 1));
  if (u > b.L) return Math.hypot(perp, (u - b.L) * (b.penTail ? k : 1));
  return perp;
}

/* Distance from a bone to every fine cell of a piece, travelling only through the drawing (Dijkstra). */
function geodesic(pc, b, F) {
  // Float64 on purpose: with rounded 32-bit distances the same cells get queued again and again forever
  const { fine, fcols, frows } = pc, N = fine.length, dist = new Float64Array(N).fill(Infinity), heap = new Heap();
  const steps = Math.max(2, Math.ceil(b.L / 2));
  for (let i = 0; i <= steps; i++) {
    const cx = Math.floor((b.h.x + (b.t.x - b.h.x) * i / steps - pc.ox) / F), cy = Math.floor((b.h.y + (b.t.y - b.h.y) * i / steps - pc.oy) / F);
    if (cx < 0 || cy < 0 || cx >= fcols || cy >= frows) continue;
    const k = cy * fcols + cx;
    if (fine[k] && dist[k] > 0) { dist[k] = 0; heap.push(0, k); }
  }
  if (!heap.size) {
    // the bone runs outside this piece: start from the piece's cell nearest to it
    let best = -1, bd = Infinity;
    for (let k = 0; k < N; k++) {
      if (!fine[k]) continue;
      const d = boneDist(b, pc.ox + (k % fcols + 0.5) * F, pc.oy + (Math.floor(k / fcols) + 0.5) * F, 1);
      if (d < bd) { bd = d; best = k; }
    }
    if (best < 0) return null;
    dist[best] = bd; heap.push(bd, best);
  }
  while (heap.size) {
    const [d, k] = heap.pop();
    if (d > dist[k]) continue;
    const cx = k % fcols, cy = (k - cx) / fcols;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      if (!ox && !oy) continue;
      const nx = cx + ox, ny = cy + oy;
      if (nx < 0 || ny < 0 || nx >= fcols || ny >= frows) continue;
      const nk = ny * fcols + nx;
      if (!fine[nk]) continue;
      if (ox && oy && !(fine[cy * fcols + nx] && fine[ny * fcols + cx])) continue; // no cutting across a corner gap
      const nd = d + (ox && oy ? 1.4142 : 1) * F;
      if (nd < dist[nk]) { dist[nk] = nd; heap.push(nd, nk); }
    }
  }
  return dist;
}
/* For every mesh point, the drawn fine cells right around it (and how far away each is). */
function vertexCells(pc, F) {
  if (pc.vcells) return pc.vcells;
  const out = new Array(pc.nv);
  for (let v = 0; v < pc.nv; v++) {
    const x = pc.rest[v * 2], y = pc.rest[v * 2 + 1], fx = Math.round((x - pc.ox) / F), fy = Math.round((y - pc.oy) / F), list = [];
    for (let r = 1; r <= 3 && !list.length; r++)
      for (let cy = fy - r; cy < fy + r; cy++) for (let cx = fx - r; cx < fx + r; cx++) {
        if (cx < 0 || cy < 0 || cx >= pc.fcols || cy >= pc.frows || !pc.fine[cy * pc.fcols + cx]) continue;
        list.push([cy * pc.fcols + cx, Math.hypot(pc.ox + (cx + 0.5) * F - x, pc.oy + (cy + 0.5) * F - y)]);
      }
    out[v] = list;
  }
  return (pc.vcells = out);
}
class Heap {
  constructor() { this.d = []; this.k = []; }
  get size() { return this.d.length; }
  push(d, k) {
    const D = this.d, K = this.k;
    let i = D.length; D.push(d); K.push(k);
    while (i > 0) { const p = (i - 1) >> 1; if (D[p] <= d) break; D[i] = D[p]; K[i] = K[p]; i = p; }
    D[i] = d; K[i] = k;
  }
  pop() {
    const D = this.d, K = this.k, top = [D[0], K[0]], d = D.pop(), k = K.pop();
    if (D.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, md = d;
        if (l < D.length && D[l] < md) { m = l; md = D[l]; }
        if (r < D.length && D[r] < md) { m = r; md = D[r]; }
        if (m === i) break;
        D[i] = D[m]; K[i] = K[m]; i = m;
      }
      D[i] = d; K[i] = k;
    }
    return top;
  }
}

/* Shrink a cell mask by r cells; outside the grid counts as empty. */
/* How far an arm or leg bone's own drawing reaches out from it. At a few points along the bone, step out to both
   sides through the (holes filled) drawing; the shorter side is the limb's real edge, because the other side may
   run on into the body. */
function limbReach(pc, b, G) {
  const nx = -b.dy, ny = b.dx, max = Math.max(3 * G, b.L);
  // inside: drawn pixels, or the filled-in middle of an outline (a closed cell with no lines in it)
  const inside = (x, y) => {
    const tx = Math.floor(x - pc.ox), ty = Math.floor(y - pc.oy);
    if (tx < 0 || ty < 0 || tx >= pc.tw || ty >= pc.th) return false;
    if (pc.alpha[ty * pc.tw + tx] >= 40) return true;
    const k = Math.floor(ty / G) * pc.cols + Math.floor(tx / G);
    return !!pc.closed[k] && !pc.ink[k];
  };
  const outer = [], votes = [0, 0];
  for (const t of [0.3, 0.5, 0.7]) {
    const px = b.h.x + (b.t.x - b.h.x) * t, py = b.h.y + (b.t.y - b.h.y) * t;
    if (!inside(px, py)) continue;
    const ext = [1, -1].map((sg) => {
      let s = 0, gap = 0;
      while (s < max && gap < 3) { s++; if (inside(px + nx * sg * s, py + ny * sg * s)) gap = 0; else gap++; }
      return s - gap;
    });
    // both sides about the same: the limb stands free here
    if (Math.max(...ext) < 1.6 * Math.min(...ext) + 4) continue;
    const o = ext[0] < ext[1] ? 0 : 1;
    if (ext[1 - o] < Math.max(3 * ext[o] + 8, 0.25 * b.L)) continue; // only a little wider on one side: still free
    votes[o]++; outer.push(ext[o]);
  }
  if (!outer.length) return null;
  outer.sort((a, c) => a - c);
  // the side that runs on into the body may only be taken as far as the limb is thick on its free side
  return { nx, ny, inner: votes[0] >= votes[1] ? -1 : 1, lim: 1.1 * outer[Math.floor(outer.length / 2)] + 3 };
}
function erode(src, cols, rows, r) {
  let a = src;
  for (let it = 0; it < r; it++) {
    const b = new Uint8Array(a.length);
    for (let y = 1; y < rows - 1; y++) for (let x = 1; x < cols - 1; x++) {
      const k = y * cols + x;
      b[k] = a[k] && a[k - 1] && a[k + 1] && a[k - cols] && a[k + cols] && a[k - cols - 1] && a[k - cols + 1] && a[k + cols - 1] && a[k + cols + 1] ? 1 : 0;
    }
    a = b;
  }
  return a;
}
function dilate(src, cols, rows, r) {
  let a = src;
  for (let it = 0; it < r; it++) {
    const b = new Uint8Array(a.length);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const k = y * cols + x;
      if (a[k] || (x > 0 && a[k - 1]) || (x < cols - 1 && a[k + 1]) || (y > 0 && a[k - cols]) || (y < rows - 1 && a[k + cols]) ||
        (x > 0 && y > 0 && a[k - cols - 1]) || (x < cols - 1 && y > 0 && a[k - cols + 1]) || (x > 0 && y < rows - 1 && a[k + cols - 1]) || (x < cols - 1 && y < rows - 1 && a[k + cols + 1])) b[k] = 1;
    }
    a = b;
  }
  return a;
}

/* Move every dot that is not on the drawing onto the nearest drawn point within r. */
function snapToInk(s, layers, r) {
  const cell = Math.max(8, r), grid = new Map();
  for (const L of layers) {
    if (!L.visible) continue;
    const { W, H, d, ox, oy } = pixelsOf(L);
    for (let y = 1; y < H; y += 2) for (let x = 1; x < W; x += 2) if (d[(y * W + x) * 4 + 3] > 40) {
      const k = Math.floor((x + ox) / cell) + ',' + Math.floor((y + oy) / cell);
      (grid.get(k) || grid.set(k, []).get(k)).push(x + ox, y + oy);
    }
  }
  for (const [k, p] of Object.entries(s.joints)) {
    if (s.derived[k]) continue;
    let best = null, bd = Infinity;
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
    for (let gy = cy - 1; gy <= cy + 1; gy++) for (let gx = cx - 1; gx <= cx + 1; gx++) {
      const pts = grid.get(gx + ',' + gy);
      if (pts) for (let i = 0; i < pts.length; i += 2) { const d = Math.hypot(pts[i] - p.x, pts[i + 1] - p.y); if (d < bd) { bd = d; best = { x: pts[i], y: pts[i + 1] }; } }
    }
    if (best && bd > 4 && bd <= r) s.joints[k] = best;
  }
}
const mid = (J, src) => ({ x: src.reduce((a, k) => a + J[k].x, 0) / src.length, y: src.reduce((a, k) => a + J[k].y, 0) / src.length });
/* The box around everything drawn on the visible layers (checked every 3 px). */
function inkBox(layers) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const L of layers) {
    if (!L.visible) continue;
    const { W, H, d, ox, oy } = pixelsOf(L);
    for (let y = 1; y < H; y += 3) for (let x = 1; x < W; x += 3) if (d[(y * W + x) * 4 + 3] > 40) { const X = x + ox, Y = y + oy; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 2, y1: y1 + 2 };
}
function pixelsOf(L) {
  const c = L.canvas, W = c.width, H = c.height;
  return { W, H, d: c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data, ox: L.x || 0, oy: L.y || 0 };
}

return { Templates, Skel, Bind, twinOf, wrapAngle, BONE_COLORS, xf, PartNames, partInfoOf, buildFromParts };
})();
const Skel = Bones.Skel, Bind = Bones.Bind;
