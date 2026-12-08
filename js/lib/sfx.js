'use strict';

/**
 * SFX — procedurally synthesized sound effects for cartoon animation.
 *
 *   SFX.list              → frozen array of { id, name, category }
 *   SFX.categories        → ['Cartoon', 'UI', 'Action', 'Magic', 'Music']
 *   await SFX.render(id)  → AudioBuffer (44.1 kHz, 1 or 2 channels, peak ≈ 0.9)
 *
 * Every sound is built from oscillators, seeded noise buffers, filters and
 * envelopes inside an OfflineAudioContext: no audio files, no network.
 * Renders are deterministic (noise is seeded per id) and cached; every call to
 * render() returns a fresh copy, so callers may modify the buffer freely.
 * render() rejects with an Error for unknown ids.
 */
const SFX = (() => {
  const SAMPLE_RATE = 44100;
  const TARGET_PEAK = 0.9;
  const MIN_SECONDS = 0.1; // clips are never trimmed shorter than this
  const CATEGORIES = Object.freeze(['Cartoon', 'UI', 'Action', 'Magic', 'Music']);

  // ------------------------------------------------------------ utilities

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** Small seeded PRNG so every render of a sound is identical. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Breakpoint automation. pts = [[time, value, 'exp'?], ...] with times relative
   * to t0. The first point is set instantly; later points ramp linearly, or
   * exponentially when flagged 'exp' (only use 'exp' between positive values).
   */
  function env(param, t0, pts, scale = 1) {
    for (let i = 0; i < pts.length; i++) {
      const [dt, v, curve] = pts[i];
      const t = t0 + dt;
      const value = v * scale;
      if (i === 0) param.setValueAtTime(value, t);
      else if (curve === 'exp') param.exponentialRampToValueAtTime(Math.max(value, 1e-4), t);
      else param.linearRampToValueAtTime(value, t);
    }
  }

  /** Click-free percussive envelope (0 → peak → -60 dB → 0). Returns the end time. */
  function perc(param, t, attack, decay, peak = 1) {
    const a = Math.max(attack, 0.0005);
    const p = Math.max(peak, 1e-3);
    param.setValueAtTime(0, t);
    param.linearRampToValueAtTime(p, t + a);
    param.exponentialRampToValueAtTime(p * 1e-3, t + a + decay);
    param.linearRampToValueAtTime(0, t + a + decay + 0.005);
    return t + a + decay + 0.005;
  }

  function startStop(nodes, t, end) {
    for (const n of nodes) {
      n.start(t);
      n.stop(end + 0.02);
    }
  }

  /** Node factory bound to one OfflineAudioContext, plus a seeded random source. */
  function makeKit(ctx, seed) {
    const rnd = mulberry32(seed);
    const out = ctx.createGain();
    // Gentle 25 Hz high-pass on the master removes DC / sub-sonic drift (brown noise etc.).
    const dcBlock = ctx.createBiquadFilter();
    dcBlock.type = 'highpass';
    dcBlock.frequency.value = 25;
    dcBlock.Q.value = 0;
    out.connect(dcBlock);
    dcBlock.connect(ctx.destination);

    const kit = {
      ctx,
      out,
      rnd,
      rand: (lo, hi) => lo + (hi - lo) * rnd(),
      gain(value = 1) {
        const g = ctx.createGain();
        g.gain.value = value;
        return g;
      },
      // Note: for lowpass/highpass, Web Audio interprets Q in dB (resonance peak).
      filter(type, freq, q = 0.707) {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = q;
        return f;
      },
      pan(value = 0) {
        const p = ctx.createStereoPanner();
        p.pan.value = value;
        return p;
      },
      osc(type = 'sine', freq = 440) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = freq;
        return o;
      },
      noiseBuffer(dur, color = 'white') {
        const n = Math.max(1, Math.ceil(dur * ctx.sampleRate));
        const buf = ctx.createBuffer(1, n, ctx.sampleRate);
        const d = buf.getChannelData(0);
        if (color === 'pink') {
          // Paul Kellet's refined pink-noise filter.
          let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
          for (let i = 0; i < n; i++) {
            const w = rnd() * 2 - 1;
            b0 = 0.99886 * b0 + w * 0.0555179;
            b1 = 0.99332 * b1 + w * 0.0750759;
            b2 = 0.969 * b2 + w * 0.153852;
            b3 = 0.8665 * b3 + w * 0.3104856;
            b4 = 0.55 * b4 + w * 0.5329522;
            b5 = -0.7616 * b5 - w * 0.016898;
            d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
            b6 = w * 0.115926;
          }
        } else if (color === 'brown') {
          let last = 0;
          for (let i = 0; i < n; i++) {
            last = (last + 0.02 * (rnd() * 2 - 1)) / 1.02;
            d[i] = last * 3.5;
          }
        } else {
          for (let i = 0; i < n; i++) d[i] = rnd() * 2 - 1;
        }
        return buf;
      },
      noise(dur, color) {
        const s = ctx.createBufferSource();
        s.buffer = kit.noiseBuffer(dur, color);
        return s;
      },
      /** Soft-clipping waveshaper (tanh); `drive` > 1 adds grit. */
      shaper(drive = 2) {
        const ws = ctx.createWaveShaper();
        const n = 1024;
        const curve = new Float32Array(n);
        const norm = Math.tanh(drive);
        for (let i = 0; i < n; i++) {
          const x = (i / (n - 1)) * 2 - 1;
          curve[i] = Math.tanh(drive * x) / norm;
        }
        ws.curve = curve;
        ws.oversample = '2x';
        return ws;
      },
      /** Connect nodes in series; returns the last one. */
      chain(...nodes) {
        for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
        return nodes[nodes.length - 1];
      },
    };
    return kit;
  }

  /**
   * One enveloped oscillator into `dest`.
   * freq: Hz, or breakpoints [[dt, hz, 'exp'?], ...] relative to t.
   */
  function tone(k, dest, { type = 'sine', freq, t = 0, a = 0.005, d = 0.3, peak = 1, detune = 0 }) {
    const o = k.osc(type);
    if (Array.isArray(freq)) env(o.frequency, t, freq);
    else o.frequency.setValueAtTime(freq, t);
    o.detune.value = detune;
    const g = k.gain(0);
    const end = perc(g.gain, t, a, d, peak);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(end + 0.01);
    return end;
  }

  /** One enveloped noise burst into `dest` (optionally from a shared, looping buffer). */
  function burst(k, dest, { t = 0, a = 0.001, d = 0.05, peak = 1, color = 'white', buffer = null, offset = 0 }) {
    const src = k.ctx.createBufferSource();
    if (buffer) {
      src.buffer = buffer;
      src.loop = true;
    } else {
      src.buffer = k.noiseBuffer(a + d + 0.03, color);
    }
    const g = k.gain(0);
    const end = perc(g.gain, t, a, d, peak);
    src.connect(g).connect(dest);
    src.start(t, buffer ? offset : 0);
    src.stop(end + 0.01);
    return end;
  }

  // ------------------------------------------------------ shared voices

  function slideWhistle(k, from, to, glide, total) {
    const pitch = [[0, from], [glide, to, 'exp']];
    const o1 = k.osc('sine');
    env(o1.frequency, 0, pitch);
    const o2 = k.osc('sine');
    env(o2.frequency, 0, pitch, 2);
    const lfo = k.osc('sine', 6.5);
    const vib = k.gain(18); // vibrato depth in cents
    lfo.connect(vib);
    vib.connect(o1.detune);
    vib.connect(o2.detune);
    // Breathy air that follows the pitch.
    const breath = k.noise(total);
    const bp = k.filter('bandpass', from, 6);
    env(bp.frequency, 0, pitch);
    const amp = k.gain(0);
    env(amp.gain, 0, [[0, 0], [0.05, 1], [total - 0.2, 0.85], [total - 0.04, 0.001, 'exp'], [total - 0.03, 0]]);
    const h2 = k.gain(0.12);
    const air = k.gain(0.3);
    o1.connect(amp);
    o2.connect(h2).connect(amp);
    breath.connect(bp).connect(air).connect(amp);
    amp.connect(k.out);
    startStop([o1, o2, lfo, breath], 0, total);
  }

  function snare(k, dest, t, vel, buffer = null) {
    const hp = k.filter('highpass', 1100);
    hp.connect(dest);
    burst(k, hp, { t, a: 0.001, d: 0.1, peak: vel, buffer, offset: buffer ? k.rand(0, 0.8) : 0 });
    tone(k, dest, { type: 'triangle', freq: [[0, 240], [0.04, 185, 'exp']], t, a: 0.001, d: 0.07, peak: vel * 0.55 });
  }

  function kick(k, dest, t, vel = 1) {
    tone(k, dest, { freq: [[0, 140], [0.09, 45, 'exp']], t, a: 0.002, d: 0.32, peak: vel });
  }

  function tom(k, dest, t, f, vel = 1) {
    tone(k, dest, { freq: [[0, f * 1.35], [0.05, f, 'exp']], t, a: 0.002, d: 0.22, peak: vel });
  }

  /** 808-style cymbal: a cluster of detuned squares, band/high-passed, plus noise wash. */
  function cymbal(k, dest, t, decay, peak = 1) {
    const mix = k.gain(0.3);
    const bp = k.filter('bandpass', 9500, 0.9);
    const hp = k.filter('highpass', 6500);
    const g = k.gain(0);
    const end = perc(g.gain, t, 0.002, decay, peak);
    k.chain(mix, bp, hp, g, dest);
    for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) {
      const o = k.osc('square', f);
      o.connect(mix);
      o.start(t);
      o.stop(end + 0.02);
    }
    const n = k.noise(decay + 0.05);
    const nh = k.filter('highpass', 5000);
    const ng = k.gain(0);
    perc(ng.gain, t, 0.002, decay * 0.75, peak * 0.5);
    k.chain(n, nh, ng, dest);
    n.start(t);
  }

  // ------------------------------------------------------ sound designs
  // dur = render length in seconds (trailing silence is trimmed afterwards).

  const DEFS = [
    // ============================== Cartoon
    {
      id: 'pop', name: 'Pop', category: 'Cartoon', dur: 0.2,
      build(k) {
        tone(k, k.out, { freq: [[0, 380], [0.03, 1150, 'exp'], [0.1, 950, 'exp']], a: 0.002, d: 0.09 });
        const bp = k.filter('bandpass', 2800, 1.2);
        bp.connect(k.out);
        burst(k, bp, { a: 0.0005, d: 0.012, peak: 0.5 });
      },
    },
    {
      id: 'boing', name: 'Boing', category: 'Cartoon', dur: 1.15,
      build(k) {
        const pitch = [[0, 110], [0.07, 200, 'exp'], [1.05, 170, 'exp']];
        const o1 = k.osc('triangle');
        env(o1.frequency, 0, pitch);
        const o2 = k.osc('sine');
        env(o2.frequency, 0, pitch, 2);
        // The wobble: an LFO on detune (cents) that speeds up while its depth dies away.
        const lfo = k.osc('sine', 9);
        env(lfo.frequency, 0, [[0, 9], [1.05, 15, 'exp']]);
        const depth = k.gain(0);
        env(depth.gain, 0, [[0, 550], [1.05, 30, 'exp']]);
        lfo.connect(depth);
        depth.connect(o1.detune);
        depth.connect(o2.detune);
        const lp = k.filter('lowpass', 3200, 5);
        env(lp.frequency, 0, [[0, 3200], [1.0, 700, 'exp']]);
        const g2 = k.gain(0.3);
        const amp = k.gain(0);
        const end = perc(amp.gain, 0, 0.004, 1.05);
        o1.connect(lp);
        o2.connect(g2).connect(lp);
        lp.connect(amp).connect(k.out);
        startStop([o1, o2, lfo], 0, end);
      },
    },
    {
      id: 'spring', name: 'Spring', category: 'Cartoon', dur: 0.8,
      build(k) {
        const o = k.osc('square');
        env(o.frequency, 0, [[0, 240], [0.65, 1100, 'exp']]);
        const lfo = k.osc('sine', 26);
        const depth = k.gain(0);
        env(depth.gain, 0, [[0, 600], [0.7, 120, 'exp']]);
        lfo.connect(depth).connect(o.detune);
        const lp = k.filter('lowpass', 1400, 8);
        env(lp.frequency, 0, [[0, 1400], [0.6, 4200, 'exp']]);
        const amp = k.gain(0);
        const end = perc(amp.gain, 0, 0.003, 0.72, 0.8);
        k.chain(o, lp, amp, k.out);
        startStop([o, lfo], 0, end);
        // metallic twang on the attack
        tone(k, k.out, { type: 'triangle', freq: [[0, 2400], [0.04, 1600, 'exp']], a: 0.001, d: 0.05, peak: 0.35 });
      },
    },
    {
      id: 'jump', name: 'Jump', category: 'Cartoon', dur: 0.34,
      build(k) {
        const o = k.osc('square');
        env(o.frequency, 0, [[0, 210], [0.2, 760, 'exp'], [0.3, 820, 'exp']]);
        const lp = k.filter('lowpass', 3000);
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.006, 0.9], [0.18, 0.7], [0.31, 0.001, 'exp'], [0.32, 0]]);
        k.chain(o, lp, amp, k.out);
        startStop([o], 0, 0.32);
      },
    },
    {
      id: 'slide-fall', name: 'Slide Whistle Fall', category: 'Cartoon', dur: 1.35,
      build(k) { slideWhistle(k, 1900, 320, 1.15, 1.32); },
    },
    {
      id: 'slide-up', name: 'Slide Whistle Rise', category: 'Cartoon', dur: 0.95,
      build(k) { slideWhistle(k, 330, 1750, 0.75, 0.92); },
    },
    {
      id: 'run', name: 'Cartoon Run', category: 'Cartoon', dur: 1.45,
      build(k) {
        // Fast bongo-like pitter-patter, alternating feet.
        const rate = 15;
        const count = 20;
        const grit = k.noiseBuffer(1);
        const bp = k.filter('bandpass', 2200, 1.4);
        bp.connect(k.out);
        for (let i = 0; i < count; i++) {
          const t = 0.005 + i / rate + k.rand(0, 0.008);
          const f = (i % 2 ? 380 : 520) * k.rand(0.97, 1.03);
          const vel = k.rand(0.75, 1) * Math.min(1, (i + 2) / 4, (count - i + 1) / 4);
          tone(k, k.out, { freq: [[0, f * 1.6], [0.025, f, 'exp']], t, a: 0.002, d: 0.06, peak: vel });
          burst(k, bp, { t, a: 0.0008, d: 0.014, peak: vel * 0.5, buffer: grit, offset: k.rand(0, 0.9) });
        }
      },
    },
    {
      id: 'bubble', name: 'Bubbles', category: 'Cartoon', dur: 0.75,
      build(k) {
        const lp = k.filter('lowpass', 2600);
        lp.connect(k.out);
        for (const t of [0, 0.1, 0.19, 0.32, 0.41, 0.55]) {
          const f = k.rand(330, 720);
          tone(k, lp, { freq: [[0, f], [0.07, f * k.rand(1.9, 2.6), 'exp']], t, a: 0.004, d: 0.075, peak: k.rand(0.55, 1) });
        }
      },
    },

    // ============================== UI
    {
      id: 'click', name: 'Click', category: 'UI', dur: 0.1,
      build(k) {
        const bp = k.filter('bandpass', 3800, 2.5);
        bp.connect(k.out);
        burst(k, bp, { a: 0.0005, d: 0.018, peak: 1 });
        tone(k, k.out, { type: 'triangle', freq: [[0, 1900], [0.02, 1500, 'exp']], a: 0.0008, d: 0.025, peak: 0.35 });
      },
    },
    {
      id: 'ding', name: 'Bell Ding', category: 'UI', dur: 1.7,
      build(k) {
        const f0 = 1046.5; // C6
        // [ratio, level, decay] — slightly inharmonic partials give the bell colour.
        const partials = [[1, 1, 1.5], [1.0016, 0.5, 1.3], [2, 0.45, 0.9], [2.76, 0.3, 0.6], [4.07, 0.16, 0.35], [5.43, 0.1, 0.22]];
        for (const [ratio, peak, d] of partials) tone(k, k.out, { freq: f0 * ratio, a: 0.0015, d, peak });
        const hp = k.filter('highpass', 5000);
        hp.connect(k.out);
        burst(k, hp, { a: 0.0005, d: 0.008, peak: 0.3 });
      },
    },
    {
      id: 'coin', name: 'Coin', category: 'UI', dur: 0.6,
      build(k) {
        const o = k.osc('square');
        o.frequency.setValueAtTime(987.77, 0); // B5
        o.frequency.setValueAtTime(1318.51, 0.075); // E6
        const lp = k.filter('lowpass', 6500);
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.003, 0.6], [0.075, 0.6], [0.09, 0.5], [0.54, 0.001, 'exp'], [0.55, 0]]);
        k.chain(o, lp, amp, k.out);
        startStop([o], 0, 0.55);
      },
    },
    {
      id: 'buzzer', name: 'Wrong Buzzer', category: 'UI', dur: 0.75,
      build(k) {
        // Two harsh pulses ("eh-ehhh"), the second a little lower.
        const pitch = [[0, 150], [0.28, 150], [0.29, 132]];
        const mix = k.gain(0.45);
        const oscs = [k.osc('sawtooth'), k.osc('square'), k.osc('sawtooth')];
        const mults = [1, 1.012, 0.5];
        oscs.forEach((o, i) => {
          env(o.frequency, 0, pitch, mults[i]);
          o.connect(mix);
        });
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.012, 1], [0.22, 1], [0.25, 0], [0.31, 0], [0.325, 1], [0.6, 1], [0.68, 0]]);
        k.chain(mix, k.shaper(3), k.filter('lowpass', 2200, 1), amp, k.out);
        startStop(oscs, 0, 0.7);
      },
    },

    // ============================== Action
    {
      id: 'whoosh', name: 'Whoosh', category: 'Action', dur: 0.95, stereo: true,
      build(k) {
        const src = k.noise(0.95, 'pink');
        const body = k.filter('bandpass', 260, 1.1);
        env(body.frequency, 0, [[0, 260], [0.42, 2400, 'exp'], [0.9, 450, 'exp']]);
        const air = k.filter('bandpass', 600, 4);
        env(air.frequency, 0, [[0, 600], [0.42, 5200, 'exp'], [0.9, 1000, 'exp']]);
        const airGain = k.gain(0.35);
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.25, 0.45], [0.42, 1], [0.88, 0.001, 'exp'], [0.9, 0]]);
        const p = k.pan(-0.8);
        env(p.pan, 0, [[0, -0.8], [0.9, 0.8]]);
        src.connect(body).connect(amp);
        src.connect(air).connect(airGain).connect(amp);
        k.chain(amp, p, k.out);
        src.start(0);
      },
    },
    {
      id: 'swish', name: 'Swish', category: 'Action', dur: 0.42, stereo: true,
      build(k) {
        const src = k.noise(0.42);
        const bp = k.filter('bandpass', 1300, 2.2);
        env(bp.frequency, 0, [[0, 1300], [0.13, 6500, 'exp'], [0.38, 2600, 'exp']]);
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.11, 1], [0.37, 0.001, 'exp'], [0.39, 0]]);
        const p = k.pan(0.6);
        env(p.pan, 0, [[0, 0.6], [0.38, -0.6]]);
        k.chain(src, k.filter('highpass', 700), bp, amp, p, k.out);
        src.start(0);
      },
    },
    {
      id: 'punch', name: 'Punch', category: 'Action', dur: 0.4,
      build(k) {
        const bus = k.gain(1);
        k.chain(bus, k.shaper(1.8), k.out);
        tone(k, bus, { freq: [[0, 170], [0.11, 48, 'exp']], a: 0.002, d: 0.28 }); // body
        const lp = k.filter('lowpass', 1600, 0.8);
        lp.connect(bus);
        burst(k, lp, { a: 0.001, d: 0.07, peak: 0.9 }); // impact
        const bp = k.filter('bandpass', 2600, 1.2);
        bp.connect(bus);
        burst(k, bp, { a: 0.0005, d: 0.025, peak: 0.7 }); // slap
      },
    },
    {
      id: 'thud', name: 'Thud', category: 'Action', dur: 0.55,
      build(k) {
        // Low body, but pitched high enough to still read on laptop/phone speakers.
        tone(k, k.out, { freq: [[0, 160], [0.15, 55, 'exp']], a: 0.003, d: 0.35 });
        tone(k, k.out, { type: 'triangle', freq: [[0, 260], [0.05, 140, 'exp']], a: 0.002, d: 0.08, peak: 0.4 }); // knock
        const lp = k.filter('lowpass', 700, 0.9);
        lp.connect(k.out);
        burst(k, lp, { a: 0.002, d: 0.1, peak: 1.2, color: 'brown' });
      },
    },
    {
      id: 'footstep', name: 'Footstep', category: 'Action', dur: 0.3,
      build(k) {
        const bp = k.filter('bandpass', 750, 0.9);
        k.chain(bp, k.filter('lowpass', 2400), k.out);
        burst(k, bp, { t: 0, a: 0.002, d: 0.045, peak: 1, color: 'pink' }); // heel
        burst(k, bp, { t: 0.06, a: 0.003, d: 0.07, peak: 0.65, color: 'pink' }); // toe
        tone(k, k.out, { freq: [[0, 140], [0.04, 70, 'exp']], a: 0.002, d: 0.05, peak: 0.25 });
        const hp = k.filter('highpass', 3000);
        hp.connect(k.out);
        burst(k, hp, { t: 0.06, a: 0.012, d: 0.05, peak: 0.06 }); // scuff
      },
    },
    {
      id: 'explosion', name: 'Explosion', category: 'Action', dur: 2.3, stereo: true,
      build(k) {
        const bus = k.gain(1);
        k.chain(bus, k.shaper(2), k.out);
        // Two decorrelated rumbles for width, closing down from bright to dark.
        for (const side of [-0.6, 0.6]) {
          const src = k.noise(2.25, 'brown');
          const lp = k.filter('lowpass', 4000, 0.5);
          env(lp.frequency, 0, [[0, 4000], [0.25, 900, 'exp'], [2.1, 110, 'exp']]);
          const amp = k.gain(0);
          env(amp.gain, 0, [[0, 0], [0.006, 1.6], [0.2, 1.2], [2.15, 0.001, 'exp'], [2.2, 0]]);
          k.chain(src, lp, amp, k.pan(side), bus);
          src.start(0);
          src.stop(2.25);
        }
        tone(k, bus, { freq: [[0, 75], [0.8, 28, 'exp']], a: 0.005, d: 1.1, peak: 0.9 }); // sub boom
        const crack = k.filter('highpass', 1200);
        crack.connect(bus);
        burst(k, crack, { a: 0.001, d: 0.25, peak: 0.5 });
        // Flying debris crackles.
        for (let i = 0; i < 14; i++) {
          const t = k.rand(0.05, 1.2);
          const p = k.pan(k.rand(-0.9, 0.9));
          p.connect(bus);
          const f = k.filter('bandpass', k.rand(1500, 5000), 1);
          f.connect(p);
          burst(k, f, { t, a: 0.001, d: k.rand(0.01, 0.04), peak: k.rand(0.2, 0.5) * (1.25 - t) });
        }
      },
    },
    {
      id: 'laser', name: 'Laser', category: 'Action', dur: 0.45,
      build(k) {
        const pitch = [[0, 1900], [0.28, 170, 'exp']];
        const o1 = k.osc('sawtooth');
        env(o1.frequency, 0, pitch);
        const o2 = k.osc('square');
        env(o2.frequency, 0, pitch, 1.007);
        const lfo = k.osc('sine', 32);
        const lfoDepth = k.gain(70);
        lfo.connect(lfoDepth);
        lfoDepth.connect(o1.detune);
        lfoDepth.connect(o2.detune);
        const g2 = k.gain(0.5);
        const lp = k.filter('lowpass', 7000, 4);
        env(lp.frequency, 0, [[0, 7000], [0.3, 900, 'exp']]);
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.003, 1], [0.05, 0.8], [0.38, 0.001, 'exp'], [0.39, 0]]);
        o1.connect(lp);
        o2.connect(g2).connect(lp);
        lp.connect(amp).connect(k.out);
        startStop([o1, o2, lfo], 0, 0.4);
      },
    },

    // ============================== Magic
    {
      id: 'sparkle', name: 'Magic Sparkle', category: 'Magic', dur: 1.5, stereo: true,
      build(k) {
        const notes = [2093, 2349.3, 2637, 3136, 3520, 4186, 4698.6, 5274]; // C-major pentatonic, high
        const count = 16;
        for (let i = 0; i < count; i++) {
          const t = 0.01 + i * 0.058 + k.rand(0, 0.025);
          const idx = Math.round((i / (count - 1)) * (notes.length - 1) + k.rand(-1.5, 1.5));
          const f = notes[Math.max(0, Math.min(notes.length - 1, idx))];
          const peak = k.rand(0.4, 0.75) * (1 - (i / count) * 0.45);
          const p = k.pan(k.rand(-0.85, 0.85));
          p.connect(k.out);
          tone(k, p, { freq: f, t, a: 0.002, d: k.rand(0.18, 0.4), peak });
          tone(k, p, { freq: f * 2.01, t, a: 0.001, d: 0.07, peak: peak * 0.3 });
        }
        const shimmer = k.noise(1.4);
        const sg = k.gain(0);
        env(sg.gain, 0, [[0, 0], [0.3, 0.08], [1.3, 0.0005, 'exp'], [1.35, 0]]);
        k.chain(shimmer, k.filter('highpass', 7000), sg, k.out);
        shimmer.start(0);
      },
    },
    {
      id: 'power-up', name: 'Power-Up', category: 'Magic', dur: 1.15,
      build(k) {
        // Classic rising arpeggio: fast steps through a major chord while the root climbs two octaves.
        const sq = k.osc('square');
        const tri = k.osc('triangle');
        const ratios = [1, 1.26, 1.5, 2];
        const span = 0.92;
        const step = 0.04;
        const steps = Math.ceil(span / step);
        for (let i = 0; i < steps; i++) {
          const t = i * step;
          const f = 220 * Math.pow(4, t / span) * ratios[i % 4];
          sq.frequency.setValueAtTime(f, t);
          tri.frequency.setValueAtTime(f, t);
        }
        const sqGain = k.gain(0.35);
        const lp = k.filter('lowpass', 5000);
        const amp = k.gain(0);
        env(amp.gain, 0, [[0, 0], [0.01, 0.7], [0.9, 0.85], [1.1, 0.001, 'exp'], [1.11, 0]]);
        sq.connect(sqGain).connect(lp);
        tri.connect(lp);
        lp.connect(amp).connect(k.out);
        startStop([sq, tri], 0, 1.11);
      },
    },
    {
      id: 'ting', name: 'Glass Ting', category: 'Magic', dur: 1.3,
      build(k) {
        const f0 = 2637; // E7
        tone(k, k.out, { freq: f0, a: 0.001, d: 1.1, peak: 0.8 });
        tone(k, k.out, { freq: f0 + 3.5, a: 0.001, d: 1.1, peak: 0.6 }); // slow shimmer beat
        tone(k, k.out, { freq: f0 * 2.71, a: 0.001, d: 0.4, peak: 0.3 });
        tone(k, k.out, { freq: f0 * 4.53, a: 0.001, d: 0.15, peak: 0.12 });
        const hp = k.filter('highpass', 6000);
        hp.connect(k.out);
        burst(k, hp, { a: 0.0005, d: 0.004, peak: 0.25 });
      },
    },

    // ============================== Music
    {
      id: 'jingle', name: 'Success Jingle', category: 'Music', dur: 1.4,
      build(k) {
        const lp = k.filter('lowpass', 5000);
        lp.connect(k.out);
        const notes = [[0, 523.25], [0.1, 659.25], [0.2, 783.99], [0.3, 1046.5]]; // C5 E5 G5 C6
        notes.forEach(([t, f], i) => {
          const d = i === notes.length - 1 ? 0.95 : 0.22;
          tone(k, lp, { type: 'triangle', freq: f, t, a: 0.004, d, peak: 0.7 });
          tone(k, lp, { type: 'square', freq: f, t, a: 0.004, d: d * 0.6, peak: 0.16 });
        });
        tone(k, lp, { type: 'triangle', freq: 1318.51, t: 0.3, a: 0.004, d: 0.9, peak: 0.35 }); // E6
        tone(k, lp, { type: 'triangle', freq: 1567.98, t: 0.3, a: 0.004, d: 0.9, peak: 0.3 }); // G6
      },
    },
    {
      id: 'drum-roll', name: 'Drum Roll', category: 'Music', dur: 2.5, stereo: true,
      build(k) {
        const buf = k.noiseBuffer(1);
        const sides = [k.pan(-0.25), k.pan(0.25)];
        for (const p of sides) p.connect(k.out);
        const rollEnd = 1.55;
        let t = 0.005;
        for (let i = 0; t < rollEnd; i++) {
          const vel = 0.4 + 0.5 * Math.pow(t / rollEnd, 1.4) + k.rand(-0.05, 0.05);
          snare(k, sides[i % 2], t, vel, buf);
          t += 1 / 26 + k.rand(-0.003, 0.003);
        }
        const hit = 1.62; // ...ta-daa!
        snare(k, k.out, hit, 0.9, buf);
        kick(k, k.out, hit, 0.6);
        cymbal(k, k.out, hit, 0.85, 0.7);
      },
    },
    {
      id: 'rimshot', name: 'Ba-Dum-Tss', category: 'Music', dur: 1.45, stereo: true,
      build(k) {
        const left = k.pan(-0.3);
        const right = k.pan(0.3);
        const high = k.pan(0.45);
        for (const p of [left, right, high]) p.connect(k.out);
        snare(k, k.out, 0, 0.8); // "ba"
        tom(k, left, 0, 210, 0.7);
        kick(k, k.out, 0.2, 0.8); // "dum"
        tom(k, right, 0.2, 130, 0.7);
        snare(k, k.out, 0.5, 0.45); // "tss"
        cymbal(k, high, 0.5, 0.85, 1);
      },
    },
    {
      id: 'sad-trombone', name: 'Sad Trombone', category: 'Music', dur: 2.5,
      build(k) {
        // "Wah wah wah waaah": four falling notes with a muted-brass filter sweep on each.
        const notes = [293.66, 277.18, 261.63, 246.94]; // D4 C#4 C4 B3
        const starts = [0, 0.45, 0.9, 1.35];
        const end = 2.42;
        const pitch = [[0, notes[0]]];
        const amp = [[0, 0]];
        const wah = [[0, 350]];
        notes.forEach((f, i) => {
          const s = starts[i];
          const last = i === notes.length - 1;
          const e = last ? end : starts[i + 1];
          if (i > 0) {
            pitch.push([s - 0.03, notes[i - 1]], [s + 0.03, f, 'exp']); // trombone slide
            wah.push([s, 350, 'exp']);
          }
          wah.push([s + 0.13, 1800, 'exp']);
          if (last) {
            pitch.push([end - 0.1, f * 0.97, 'exp']); // droop
            wah.push([end, 450, 'exp']);
            amp.push([s + 0.05, 1], [end - 0.25, 0.75], [end - 0.02, 0.001, 'exp'], [end, 0]);
          } else {
            wah.push([e - 0.02, 500, 'exp']);
            amp.push([s + 0.05, 1], [e - 0.08, 0.75], [e - 0.02, 0.12]);
          }
        });
        const oA = k.osc('sawtooth');
        const oB = k.osc('sawtooth');
        env(oA.frequency, 0, pitch);
        env(oB.frequency, 0, pitch);
        oB.detune.value = 8;
        const lfo = k.osc('sine', 5.5);
        const vib = k.gain(0); // vibrato (cents) blooms on the last note
        env(vib.gain, 0, [[0, 0], [1.6, 0], [1.95, 30], [2.4, 45]]);
        lfo.connect(vib);
        vib.connect(oA.detune);
        vib.connect(oB.detune);
        const lp = k.filter('lowpass', 350, 6);
        env(lp.frequency, 0, wah);
        const g = k.gain(0);
        env(g.gain, 0, amp);
        const mixB = k.gain(0.8);
        oA.connect(lp);
        oB.connect(mixB).connect(lp);
        k.chain(lp, g, k.out);
        startStop([oA, oB, lfo], 0, end);
      },
    },
  ];

  // ------------------------------------------------------ rendering

  /**
   * Trim trailing silence (< -60 dB, but keep at least MIN_SECONDS), fade both
   * ends so the clip can never click, then normalize the peak to TARGET_PEAK.
   */
  function finalize(buf) {
    const nCh = buf.numberOfChannels;
    const sr = buf.sampleRate;
    const data = [];
    let rawPeak = 0;
    for (let c = 0; c < nCh; c++) {
      const d = buf.getChannelData(c);
      data.push(d);
      for (let i = 0; i < d.length; i++) {
        const v = Math.abs(d[i]);
        if (v > rawPeak) rawPeak = v;
      }
    }
    if (!(rawPeak > 1e-6)) throw new Error('SFX.render: synthesis produced silence');

    const floor = rawPeak * 1e-3;
    let last = 0;
    for (const d of data) {
      for (let i = d.length - 1; i > last; i--) {
        if (Math.abs(d[i]) > floor) {
          last = i;
          break;
        }
      }
    }
    const tail = Math.round(0.012 * sr);
    const length = Math.min(buf.length, Math.max(last + tail, Math.round(MIN_SECONDS * sr)));
    const fadeIn = Math.min(8, length);
    const fadeOut = Math.min(tail, length);

    const chans = [];
    let peak = 0;
    for (const src of data) {
      const dst = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        let g = 1;
        if (i < fadeIn) g *= i / fadeIn;
        const fromEnd = length - 1 - i;
        if (fromEnd < fadeOut) g *= fromEnd / fadeOut;
        const v = src[i] * g;
        dst[i] = v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      chans.push(dst);
    }
    const scale = TARGET_PEAK / peak;
    const out = new AudioBuffer({ numberOfChannels: nCh, length, sampleRate: sr });
    chans.forEach((dst, c) => {
      for (let i = 0; i < length; i++) dst[i] *= scale;
      out.copyToChannel(dst, c);
    });
    return out;
  }

  function copyBuffer(buf) {
    const copy = new AudioBuffer({ numberOfChannels: buf.numberOfChannels, length: buf.length, sampleRate: buf.sampleRate });
    for (let c = 0; c < buf.numberOfChannels; c++) copy.copyToChannel(buf.getChannelData(c), c);
    return copy;
  }

  async function renderDef(def) {
    const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!Ctx) throw new Error('SFX.render: OfflineAudioContext is not supported in this browser');
    const ctx = new Ctx(def.stereo ? 2 : 1, Math.ceil(def.dur * SAMPLE_RATE), SAMPLE_RATE);
    def.build(makeKit(ctx, hashString(def.id)));
    return finalize(await ctx.startRendering());
  }

  const BY_ID = new Map(DEFS.map((d) => [d.id, d]));
  const cache = new Map(); // id -> Promise<AudioBuffer>

  /** Render a sound effect. Resolves to a new AudioBuffer; rejects for unknown ids. */
  async function render(id) {
    const def = BY_ID.get(id);
    if (!def) {
      throw new Error(`SFX.render: unknown sound id "${String(id)}". Known ids: ${DEFS.map((d) => d.id).join(', ')}`);
    }
    let job = cache.get(id);
    if (!job) {
      job = renderDef(def);
      cache.set(id, job);
      job.catch(() => cache.delete(id));
    }
    return copyBuffer(await job);
  }

  const list = Object.freeze(DEFS.map(({ id, name, category }) => Object.freeze({ id, name, category })));

  return Object.freeze({ list, categories: CATEGORIES, render });
})();
