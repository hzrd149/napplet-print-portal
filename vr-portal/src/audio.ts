// Every sound is synthesized with WebAudio, so nothing is downloaded: a
// looping synthwave track (drums, a driving bass, an arpeggio through a
// delay and a slow pad) and short effects for interactions. The mute choice
// is remembered.

const MUTE_KEY = 'vr-portal:muted';
const BPM = 96;
const STEP = 60 / BPM / 4;
// Am – F – C – G, one bar each.
const CHORDS = [
  [57, 60, 64],
  [53, 57, 60],
  [48, 52, 55],
  [55, 59, 62],
];

const freq = (note: number) => 440 * Math.pow(2, (note - 69) / 12);

export type Sfx = 'hover' | 'click' | 'grab' | 'drop' | 'deny' | 'print' | 'success' | 'error' | 'shred' | 'load' | 'boot';

export class Audio {
  private ctx?: AudioContext;
  private master?: GainNode;
  private music?: GainNode;
  private sfx?: GainNode;
  private delay?: DelayNode;
  private noise?: AudioBuffer;
  private step = 0;
  private nextTime = 0;
  private timer?: ReturnType<typeof setInterval>;
  muted = localStorage.getItem(MUTE_KEY) === '1';

  /** Create the audio graph; call from a user gesture. */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    const compressor = ctx.createDynamicsCompressor();
    this.master.connect(compressor).connect(ctx.destination);
    this.music = ctx.createGain();
    this.music.gain.value = 0.32;
    this.music.connect(this.master);
    this.sfx = ctx.createGain();
    this.sfx.gain.value = 0.6;
    this.sfx.connect(this.master);
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = STEP * 3;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.35;
    const wet = ctx.createGain();
    wet.gain.value = 0.4;
    this.delay.connect(feedback).connect(this.delay);
    this.delay.connect(wet).connect(this.music);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.nextTime = ctx.currentTime + 0.1;
    this.timer = setInterval(() => this.schedule(), 50);
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  stop() {
    clearInterval(this.timer);
    void this.ctx?.close();
    this.ctx = undefined;
  }

  private schedule() {
    const ctx = this.ctx!;
    while (this.nextTime < ctx.currentTime + 0.2) {
      this.playStep(this.step, this.nextTime);
      this.nextTime += STEP;
      this.step = (this.step + 1) % 64;
    }
  }

  private playStep(step: number, t: number) {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    const chord = CHORDS[bar];
    if (s % 4 === 0) this.kick(t);
    if (s === 4 || s === 12) this.snare(t);
    if (s % 2 === 1) this.hat(t, s % 4 === 3 ? 0.06 : 0.03);
    // Driving eighth-note bass on the root.
    if (s % 2 === 0) this.tone('sawtooth', freq(chord[0] - 24), t, STEP * 1.6, 0.22, 500, this.music!);
    // Arpeggio up and down the chord, an octave up, into the delay.
    const arp = [0, 1, 2, 1][s % 4];
    if (s % 2 === 0) this.tone('square', freq(chord[arp] + 12), t, STEP * 0.9, 0.05, 2600, this.delay!);
    if (s === 0) for (const note of chord) this.pad(freq(note), t, STEP * 16);
  }

  private tone(type: OscillatorType, hz: number, t: number, length: number, level: number, cutoff: number, out: AudioNode) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = hz;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, t);
    filter.frequency.exponentialRampToValueAtTime(cutoff * 0.3, t + length);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(filter).connect(gain).connect(out);
    if (out === this.delay) gain.connect(this.music!);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  private pad(hz: number, t: number, length: number) {
    const ctx = this.ctx!;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.035, t + length * 0.4);
    gain.gain.linearRampToValueAtTime(0, t + length);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1200;
    gain.connect(filter).connect(this.music!);
    for (const detune of [-9, 9]) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = hz;
      osc.detune.value = detune;
      osc.connect(gain);
      osc.start(t);
      osc.stop(t + length + 0.05);
    }
  }

  private kick(t: number) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.6, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(gain).connect(this.music!);
    osc.start(t);
    osc.stop(t + 0.32);
  }

  private noiseHit(t: number, length: number, level: number, type: BiquadFilterType, hz: number, out: AudioNode) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise!;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + length);
    src.connect(filter).connect(gain).connect(out);
    src.start(t, Math.random() * 0.5, length + 0.05);
    return { filter, gain };
  }

  private snare(t: number) {
    this.noiseHit(t, 0.18, 0.25, 'bandpass', 1800, this.music!);
    this.tone('triangle', 190, t, 0.1, 0.15, 3000, this.music!);
  }

  private hat(t: number, level: number) {
    this.noiseHit(t, 0.04, level, 'highpass', 8000, this.music!);
  }

  play(name: Sfx) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const out = this.sfx!;
    switch (name) {
      case 'hover':
        this.tone('sine', 1760, t, 0.04, 0.05, 6000, out);
        break;
      case 'click':
        this.tone('square', 880, t, 0.06, 0.08, 4000, out);
        this.tone('square', 1320, t + 0.03, 0.05, 0.06, 4000, out);
        break;
      case 'grab':
        this.sweep(300, 900, 0.12, 0.1);
        break;
      case 'drop':
        this.sweep(800, 250, 0.12, 0.08);
        break;
      case 'load':
        this.sweep(200, 1200, 0.3, 0.12);
        this.tone('square', 1568, t + 0.28, 0.12, 0.06, 5000, out);
        break;
      case 'deny':
        this.tone('sawtooth', 110, t, 0.18, 0.15, 900, out);
        this.tone('sawtooth', 104, t + 0.1, 0.2, 0.15, 900, out);
        break;
      case 'print': {
        // Servo whir: a rising, wobbling saw with mechanical noise.
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(120, t);
        osc.frequency.linearRampToValueAtTime(320, t + 0.6);
        osc.frequency.linearRampToValueAtTime(180, t + 1.2);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.09, t + 0.1);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
        const filter = ctx.createBiquadFilter();
        filter.frequency.value = 1400;
        osc.connect(filter).connect(gain).connect(out);
        osc.start(t);
        osc.stop(t + 1.35);
        this.noiseHit(t, 1.2, 0.05, 'bandpass', 2500, out);
        break;
      }
      case 'success':
        [0, 4, 7, 12].forEach((n, i) => this.tone('square', freq(72 + n), t + i * 0.08, 0.25, 0.07, 5000, out));
        break;
      case 'error':
        [0, -1, -6].forEach((n, i) => this.tone('sawtooth', freq(52 + n), t + i * 0.12, 0.25, 0.1, 1500, out));
        break;
      case 'shred': {
        const { filter } = this.noiseHit(t, 0.9, 0.4, 'bandpass', 600, out);
        filter.frequency.setValueAtTime(400, t);
        filter.frequency.linearRampToValueAtTime(3000, t + 0.8);
        filter.Q.value = 2;
        this.tone('sawtooth', 60, t, 0.8, 0.12, 400, out);
        break;
      }
      case 'boot':
        [0, 7, 12, 19, 24].forEach((n, i) => this.tone('triangle', freq(57 + n), t + i * 0.1, 0.4, 0.08, 4000, out));
        break;
    }
  }

  private sweep(from: number, to: number, length: number, level: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + length);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(this.sfx!);
    osc.start(t);
    osc.stop(t + length + 0.02);
  }
}
