'use strict';
/* ================================================================
   WorldSfx: tiny synthesized sound effects for the 3DVR World.
   No audio assets, no licences to track: every sound is a few
   oscillators and filtered noise through WebAudio, made on the fly.

   Thomas's rule (2026-12-08): sound effects are MUTED BY DEFAULT.
   The world starts silent; a listener turns sound on with the
   toggle, and the choice persists in localStorage under
   'world.sfx.v1' (the same device-local pattern the Preserve music
   deck uses). Ambience and effects alike stay off until then.

   Pages use it two ways, matching how this repo shares code:
   the World shell loads this file; the Preserve inlines an exact
   copy (its page ships with no external scripts by test). Keep the
   two copies in step when you change a sound.

   Sounds never block input: play() is fire-and-forget, everything
   is wrapped so an audio failure is silent, and nothing schedules
   until a real user gesture has happened (autoplay rules).
   ================================================================ */
(function () {
  if (window.WorldSfx) return;

  const KEY = 'world.sfx.v1';
  const settings = { on: false, vol: 0.8 };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p.on === 'boolean') settings.on = p.on;
      if (p && typeof p.vol === 'number') settings.vol = Math.min(1, Math.max(0, p.vol));
    }
  } catch (e) { /* private mode: stay muted, toggle still works for the visit */ }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }

  let ctx = null;          // AudioContext, created lazily after a gesture
  let master = null;       // master gain for one-shot effects
  let gestured = false;    // a pointer/key gesture has happened on this page
  let noiseBuf = null;     // one shared white-noise buffer, reused by every noise sound
  const lastPlay = {};     // per-sound throttle stamps (ms)
  const toggles = [];      // bound toggle buttons to refresh on change

  function ensureCtx() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return ctx; }
    if (!gestured) return null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = settings.vol * 0.9;
      master.connect(ctx.destination);
    } catch (e) { ctx = null; }
    return ctx;
  }
  addEventListener('pointerdown', () => { gestured = true; if (settings.on) { ensureCtx(); startAmbienceIfWanted(); } }, true);
  addEventListener('keydown', () => { gestured = true; if (settings.on) { ensureCtx(); startAmbienceIfWanted(); } }, true);

  function noiseBuffer() {
    if (noiseBuf) return noiseBuf;
    const len = Math.floor(ctx.sampleRate * 1.2);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return noiseBuf;
  }

  /* One oscillator note: freq glides f0 -> f1 over dur, gain env
     quick attack, smooth decay. detune wobble optional. */
  function tone(o) {
    const t = ctx.currentTime + (o.at || 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(20, o.f0), t);
    if (o.f1 && o.f1 !== o.f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + o.dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + o.dur + 0.05);
  }
  /* One filtered noise burst: the thuds, whooshes and footsteps. */
  function noise(o) {
    const t = ctx.currentTime + (o.at || 0);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer();
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.ftype || 'bandpass';
    f.frequency.setValueAtTime(o.f0, t);
    if (o.f1 && o.f1 !== o.f0) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.f1), t + o.dur);
    f.Q.value = o.q || 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t, Math.random() * 0.5); src.stop(t + o.dur + 0.05);
  }

  const SOUNDS = {
    /* menus: paired with keyboard focus + activation */
    move:   () => tone({ f0: 540, f1: 680, dur: 0.05, gain: 0.10 }),
    select: () => { tone({ f0: 660, dur: 0.07, gain: 0.13 }); tone({ f0: 880, dur: 0.10, gain: 0.13, at: 0.06 }); },
    back:   () => tone({ f0: 520, f1: 380, dur: 0.09, gain: 0.11 }),
    /* movement */
    jump:   () => tone({ f0: 280, f1: 640, dur: 0.16, gain: 0.16 }),
    doubleJump: () => { tone({ f0: 430, f1: 940, dur: 0.15, gain: 0.15 }); tone({ f0: 1240, dur: 0.08, gain: 0.06, at: 0.05 }); },
    land:   () => { noise({ ftype: 'lowpass', f0: 320, dur: 0.09, gain: 0.22 }); tone({ f0: 130, f1: 62, dur: 0.09, gain: 0.16 }); },
    takeoff: () => { noise({ f0: 420, f1: 1900, dur: 0.34, gain: 0.10, q: 1.4 }); tone({ f0: 300, f1: 780, dur: 0.30, gain: 0.07 }); },
    stall:  () => { tone({ type: 'triangle', f0: 520, f1: 170, dur: 0.28, gain: 0.13 }); tone({ type: 'triangle', f0: 390, f1: 150, dur: 0.28, gain: 0.07, at: 0.03 }); },
    step:   () => noise({ f0: 850 + Math.random() * 250, dur: 0.035, gain: 0.045, q: 0.7 }),
    bounce: () => tone({ f0: 190, f1: 660, dur: 0.18, gain: 0.18 }),
    /* play */
    bonk:   () => { tone({ type: 'square', f0: 220, f1: 105, dur: 0.08, gain: 0.14 }); noise({ f0: 1400, dur: 0.04, gain: 0.08 }); },
    bop:    () => tone({ type: 'square', f0: 340, f1: 170, dur: 0.07, gain: 0.13 }),
    thwip:  () => noise({ f0: 1900, f1: 620, dur: 0.12, gain: 0.10, q: 1.2 }),
    pickup: () => { tone({ f0: 740, dur: 0.06, gain: 0.12 }); tone({ f0: 1180, dur: 0.09, gain: 0.12, at: 0.05 }); },
    drop:   () => { tone({ f0: 620, dur: 0.06, gain: 0.10 }); tone({ f0: 930, dur: 0.09, gain: 0.10, at: 0.05 }); },
    ring:   () => { tone({ f0: 1240, dur: 0.30, gain: 0.10 }); tone({ f0: 1860, dur: 0.22, gain: 0.05 }); },
    gate:   () => { tone({ type: 'triangle', f0: 523, dur: 0.09, gain: 0.11 }); tone({ type: 'triangle', f0: 659, dur: 0.09, gain: 0.11, at: 0.07 }); tone({ type: 'triangle', f0: 784, dur: 0.14, gain: 0.11, at: 0.14 }); },
    ouch:   () => tone({ type: 'sawtooth', f0: 165, f1: 92, dur: 0.15, gain: 0.09 }),
    respawn: () => tone({ f0: 392, f1: 523, dur: 0.16, gain: 0.09 })
  };
  const THROTTLE = { step: 80, move: 45 };

  function play(name) {
    if (!settings.on) return;
    const fn = SOUNDS[name];
    if (!fn) return;
    const now = performance.now();
    const min = THROTTLE[name] || 0;
    if (min && lastPlay[name] && now - lastPlay[name] < min) return;
    lastPlay[name] = now;
    if (!ensureCtx() || !ctx || ctx.state !== 'running') return;
    try { fn(); } catch (e) { /* a sound must never break the game */ }
  }

  /* ---------- ambience: soft wind + occasional birds ----------
     Runs only while sound is on, this page wants it, and the tab is
     visible. Built from the same noise buffer; gains stay whisper
     low so it sits under the music deck, never over it. */
  let ambWanted = false;
  let amb = null; // { gain, windSrc, lfo, birdTimer }
  function startAmbienceIfWanted() {
    if (!ambWanted || !settings.on || document.hidden) return;
    if (!ensureCtx() || !ctx || ctx.state !== 'running' || amb) return;
    try {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 1.2);
      g.connect(ctx.destination);
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(); src.loop = true;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 380;
      const windGain = ctx.createGain(); windGain.gain.value = 0.035;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
      const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 0.016;
      lfo.connect(lfoAmt); lfoAmt.connect(windGain.gain);
      src.connect(lp); lp.connect(windGain); windGain.connect(g);
      src.start(); lfo.start();
      const chirp = () => {
        if (!amb) return;
        if (Math.random() < 0.65) {
          const base = 2300 + Math.random() * 700;
          tone({ f0: base, f1: base * 1.3, dur: 0.09, gain: 0.018 });
          tone({ f0: base * 1.1, f1: base * 0.9, dur: 0.11, gain: 0.014, at: 0.13 });
        }
        amb.birdTimer = setTimeout(chirp, 2600 + Math.random() * 5200);
      };
      amb = { gain: g, windSrc: src, lfo, birdTimer: setTimeout(chirp, 1800) };
      /* bird chirps go through master; route their low gain via vol */
    } catch (e) { amb = null; }
  }
  function stopAmbience() {
    if (!amb) return;
    const a = amb; amb = null;
    clearTimeout(a.birdTimer);
    try {
      a.gain.gain.cancelScheduledValues(ctx.currentTime);
      a.gain.gain.setValueAtTime(a.gain.gain.value, ctx.currentTime);
      a.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.4);
      setTimeout(() => { try { a.windSrc.stop(); a.lfo.stop(); a.gain.disconnect(); } catch (e) {} }, 500);
    } catch (e) { /* already gone */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopAmbience(); else startAmbienceIfWanted();
  });

  /* ---------- the toggle ----------
     Off by default; the button is an enable-sound switch, not a
     mute: 🔇 Sound off / 🔊 Sound on, aria-pressed carries state. */
  function refreshToggles() {
    for (const b of toggles) {
      b.textContent = settings.on ? '🔊' : '🔇';
      b.setAttribute('aria-pressed', settings.on ? 'true' : 'false');
      b.title = settings.on ? 'Sound effects on — tap to silence' : 'Sound effects off — tap to enable';
    }
  }
  function setEnabled(on) {
    settings.on = !!on;
    persist();
    refreshToggles();
    if (settings.on) { gestured = true; ensureCtx(); play('select'); startAmbienceIfWanted(); }
    else stopAmbience();
  }
  function bindToggle(btn) {
    if (!btn || toggles.includes(btn)) return;
    toggles.push(btn);
    btn.addEventListener('click', () => setEnabled(!settings.on));
    refreshToggles();
  }

  /* Another tab or frame flipped the switch: follow along. */
  addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    try {
      const p = JSON.parse(e.newValue || '{}');
      if (typeof p.on === 'boolean') settings.on = p.on;
      if (typeof p.vol === 'number') settings.vol = Math.min(1, Math.max(0, p.vol));
    } catch (err) { return; }
    if (master) master.gain.value = settings.vol * 0.9;
    refreshToggles();
    if (settings.on) startAmbienceIfWanted(); else stopAmbience();
  });

  window.WorldSfx = {
    storageKey: KEY,
    play,
    enabled: () => settings.on,
    setEnabled,
    toggle: () => setEnabled(!settings.on),
    volume: () => settings.vol,
    setVolume: (v) => { settings.vol = Math.min(1, Math.max(0, Number(v) || 0)); persist(); if (master) master.gain.value = settings.vol * 0.9; },
    setAmbience: (on) => { ambWanted = !!on; if (ambWanted) startAmbienceIfWanted(); else stopAmbience(); },
    bindToggle
  };
})();
