/* ==========================================================================
   LOW SUN 3.0 — procedural WebAudio: synthwave soundtrack + arcade SFX
   No audio files: every note is generated in the browser.
   ========================================================================== */

const NOTE = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const STORAGE_KEY = 'lowsun30.muted.v1';

// One bar per chord, D minor / F major colour. Each bar = 16 sixteenth steps.
const CHORDS = [
  { root: 38, tones: [50, 53, 57, 60] }, // Dm7
  { root: 34, tones: [46, 50, 53, 57] }, // Bbmaj7
  { root: 41, tones: [53, 57, 60, 64] }, // Fmaj7
  { root: 36, tones: [48, 52, 55, 59] }, // Cmaj7
];
const BASS_PATTERN = { 0: 0, 3: 0, 6: 12, 8: 0, 11: 7, 14: 12 };
const ARP_PATTERN = [0, 2, 1, 3, 2, 1, 3, 2, 0, 2, 1, 3, 2, 3, 1, 2];
const BPM = 96;
const STEP_DUR = 60 / BPM / 4;
const LOOKAHEAD = 0.14;

export class AudioSystem {
  constructor() {
    let muted = false;
    try { muted = localStorage.getItem(STORAGE_KEY) === '1'; } catch { /* storage unavailable */ }
    this.enabled = !muted;
    this.ctx = null;
    this.master = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.arpBus = null;
    this.delay = null;
    this.noiseBuffer = null;
    this.timer = null;
    this.step = 0;
    this.nextStepTime = 0;
    this.scene = 'menu';
    this.energy = 0;
    this.paused = false;
  }

  /* ---------------------------------------------------------------- graph */

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.66;
    this.master = master;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 22;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.006;
    comp.release.value = 0.22;
    master.connect(comp);
    comp.connect(ctx.destination);

    const music = ctx.createGain();
    music.gain.value = 0.62;
    music.connect(master);
    this.musicBus = music;

    const sfx = ctx.createGain();
    sfx.gain.value = 0.95;
    sfx.connect(master);
    this.sfxBus = sfx;

    // Shared ping-pong-ish delay for arpeggios
    const delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.34;
    const fb = ctx.createGain();
    fb.gain.value = 0.3;
    const dFilter = ctx.createBiquadFilter();
    dFilter.type = 'lowpass';
    dFilter.frequency.value = 1700;
    const wet = ctx.createGain();
    wet.gain.value = 0.42;
    delay.connect(dFilter);
    dFilter.connect(fb);
    fb.connect(delay);
    dFilter.connect(wet);
    wet.connect(music);
    this.delay = delay;

    const arp = ctx.createGain();
    arp.gain.value = 0.9;
    arp.connect(music);
    arp.connect(delay);
    this.arpBus = arp;

    // 1 second of white noise, reused by hats / claps / impacts
    const len = Math.floor(ctx.sampleRate * 1.0);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;
  }

  /* ------------------------------------------------------------- lifecycle */

  ensure() {
    if (!this.enabled) return null;
    if (!this.ctx) this.init();
    if (!this.ctx) return null;
    if (this.ctx.state === 'suspended' && !this.paused) this.ctx.resume().catch(() => {});
    if (!this.timer && !this.paused) this.startScheduler();
    return this.ctx;
  }

  setScene(scene) {
    this.scene = scene;
    if (this.ctx && this.enabled && !this.paused) this.startScheduler();
  }

  setEnergy(level) {
    this.energy = Math.max(0, Math.min(1, level));
  }

  setPaused(paused) {
    this.paused = paused;
    if (!this.ctx) return;
    if (paused) {
      this.stopScheduler();
      if (this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
    } else if (this.enabled) {
      this.ctx.resume().then(() => {
        if (this.enabled && !this.paused) {
          this.nextStepTime = this.ctx.currentTime + 0.06;
          this.startScheduler();
        }
      }).catch(() => {});
    }
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    try { localStorage.setItem(STORAGE_KEY, enabled ? '0' : '1'); } catch { /* ignore */ }
    if (enabled) {
      this.ensure();
    } else {
      this.stopScheduler();
      if (this.ctx) {
        this.master.gain.cancelScheduledValues(this.ctx.currentTime);
        this.master.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.02);
      }
    }
  }

  startScheduler() {
    if (this.timer || !this.ctx || !this.enabled || this.paused) return;
    if (this.ctx.state !== 'running') return;
    this.nextStepTime = Math.max(this.nextStepTime, this.ctx.currentTime + 0.06);
    if (this.nextStepTime > this.ctx.currentTime + 0.5) this.nextStepTime = this.ctx.currentTime + 0.06;
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
  }

  stopScheduler() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  schedule() {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || this.paused) return;
    if (ctx.state !== 'running') return;
    if (this.nextStepTime < ctx.currentTime - 0.25) this.nextStepTime = ctx.currentTime + 0.06;
    while (this.nextStepTime < ctx.currentTime + LOOKAHEAD) {
      this.scheduleStep(this.step, this.nextStepTime);
      this.step += 1;
      this.nextStepTime += STEP_DUR;
    }
  }

  /* ----------------------------------------------------------- music parts */

  scheduleStep(step, t) {
    const bar = Math.floor(step / 16) % 4;
    const s = ((step % 16) + 16) % 16;
    const chord = CHORDS[bar];
    const inGame = this.scene === 'game';
    const hot = this.energy > 0.5;

    if (s === 0) {
      this.pad(t, chord.tones, 2.95, 0.66);
      if (inGame) this.riser(t, 0.035);
    }

    // Bass pulse
    const bassOff = BASS_PATTERN[s];
    if (bassOff !== undefined) {
      this.bass(t, chord.root + bassOff, bassOff === 0 && (s === 0 || s === 8) ? 0.26 : 0.2, inGame ? 1 : 0.82);
    }

    // Arpeggio — always running, a little brighter in game
    const arpNote = chord.tones[ARP_PATTERN[s]] + 12;
    const arpGain = inGame ? 0.052 : 0.043;
    this.pluck(t, arpNote, arpGain, 0.3, 'triangle');
    if (s % 4 === 2) this.pluck(t, arpNote + 12, arpGain * 0.42, 0.22, 'sine');
    if (hot && s % 2 === 1) this.pluck(t, arpNote + 12, arpGain * 0.5, 0.18, 'triangle');

    // Drums
    if (inGame) {
      if (s % 4 === 0) this.kick(t, hot ? 0.46 : 0.4);
      if (s % 2 === 0) this.hat(t, 0.04, 0.045);
      else if (hot) this.hat(t, 0.022, 0.03);
      if (s === 4 || s === 12) this.snare(t, 0.13);
      if (hot && s === 15) this.kick(t, 0.22);
    } else {
      if (s === 0 || s === 8) this.kick(t, 0.24);
      if (s === 2 || s === 6 || s === 10 || s === 14) this.hat(t, 0.022, 0.04);
    }
  }

  pad(t, tones, dur, gain) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(620, t);
    filter.frequency.linearRampToValueAtTime(1150, t + 1.2);
    filter.frequency.linearRampToValueAtTime(720, t + dur);
    filter.Q.value = 0.6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.65);
    env.gain.setValueAtTime(gain, t + Math.max(0.7, dur - 0.85));
    env.gain.linearRampToValueAtTime(0.0001, t + dur + 0.3);
    filter.connect(env);
    env.connect(this.musicBus);
    for (const tone of tones) {
      for (const det of [-7, 7]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = NOTE(tone);
        o.detune.value = det;
        const g = ctx.createGain();
        g.gain.value = 0.032;
        o.connect(g);
        g.connect(filter);
        o.start(t);
        o.stop(t + dur + 0.35);
      }
    }
  }

  bass(t, midi, dur, vel) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 2.2;
    filter.frequency.setValueAtTime(460, t);
    filter.frequency.exponentialRampToValueAtTime(150, t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(0.2 * vel, t + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = NOTE(midi);
    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = NOTE(midi);
    const subG = ctx.createGain();
    subG.gain.value = 0.7;
    saw.connect(filter);
    sub.connect(subG);
    subG.connect(filter);
    filter.connect(env);
    env.connect(this.musicBus);
    saw.start(t);
    sub.start(t);
    saw.stop(t + dur + 0.04);
    sub.stop(t + dur + 0.04);
  }

  pluck(t, midi, gain, dur, type) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = NOTE(midi);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(env);
    env.connect(this.arpBus);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  kick(t, gain) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(128, t);
    o.frequency.exponentialRampToValueAtTime(43, t + 0.15);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(gain, t + 0.005);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    o.connect(env);
    env.connect(this.musicBus);
    o.start(t);
    o.stop(t + 0.27);
  }

  noise(t, dur, gain, filterType, freq, q, dest, endFreq, attack = 0.002) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, t);
    if (endFreq) filter.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t + dur);
    filter.Q.value = q;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter);
    filter.connect(env);
    env.connect(dest);
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }

  hat(t, gain, dur) {
    this.noise(t, dur, gain, 'highpass', 7600, 0.7, this.musicBus, null, 0.001);
  }

  snare(t, gain) {
    this.noise(t, 0.15, gain, 'bandpass', 1650, 0.75, this.musicBus);
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(210, t);
    o.frequency.exponentialRampToValueAtTime(130, t + 0.08);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(gain * 0.55, t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    o.connect(env);
    env.connect(this.musicBus);
    o.start(t);
    o.stop(t + 0.12);
  }

  riser(t, gain) {
    this.noise(t, 0.55, gain, 'bandpass', 3000, 0.6, this.musicBus, 7000, 0.25);
  }

  /* ------------------------------------------------------------------ SFX */

  blip(t, freq, dur, type, gain, endFreq, dest, attack = 0.004) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(env);
    env.connect(dest || this.sfxBus);
    o.start(t);
    o.stop(t + dur + 0.04);
  }

  sfx(name, param = 0) {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime + 0.004;
    const out = this.sfxBus;

    switch (name) {
      case 'ui':
        this.blip(t, 680, 0.07, 'sine', 0.07, 880, out);
        break;
      case 'collect': {
        const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28];
        const idx = Math.max(0, Math.min(scale.length - 1, Math.floor(param || 0)));
        const f = 523.25 * Math.pow(2, scale[idx] / 12);
        this.blip(t, f, 0.15, 'triangle', 0.095, null, out);
        this.blip(t, f * 2, 0.09, 'sine', 0.035, null, out);
        break;
      }
      case 'jump':
        this.blip(t, 230, 0.2, 'triangle', 0.12, 620, out, 0.01);
        this.noise(t, 0.16, 0.045, 'highpass', 2200, 0.5, out, 5200, 0.02);
        break;
      case 'land':
        this.blip(t, 135, 0.11, 'sine', 0.1, 62, out, 0.003);
        this.noise(t, 0.08, 0.035, 'lowpass', 600, 0.6, out);
        break;
      case 'hit':
        this.noise(t, 0.3, 0.3, 'lowpass', 900, 0.7, out, 120);
        this.blip(t, 170, 0.32, 'sawtooth', 0.14, 46, out, 0.005);
        break;
      case 'graze':
        this.blip(t, 1560, 0.06, 'sine', 0.045, 1180, out);
        this.noise(t, 0.05, 0.028, 'highpass', 4800, 0.5, out);
        break;
      case 'ready':
        this.blip(t, 880, 0.13, 'triangle', 0.085, null, out);
        this.blip(t + 0.1, 1174.7, 0.22, 'triangle', 0.085, null, out);
        break;
      case 'surge':
        this.blip(t, 150, 0.46, 'sawtooth', 0.13, 1300, out, 0.03);
        this.noise(t, 0.55, 0.13, 'bandpass', 500, 0.5, out, 4200, 0.06);
        [62, 69, 74, 77, 81].forEach((m, i) => {
          this.blip(t + 0.05 + i * 0.035, NOTE(m + 12), 0.5, 'triangle', 0.06, null, out);
        });
        break;
      case 'shatter':
        this.noise(t, 0.22, 0.2, 'bandpass', 1900, 0.7, out, 420);
        this.blip(t, 320, 0.15, 'sawtooth', 0.07, 80, out);
        break;
      case 'checkpoint': {
        const notes = [74, 77, 81, 86];
        notes.forEach((m, i) => {
          this.blip(t + i * 0.085, NOTE(m), 0.28, 'triangle', 0.085, null, out);
          this.blip(t + i * 0.085, NOTE(m + 12), 0.16, 'sine', 0.03, null, out);
        });
        this.noise(t, 0.5, 0.05, 'highpass', 4200, 0.5, out, 7000, 0.05);
        break;
      }
      case 'deny':
        this.blip(t, 190, 0.08, 'square', 0.04, 150, out);
        break;
      case 'win': {
        const seq = [62, 65, 69, 72, 74, 77, 81, 86];
        seq.forEach((m, i) => {
          this.blip(t + i * 0.105, NOTE(m), 0.36, 'triangle', 0.095, null, out);
          this.blip(t + i * 0.105, NOTE(m + 12), 0.22, 'sine', 0.035, null, out);
        });
        [74, 81, 86, 89].forEach((m) => this.blip(t + 0.92, NOTE(m), 1.7, 'triangle', 0.06, null, out, 0.02));
        this.noise(t + 0.86, 1.2, 0.06, 'highpass', 3800, 0.5, out, 7600, 0.2);
        break;
      }
      case 'lose': {
        const seq = [62, 60, 58, 57, 53];
        seq.forEach((m, i) => {
          this.blip(t + i * 0.2, NOTE(m), 0.42, 'triangle', 0.09, null, out, 0.015);
          this.blip(t + i * 0.2, NOTE(m - 12), 0.42, 'sine', 0.055, null, out, 0.015);
        });
        this.blip(t + 1.0, NOTE(38), 1.4, 'sawtooth', 0.05, NOTE(26), out, 0.03);
        break;
      }
      default:
        break;
    }
  }
}
