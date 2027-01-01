/* MTGSME Play: themed sound effects for the table (host) screen only. Phones never load this file.
 * Most sounds are real recordings (docs/sounds/, all CC0, sources in docs/sounds/SOURCES.md), loaded after the
 * first tap. Until a recording has loaded, or if it can't load, the sound made on the spot with Web Audio plays.
 * A counter's sound plays when it goes up, or when a flag (Monarch, Initiative, City's blessing) is gained,
 * whether the tap came from the table or from a phone remote.
 * Browsers only allow sound after someone has tapped the page, so the table unlocks it on the first tap. */
(function () {
  "use strict";
  let ctx = null, out = null, awake = false;   // awake: Play wants sound now (cleared by sleep)
  const last = {};   // counter -> when its sound last started, so a held + doesn't pile sounds up

  function ac() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    out = ctx.createGain(); out.gain.value = 0.55;
    out.connect(comp); comp.connect(ctx.destination);
    return ctx;
  }
  // Called on every tap on the table page; the first one lets the browser play sound from then on.
  // A restart that finishes after sleep() was called lets the audio go again.
  const resume = () => ctx.resume().then(() => { if (!awake) ctx.suspend().catch(() => {}); });
  function unlock() {
    const c = ac(); if (!c) return Promise.resolve();
    awake = true; loadAll();
    if (c.state === "running") return Promise.resolve();
    return resume().catch(() => {});
  }
  const ready = () => ctx && ctx.state === "running";
  // Lets the device's audio go when Play closes or sounds are turned off.
  function sleep() { awake = false; if (ctx && ctx.state === "running") ctx.suspend().catch(() => {}); }
  // After a sleep or a call, tries to start again; only works where the browser allows it without a tap.
  function wake() { if (ctx && awake && ctx.state !== "running" && ctx.state !== "closed") resume().catch(() => {}); }

  // ---------- recordings ----------
  const FILES = ["monarch", "initiative", "blessing", "poison", "tick", "energy", "exp", "treasure", "tax", "fart", "boo", "shush"];
  const VER = "46.1", bufs = {}; let loading = false;
  function loadAll() {
    if (loading || !ctx || !window.fetch) return; loading = true;
    FILES.forEach((n) => {
      fetch(new URL("sounds/" + n + ".mp3?v=" + VER, document.baseURI)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
        .then((a) => new Promise((ok, no) => ctx.decodeAudioData(a, ok, no))).then((b) => { bufs[n] = b; }).catch(() => {});
    });
  }
  // Plays a recording at t; rate changes its speed and pitch. Returns false when it isn't loaded yet.
  function smp(n, t, rate, gain) {
    const b = bufs[n]; if (!b) return false;
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = b; s.playbackRate.value = rate || 1; g.gain.value = gain == null ? 1 : gain;
    s.connect(g); g.connect(out); s.start(t);
    return true;
  }

  // ---------- building blocks ----------
  // A gain envelope: silent, up to peak in a, then down to nothing by the end.
  function env(t0, a, dur, peak, to) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    g.connect(to || out);
    return g;
  }
  function osc(type, f, t0, dur, to) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t0);
    o.connect(to); o.start(t0); o.stop(t0 + dur + 0.05);
    return o;
  }
  let noiseBuf = null;
  function noise(t0, dur, to) {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    s.connect(to); s.start(t0, Math.random() * 0.5); s.stop(t0 + dur + 0.05);
    return s;
  }
  function filter(type, f, q, to) {
    const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q) b.Q.value = q;
    b.connect(to || out);
    return b;
  }
  const hz = (n) => 440 * Math.pow(2, (n - 69) / 12);   // MIDI note number to pitch

  // A brass note: two slightly detuned saws through a filter that opens as the note speaks, with vibrato on long notes.
  function brass(n, t0, dur, peak) {
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 2;
    lp.frequency.setValueAtTime(700, t0);
    lp.frequency.linearRampToValueAtTime(3200, t0 + 0.06);
    lp.frequency.linearRampToValueAtTime(2200, t0 + dur);
    lp.connect(env(t0, 0.035, dur, peak || 0.22));
    [-6, 6].forEach((cents) => {
      const o = osc("sawtooth", hz(n), t0, dur, lp); o.detune.value = cents;
      if (dur > 0.4) {
        const v = ctx.createOscillator(), vg = ctx.createGain();
        v.frequency.value = 5.5; vg.gain.value = 8; v.connect(vg); vg.connect(o.detune);
        v.start(t0 + 0.2); v.stop(t0 + dur);
      }
    });
  }
  // A bell: a few inharmonic partials that ring out.
  function bell(n, t0, dur, peak) {
    [[1, 1], [2.76, 0.45], [5.4, 0.25], [8.93, 0.12]].forEach(([m, a]) => {
      osc("sine", hz(n) * m, t0, dur / m, env(t0, 0.005, dur / m, (peak || 0.25) * a));
    });
  }

  // ---------- the sounds ----------
  const SYNTH = {
    // Monarch: a short royal trumpet fanfare
    monarch(t) {
      [[67, 0, 0.13], [67, 0.15, 0.13], [67, 0.3, 0.13], [72, 0.45, 0.75]].forEach(([n, at, d]) => brass(n, t + at, d));
      [[64, 0.45, 0.75], [60, 0.45, 0.75]].forEach(([n, at, d]) => brass(n, t + at, d, 0.12));
    },
    // Initiative: two war drum hits, then a horn call into the dungeon
    initiative(t) {
      [0, 0.22].forEach((at) => {
        const o = osc("sine", 110, t + at, 0.45, env(t + at, 0.005, 0.45, 0.6));
        o.frequency.exponentialRampToValueAtTime(45, t + at + 0.4);
        noise(t + at, 0.08, filter("lowpass", 900, 0, env(t + at, 0.002, 0.08, 0.25)));
      });
      brass(62, t + 0.5, 0.25); brass(69, t + 0.78, 0.6);
    },
    // City's blessing: church bells
    blessing(t) { bell(76, t, 2.2); bell(83, t + 0.35, 2.4, 0.2); bell(88, t + 0.7, 2.6, 0.15); },
    // Poison: a cauldron bubbling
    poison(t) {
      noise(t, 1.4, filter("lowpass", 220, 0, env(t, 0.2, 1.4, 0.18)));
      for (let i = 0; i < 14; i++) {
        const at = t + Math.random() * 1.2, f = 180 + Math.random() * 380, d = 0.05 + Math.random() * 0.07;
        const o = osc("sine", f, at, d, env(at, 0.004, d, 0.18 + Math.random() * 0.15));
        o.frequency.exponentialRampToValueAtTime(f * (2 + Math.random()), at + d);
      }
    },
    // Rad: a Geiger counter ticking faster and faster
    rad(t) {
      let at = t;
      for (let i = 0; i < 26 && at < t + 1.3; i++) {
        noise(at, 0.004, filter("highpass", 2500, 0, env(at, 0.0005, 0.004, 0.7)));
        at += Math.max(0.015, (0.16 - i * 0.006) * (0.4 + Math.random()));
      }
    },
    // Energy: an electric zap
    energy(t) {
      [0, 0.13].forEach((at, i) => {
        const o = osc("sawtooth", 90, t + at, 0.18, filter("bandpass", 1400, 0.8, env(t + at, 0.005, 0.18, 0.35 - i * 0.1)));
        o.frequency.exponentialRampToValueAtTime(2600, t + at + 0.16);
        noise(t + at, 0.1, filter("bandpass", 4000, 1.5, env(t + at, 0.002, 0.1, 0.25)));
      });
    },
    // Experience: a rising magical sparkle
    exp(t) {
      [84, 88, 91, 96, 100].forEach((n, i) => {
        osc("triangle", hz(n), t + i * 0.06, 0.5, env(t + i * 0.06, 0.005, 0.5, 0.18));
        osc("sine", hz(n) * 2, t + i * 0.06 + 0.25, 0.4, env(t + i * 0.06 + 0.25, 0.005, 0.4, 0.05));   // a faint echo
      });
    },
    // Treasure: coins, ka-ching
    treasure(t) {
      [[83, 0], [88, 0.09]].forEach(([n, at]) => {
        osc("square", hz(n), t + at, 0.6, filter("highpass", 1500, 0, env(t + at, 0.002, 0.6, 0.12)));
        osc("sine", hz(n) * 2.4, t + at, 0.35, env(t + at, 0.002, 0.35, 0.08));
      });
    },
    // Commander tax: coins dropping into the toll box
    tax(t) {
      osc("sine", 140, t, 0.2, env(t, 0.004, 0.2, 0.3)).frequency.exponentialRampToValueAtTime(70, t + 0.18);
      for (let i = 0; i < 5; i++) {
        const at = t + 0.08 + i * (0.07 + Math.random() * 0.05), n = 90 - i * 2 + Math.round(Math.random() * 3);
        osc("sine", hz(n), at, 0.18, env(at, 0.002, 0.18, 0.12));
        osc("sine", hz(n) * 2.7, at, 0.1, env(at, 0.002, 0.1, 0.05));
      }
    },
    // Reactions from the phones. A fart: a low buzzy tone that wobbles and sputters out.
    fart(t) {
      const d = 0.75 + Math.random() * 0.3, lp = filter("lowpass", 520, 4, env(t, 0.02, d, 0.5));
      const am = ctx.createGain(); am.gain.value = 0.6; am.connect(lp);
      const flap = ctx.createOscillator(), fg = ctx.createGain();   // the flapping
      flap.frequency.setValueAtTime(22, t); flap.frequency.linearRampToValueAtTime(11, t + d);
      fg.gain.value = 0.45; flap.connect(fg); fg.connect(am.gain); flap.start(t); flap.stop(t + d + 0.05);
      const o = osc("sawtooth", 95, t, d, am);
      o.frequency.setValueAtTime(95, t); o.frequency.linearRampToValueAtTime(120, t + d * 0.3); o.frequency.exponentialRampToValueAtTime(58, t + d);
      noise(t, d, filter("bandpass", 300, 1.2, env(t, 0.02, d, 0.22)));
    },
    // A boo: a small crowd going "booo", sliding down.
    boo(t) {
      const d = 1.5;
      [[52, -14], [55, 9], [57, -6], [59, 12], [62, 0]].forEach(([n, cents], i) => {
        const at = t + i * 0.04, v = env(at, 0.12, d, 0.11);
        const f1 = filter("bandpass", 380, 4, v), f2 = filter("bandpass", 820, 6, v);   // an "oo" sound
        [f1, f2].forEach((f) => {
          const o = osc("sawtooth", hz(n), at, d, f); o.detune.value = cents;
          o.frequency.setValueAtTime(hz(n), at + 0.35); o.frequency.exponentialRampToValueAtTime(hz(n) * 0.8, at + d);
        });
      });
      noise(t, d, filter("bandpass", 600, 0.8, env(t, 0.2, d, 0.05)));
    },
    // A shush: a long "shhh", for a deal made at the table.
    shush(t) {
      const d = 1.3;
      noise(t, d, filter("bandpass", 3000, 1.3, env(t, 0.08, d, 0.5)));
      noise(t, d, filter("bandpass", 5200, 2.5, env(t, 0.08, d, 0.18)));
    },
  };

  // The recordings, each falling back to its made-on-the-spot sound.
  const REAL = {
    monarch: (t) => smp("monarch", t),                       // a brass fanfare
    initiative: (t) => smp("initiative", t),                 // a big war drum
    blessing: (t) => smp("blessing", t, 0.5) && (smp("blessing", t + 0.45, 0.63, 0.7), smp("blessing", t + 0.9, 0.75, 0.55), true),   // one real bell, rung at three sizes
    poison: (t) => smp("poison", t),                         // a pot bubbling
    rad: (t) => {                                            // a real click, at a Geiger counter's random pace, faster and faster
      if (!bufs.tick) return false;
      for (let at = t, i = 0; at < t + 1.5 && i < 60; i++) {
        smp("tick", at, 0.85 + Math.random() * 0.35, 0.5 + Math.random() * 0.5);
        const mean = Math.max(0.018, 0.16 - (at - t) * 0.11);
        at += -Math.log(1 - Math.random()) * mean + 0.004;
      }
      return true;
    },
    energy: (t) => smp("energy", t) && (smp("energy", t + 0.13, 1.15, 0.7), true),
    exp: (t) => smp("exp", t),                               // a magic shimmer
    treasure: (t) => smp("treasure", t),                     // a cash register, ka-ching
    tax: (t) => smp("tax", t),                               // a coin dropping
    fart: (t) => smp("fart", t),
    boo: (t) => smp("boo", t),
    shush: (t) => smp("shush", t),                           // a long "shhh" (made for the app from shaped noise)
  };
  const SOUNDS = {};
  Object.keys(SYNTH).forEach((k) => { SOUNDS[k] = (t) => { if (!(REAL[k] && REAL[k](t))) SYNTH[k](t); }; });

  // Plays a counter's sound. Returns false if sound isn't unlocked yet or the counter has none.
  // force: a preview from the menu, which always plays. who: the player, so two players' gains both sound.
  function play(k, force, who) {
    if (!SOUNDS[k] || !ctx) return false;
    const now = Date.now(), key = k + ":" + (who == null ? "" : who);
    if (!force && last[key] && now - last[key] < 400) return false;   // a held + repeats faster than the sound
    last[key] = now;
    const go = () => { try { SOUNDS[k](ctx.currentTime + 0.02); } catch (e) { /* a sound that fails stays quiet */ } };
    if (ready()) { go(); return true; }
    // woken from a sleep: try to start again, and play only if that happens straight away, so sounds never pile up
    if (ctx.state === "closed" || !awake) return false;
    resume().then(() => { if (Date.now() - now < 800 && ready()) go(); }).catch(() => {});
    return false;
  }
  // For the sound preview page: plays the made-on-the-spot version, or the recording, of one sound.
  function preview(k, which) {
    if (!ctx || !SYNTH[k]) return false; const t = ctx.currentTime + 0.02;
    if (which === "synth") SYNTH[k](t); else if (!(REAL[k] && REAL[k](t))) return false;
    return true;
  }
  window.MTGPlaySounds = { play, unlock, ready, sleep, wake, has: (k) => !!SOUNDS[k], preview, loaded: (n) => !!bufs[n] };
})();
