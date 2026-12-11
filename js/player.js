'use strict';
/* Playback of the animation (with sound), honouring frame rate and held frames. */
const Player = {
  playing: false, loop: true, raf: 0, opts: null,

  toggle() { if (this.playing) this.stop(); else this.play(); },
  play(opts = {}) {
    if (!Doc.p || this.playing) return;
    Timeline.cancelGlide();
    if (Selection.floating) Selection.commit();
    Tools.cancelActive();
    this.opts = opts;
    const starts = Timeline.starts, lastFrame = Doc.p.frames.length - 1;
    this.startUnit = Timeline.playheadUnit;
    const atLastFrameStart = lastFrame > 0 && this.startUnit === starts[lastFrame] && !opts.fromHere;
    if (this.startUnit >= starts[lastFrame + 1] || atLastFrameStart) this.startUnit = 0;
    this.playing = true;
    Timeline.seekUnit(this.startUnit);
    this.t0 = performance.now();
    if (!opts.mute) AudioEngine.play(this.startUnit / Doc.p.fps);
    Bus.emit('play', true);
    Stage.dirty();
    let lastTick = 0;
    const tick = () => {
      if (!this.playing) return;
      // a slow device: leave room between pictures so a tap (pause, back) always gets through
      const now = performance.now(), slow = lastTick && now - lastTick > 140;
      lastTick = now;
      const p = Doc.p, sec = (performance.now() - this.t0) / 1000;
      let u = this.startUnit + sec * p.fps;
      const total = Timeline.starts[Timeline.starts.length - 1];
      if (u >= total) {
        const loop = opts.loop == null ? this.loop : opts.loop;
        if (!loop) { Timeline.seekUnit(total); this.stop(); if (opts.onEnd) opts.onEnd(); return; }
        // A backgrounded tab may resume several loops later.
        u %= total;
        this.startUnit = 0;
        this.t0 = performance.now() - (u / p.fps) * 1000;
        if (!opts.mute) AudioEngine.play(u / p.fps);
      }
      Timeline.seekUnit(u);
      if (slow) setTimeout(() => { if (this.playing) this.raf = requestAnimationFrame(tick); }, 60);
      else this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  },
  stop() {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    AudioEngine.stop();
    Bus.emit('play', false);
    Stage.dirty();
  },
};
