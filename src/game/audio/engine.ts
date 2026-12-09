import { MUSIC, type VoiceCfg } from '../config';
import { PhaseModel, VOICE_COUNT, type BeatEvent, type NearestBeat, type NearestResonance, type PhaseConfig } from './phaseModel';

const SCHEDULER_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.1;
const START_LEAD_SEC = 0.05;
const CHORD_DEDUP_WINDOW_SEC = 0.005;
const MASTER_GAIN = Math.pow(0.8, 1.35) * 0.85;

/** D major pentatonic, D5 upward. Manual-action SFX stay inside it. */
const PENTATONIC = [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51, 1479.98];

const hz = (semitone: number): number => MUSIC.rootHz * Math.pow(2, semitone / 12);

/** What one orbit plays through one chord: its beat-0 note, and the tones its other beats walk. */
interface VoiceLine {
  home: number;
  pool: number[];
  homeIdx: number;
}

interface ChordTable {
  /** The chord's root in the bass register. */
  bass: number;
  lines: VoiceLine[];
  /** Voicing of the Coincidence chord, low to high. */
  stack: number[];
}

function buildChord(chord: { readonly root: number; readonly home: readonly number[]; readonly tones: readonly number[] }): ChordTable {
  const lines: VoiceLine[] = MUSIC.registers.map(([lo, hi], v) => {
    const semis: number[] = [];
    for (let s = lo; s <= hi; s++) {
      if (chord.tones.includes((((s % 12) + 12) % 12) as never)) semis.push(s);
    }
    let homeIdx = 0;
    for (let i = 1; i < semis.length; i++) {
      if (Math.abs(semis[i] - chord.home[v]) < Math.abs(semis[homeIdx] - chord.home[v])) homeIdx = i;
    }
    return { home: hz(chord.home[v]), pool: semis.map(hz), homeIdx };
  });
  const bass = hz(chord.root);
  const mid = lines[1].pool;
  return { bass, lines, stack: [bass / 2, bass, mid[0], mid[Math.min(1, mid.length - 1)], mid[Math.min(2, mid.length - 1)], lines[2].home] };
}

/** Every chord of every stage's progression, worked out once: nothing is allocated when a beat is scheduled. */
const SONG: ChordTable[][] = MUSIC.progressions.map((prog) => prog.map((name) => buildChord(MUSIC.chords[name])));

interface ToneOpts {
  type?: OscillatorType;
  freq: number;
  endFreq?: number;
  sweepSec?: number;
  t: number;
  atk?: number;
  dec?: number;
  gain?: number;
  dest: AudioNode;
}

/**
 * Sample-accurate polyrhythm sequencer and synth. No audio files: every
 * timbre is a handful of oscillators and filtered noise.
 */
export class AudioEngine {
  onBeat: ((ev: BeatEvent) => void) | null = null;
  /** A comet will cross resonance node `index` at AudioContext time `time` (fired when scheduled, like beats). */
  onResonance: ((time: number, index: number) => void) | null = null;

  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private sfxBus: GainNode | null = null;
  private sessionBus: GainNode | null = null;
  /** The fine layer that joins the beats at a high pulse multiplier; it fades as a whole when the multiplier drops. */
  private layerBus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private activeSources: AudioScheduledSourceNode[] = [];

  private model: PhaseModel;
  private running = false;
  private timer: number | null = null;
  private stopTimer: number | null = null;
  private lastChordTime = -Infinity;
  private lastKillSfx = -Infinity;
  private readonly lastShotSfx = [-Infinity, -Infinity, -Infinity];
  private lastWaveHitSfx = -Infinity;
  private lastSplashSfx = -Infinity;
  private muted = false;
  /** Which progression plays (0..2 = Stage 1..3) and whether a boss is on the field. */
  private musicStage = 0;
  private bossMusic = false;
  /** The pulse multiplier, 0..1 of its range. */
  private intensity = 0;
  private frozenPos = 0;
  /** Beat nodes a Jammer is muting, one bit mask per orbit (bit k = node k): they sound as a damped thud. */
  private readonly jam = [0, 0, 0];
  private lastCancelSfx = -Infinity;
  /** While true, scheduled sources are one-shots that outlive the music bus. */
  private inSfx = false;

  private readonly emit = (ev: BeatEvent): void => {
    this.playBeat(ev);
    if (this.onBeat) this.onBeat(ev);
  };

  private readonly tick = (): void => {
    if (!this.running || !this.ctx) return;
    const horizon = this.ctx.currentTime + LOOKAHEAD_SEC;
    this.model.scheduleUntil(horizon, this.emit);
    this.model.scheduleResonanceUntil(horizon, this.emitResonance);
  };

  private readonly emitResonance = (time: number, index: number): void => {
    this.playResonance(time);
    if (this.onResonance) this.onResonance(time, index);
  };

  constructor(cfg: PhaseConfig) {
    this.model = new PhaseModel(cfg);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /** Must be called from a user gesture. Returns false if WebAudio is unavailable. */
  init(): boolean {
    if (this.ctx && this.ctx.state !== 'closed') {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return true;
    }
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return false;

    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : MASTER_GAIN;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.14;
    master.connect(comp);
    comp.connect(ctx.destination);

    const musicFilter = ctx.createBiquadFilter();
    musicFilter.type = 'lowpass';
    musicFilter.frequency.value = 18000;
    musicFilter.Q.value = 0.5;
    musicFilter.connect(master);

    const sfxBus = ctx.createGain();
    sfxBus.gain.value = 1;
    sfxBus.connect(master);

    const len = Math.max(1, Math.floor(ctx.sampleRate * 0.4));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    this.ctx = ctx;
    this.master = master;
    this.musicFilter = musicFilter;
    this.sfxBus = sfxBus;
    this.noise = buf;
    if (ctx.state === 'suspended') void ctx.resume();
    return true;
  }

  start(cfg: PhaseConfig): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicFilter) return;
    if (this.stopTimer !== null) {
      window.clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (ctx.state === 'suspended') void ctx.resume();
    this.haltScheduler();
    this.teardownSessionBus(0.012);

    const t = ctx.currentTime;
    this.musicFilter.frequency.cancelScheduledValues(t);
    this.musicFilter.frequency.setValueAtTime(18000, t);

    const bus = ctx.createGain();
    bus.gain.setValueAtTime(1, t);
    bus.connect(this.musicFilter);
    this.sessionBus = bus;
    const layer = ctx.createGain();
    layer.gain.setValueAtTime(this.intensity >= MUSIC.tickFrom ? 1 : 0, t);
    layer.connect(bus);
    this.layerBus = layer;
    this.lastChordTime = -Infinity;
    this.frozenPos = 0;
    this.jam[0] = this.jam[1] = this.jam[2] = 0;

    this.model.start(t + START_LEAD_SEC, cfg);
    this.running = true;
    this.tick();
    this.timer = window.setInterval(this.tick, SCHEDULER_INTERVAL_MS);
  }

  /** Stop sequencing. The comets keep their last position. */
  stop(fadeSec = 0.012): void {
    if (this.ctx && this.running) this.frozenPos = this.model.cyclePosAt(this.ctx.currentTime);
    this.haltScheduler();
    this.teardownSessionBus(fadeSec);
    this.model.reset();
  }

  /** Sink the music into a closing low-pass, then stop. */
  fadeOutMusic(sec: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicFilter || !this.sessionBus) return;
    const t = ctx.currentTime;
    this.musicFilter.frequency.cancelScheduledValues(t);
    this.musicFilter.frequency.setValueAtTime(Math.max(200, this.musicFilter.frequency.value), t);
    this.musicFilter.frequency.exponentialRampToValueAtTime(180, t + sec);
    this.sessionBus.gain.cancelScheduledValues(t);
    this.sessionBus.gain.setValueAtTime(this.sessionBus.gain.value, t);
    this.sessionBus.gain.linearRampToValueAtTime(0.0001, t + sec);
    if (this.stopTimer !== null) window.clearTimeout(this.stopTimer);
    this.stopTimer = window.setTimeout(() => {
      this.stopTimer = null;
      this.stop(0.03);
    }, sec * 1000);
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  dispose(): void {
    if (this.stopTimer !== null) window.clearTimeout(this.stopTimer);
    this.stopTimer = null;
    this.haltScheduler();
    this.onBeat = null;
    this.onResonance = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.sessionBus = null;
    this.layerBus = null;
    this.activeSources.length = 0;
    if (ctx && ctx.state !== 'closed') void ctx.close();
  }

  // -------------------------------------------------------------------------
  // Clock
  // -------------------------------------------------------------------------

  isRunning(): boolean {
    return this.running;
  }

  now(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /** The song's phase in cycles since it began (whole numbers are bar lines), straight from the audio clock. */
  phase(): number {
    return this.ctx ? this.model.phaseAt(this.ctx.currentTime) : 0;
  }

  /** Shared cycle position 0..1, straight from the audio clock. */
  cyclePos(): number {
    if (!this.ctx || !this.running) return this.frozenPos;
    return this.model.cyclePosAt(this.ctx.currentTime);
  }

  nearestBeat(t: number): NearestBeat | null {
    return this.running ? this.model.nearestBeat(t) : null;
  }

  /** Signed seconds from `t` to the nearest Coincidence (2+ voices together), or null. */
  nearestCoincidence(t: number): number | null {
    return this.running ? this.model.nearestCoincidence(t) : null;
  }

  /** Distance from `t` to the nearest resonance node crossing: what the manual pulse is judged against. */
  nearestResonance(t: number): NearestResonance | null {
    return this.running ? this.model.nearestResonance(t) : null;
  }

  /** Resonance nodes per cycle (1..3). Takes effect from the next crossing; the music is untouched. */
  setResonance(count: number): void {
    this.model.setResonance(count, this.now());
    if (this.running) this.tick();
  }

  setConfig(cfg: PhaseConfig): void {
    const changed = this.model.updateConfig(cfg, this.now());
    if (changed && this.running) this.tick();
  }

  setVoices(voices: readonly VoiceCfg[], cycleSec: number): void {
    this.setConfig({ cycleSec, voices });
  }

  // -------------------------------------------------------------------------
  // Mix
  // -------------------------------------------------------------------------

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(muted ? 0 : MASTER_GAIN, t, 0.015);
  }

  /** Which beat nodes of an orbit a Jammer is muting (bit k = node k). Beats already scheduled keep the sound they have. */
  setJammed(voice: number, mask: number): void {
    if (voice >= 0 && voice < this.jam.length) this.jam[voice] = mask;
  }

  /**
   * Which stage's progression the orbits play (1..3), and whether a boss is on the field
   * (a low pedal joins the downbeat). Takes effect from the next beat that is scheduled.
   */
  setMusicStage(stage: number, boss: boolean): void {
    this.musicStage = Math.min(SONG.length - 1, Math.max(0, Math.round(stage) - 1));
    this.bossMusic = boss;
  }

  /**
   * How far up the pulse multiplier is (0..1). From ×1.5 a fine tick rides every beat, at
   * ×2.0 an octave sparkle joins it; when the multiplier drops the layer falls away at once.
   * Call it when the multiplier changes — never per frame.
   */
  setIntensity(level: number): void {
    const next = Math.min(1, Math.max(0, level));
    const was = this.intensity >= MUSIC.tickFrom;
    const now = next >= MUSIC.tickFrom;
    this.intensity = next;
    if (was === now || !this.ctx || !this.layerBus) return;
    const t = this.ctx.currentTime;
    this.layerBus.gain.cancelScheduledValues(t);
    this.layerBus.gain.setTargetAtTime(now ? 1 : 0, t, now ? 0.12 : 0.04);
  }

  /** false = music recedes behind a low-pass (card selection), true = full. */
  setMusicFocus(focused: boolean): void {
    if (!this.ctx || !this.musicFilter) return;
    const t = this.ctx.currentTime;
    this.musicFilter.frequency.cancelScheduledValues(t);
    this.musicFilter.frequency.setTargetAtTime(focused ? 18000 : 1150, t, focused ? 0.06 : 0.16);
    if (this.sessionBus) {
      this.sessionBus.gain.cancelScheduledValues(t);
      this.sessionBus.gain.setTargetAtTime(focused ? 1 : 0.72, t, 0.12);
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private haltScheduler(): void {
    this.running = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private teardownSessionBus(fadeSec: number): void {
    const ctx = this.ctx;
    const old = this.sessionBus;
    this.sessionBus = null;
    this.layerBus = null;
    const sources = this.activeSources.slice();
    this.activeSources.length = 0;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (old) {
      try {
        old.gain.cancelScheduledValues(t);
        old.gain.setValueAtTime(Math.max(0.0001, old.gain.value), t);
        old.gain.linearRampToValueAtTime(0, t + fadeSec);
      } catch {
        /* node already gone */
      }
      window.setTimeout(() => {
        try {
          old.disconnect();
        } catch {
          /* already disconnected */
        }
      }, fadeSec * 1000 + 30);
    }
    for (const src of sources) {
      try {
        src.stop(t + fadeSec + 0.003);
      } catch {
        /* already stopped */
      }
    }
  }

  private register(src: AudioScheduledSourceNode): void {
    if (this.inSfx) return;
    this.activeSources.push(src);
    src.onended = () => {
      const idx = this.activeSources.indexOf(src);
      if (idx !== -1) this.activeSources.splice(idx, 1);
    };
  }

  private tone(o: ToneOpts): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.freq, o.t);
    if (o.endFreq && o.sweepSec) {
      osc.frequency.exponentialRampToValueAtTime(o.endFreq, o.t + o.sweepSec);
    }
    const atk = o.atk ?? 0.002;
    const dec = o.dec ?? 0.25;
    const peak = Math.max(0.0002, o.gain ?? 0.2);
    gain.gain.setValueAtTime(0.0001, o.t);
    gain.gain.linearRampToValueAtTime(peak, o.t + atk);
    gain.gain.exponentialRampToValueAtTime(0.0001, o.t + atk + dec);
    osc.connect(gain);
    gain.connect(o.dest);
    this.register(osc);
    osc.start(o.t);
    osc.stop(o.t + atk + dec + 0.015);
  }

  private noiseBurst(
    t: number,
    dest: AudioNode,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    peak: number,
    atk: number,
    dec: number,
    endFreq?: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.noise) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, t);
    if (endFreq) filter.frequency.exponentialRampToValueAtTime(endFreq, t + atk + dec);
    filter.Q.setValueAtTime(q, t);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + atk);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + atk + dec);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    this.register(src);
    src.start(t, Math.random() * 0.2);
    src.stop(t + atk + dec + 0.02);
  }

  // -------------------------------------------------------------------------
  // Voices (ported from the reference visualiser)
  // -------------------------------------------------------------------------

  /** A beat node muted by a Jammer: the note is gone, a short dead thud is left where it was. */
  private playMuted(time: number, dest: AudioNode): void {
    const t = Math.max(this.now(), time);
    this.tone({ freq: 96, endFreq: 60, sweepSec: 0.05, t, atk: 0.002, dec: 0.06, gain: 0.15, dest });
    this.noiseBurst(t, dest, 'lowpass', 420, 0.7, 0.09, 0.001, 0.045);
  }

  /** Voice A: warm low wooden pluck (marimba). `freq` is its fundamental. */
  private playVoiceA(time: number, down: boolean, dest: AudioNode, freq: number): void {
    const t = Math.max(this.now(), time);
    this.tone({ freq, t, atk: 0.002, dec: down ? 0.34 : 0.25, gain: down ? 0.34 : 0.25, dest });
    this.tone({ freq: freq / 2, t, atk: 0.003, dec: down ? 0.28 : 0.16, gain: down ? 0.16 : 0.055, dest });
    // The mallet's click stays where it is: it is the wood, not the note.
    this.tone({ freq: 1170.0, t, atk: 0.001, dec: 0.042, gain: down ? 0.1 : 0.07, dest });
    this.noiseBurst(t, dest, 'bandpass', down ? 1420 : 1260, 3.2, down ? 0.14 : 0.09, 0.0012, 0.017);
  }

  /** Voice B: crisp higher pluck (kalimba). */
  private playVoiceB(time: number, down: boolean, dest: AudioNode, freq: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = Math.max(ctx.currentTime, time);
    this.tone({ freq, t, atk: 0.002, dec: down ? 0.29 : 0.21, gain: down ? 0.25 : 0.19, dest });
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2800, t);
    lp.connect(dest);
    this.tone({ type: 'triangle', freq: freq * 2, t, atk: 0.0015, dec: down ? 0.085 : 0.065, gain: down ? 0.085 : 0.06, dest: lp });
    this.tone({ freq: freq * 4, endFreq: freq * 2, sweepSec: 0.009, t, atk: 0.001, dec: 0.024, gain: down ? 0.065 : 0.045, dest });
  }

  /** Voice C: crystalline bell with inharmonic shimmer partials. */
  private playVoiceC(time: number, down: boolean, dest: AudioNode, freq: number): void {
    const t = Math.max(this.now(), time);
    this.tone({ freq, t, atk: 0.0015, dec: down ? 0.6 : 0.48, gain: down ? 0.155 : 0.12, dest });
    this.tone({ freq: freq * 2.0034, t, atk: 0.0015, dec: down ? 0.38 : 0.3, gain: down ? 0.062 : 0.046, dest });
    this.tone({ freq: freq * 2.756, t, atk: 0.001, dec: 0.16, gain: down ? 0.032 : 0.022, dest });
    // The last stage leans on the bell's third partial: the same notes, a harder light.
    if (this.musicStage >= 2) this.tone({ type: 'triangle', freq: freq * 3, t, atk: 0.001, dec: 0.1, gain: 0.012, dest });
  }

  /** Coincidence: the chord of the moment, once per simultaneous timestamp, with a soft kick underneath. */
  private playCoincidenceChord(time: number, down: boolean, voices: number, dest: AudioNode, chord: ChordTable): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = Math.max(ctx.currentTime, time);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(down ? 2300 : 1900, t);
    lp.Q.setValueAtTime(0.7, t);
    lp.connect(dest);

    // The whole voicing on the downbeat (low root and all); elsewhere a lighter one without the low root.
    const notes = chord.stack;
    const decay = down ? 0.78 : 0.54;
    const lift = voices >= 3 ? 1.25 : 1;
    const perNote = (down ? 0.062 : 0.052) * lift;
    for (let i = down ? 0 : 1; i < notes.length; i++) {
      this.tone({
        type: i === 1 || i === 2 ? 'triangle' : 'sine',
        freq: notes[i],
        t,
        atk: 0.014,
        dec: decay,
        gain: perNote,
        dest: lp,
      });
    }
    this.tone({ freq: 118, endFreq: 46, sweepSec: 0.1, t, atk: 0.002, dec: down ? 0.34 : 0.24, gain: down ? 0.36 : 0.24, dest });
    this.noiseBurst(t, dest, 'highpass', 5200, 0.6, down ? 0.04 : 0.026, 0.004, 0.24);
  }

  /** A comet crossing a resonance node: a small glassy D–A chime that sits above the three voices. */
  private playResonance(time: number): void {
    const dest = this.sessionBus;
    if (!this.ctx || !dest) return;
    this.tone({ freq: 2349.32, t: time, atk: 0.001, dec: 0.3, gain: 0.05, dest });
    this.tone({ type: 'triangle', freq: 1760, t: time, atk: 0.001, dec: 0.16, gain: 0.035, dest });
    this.tone({ freq: 4698.64, t: time, atk: 0.001, dec: 0.08, gain: 0.012, dest });
  }

  /**
   * One beat of one orbit. The chord changes once a cycle, four cycles round (the stage picks
   * which four); beat 0 lands on the orbit's home note in that chord and the other beats walk
   * the chord's tones by the orbit's motif — offset by how many beats the orbit has, so one
   * more beat is a new phrase, not the old one with a note stuck on.
   */
  private playBeat(ev: BeatEvent): void {
    const dest = this.sessionBus;
    if (!this.ctx || !dest) return;
    const prog = SONG[this.musicStage];
    const chord = prog[ev.cycle % prog.length];
    const line = chord.lines[ev.voice];
    let freq = line.home;
    if (ev.beatIndex > 0) {
      const motif = MUSIC.motifs[ev.voice];
      const n = Math.round(ev.beatIndex / Math.max(1e-6, ev.cyclePos));
      freq = line.pool[(line.homeIdx + motif[(ev.beatIndex - 1 + n) % motif.length]) % line.pool.length];
    }
    const muted = ((this.jam[ev.voice] >> ev.beatIndex) & 1) === 1;
    if (muted) this.playMuted(ev.time, dest);
    else if (ev.voice === 0) this.playVoiceA(ev.time, ev.isDownbeat, dest, freq);
    else if (ev.voice === 1) this.playVoiceB(ev.time, ev.isDownbeat, dest, freq);
    else this.playVoiceC(ev.time, ev.isDownbeat, dest, freq);

    if (ev.voice === 0 && ev.isDownbeat) {
      const t = Math.max(this.now(), ev.time);
      // Later stages put a low octave under the bar line; a boss adds a held D below everything.
      const sub = MUSIC.subGain[this.musicStage];
      if (sub > 0) this.tone({ freq: chord.bass / 4 >= 40 ? chord.bass / 4 : chord.bass / 2, t, atk: 0.006, dec: 0.7, gain: sub, dest });
      if (this.bossMusic) {
        this.tone({ freq: MUSIC.rootHz / 4, t, atk: 0.01, dec: 1.5, gain: MUSIC.bossPedalGain, dest });
        this.tone({ type: 'triangle', freq: (MUSIC.rootHz / 4) * 3, t, atk: 0.01, dec: 0.5, gain: MUSIC.bossPedalGain * 0.14, dest });
      }
    }

    // The player is in the pocket: a fine tick rides every beat, and at the top an octave sparkle with it.
    const layer = this.layerBus;
    if (layer && this.intensity >= MUSIC.tickFrom) {
      const t = Math.max(this.now(), ev.time);
      const u = (this.intensity - MUSIC.tickFrom) / Math.max(1e-6, 1 - MUSIC.tickFrom);
      this.noiseBurst(t, layer, 'highpass', 9200, 0.7, 0.011 + 0.007 * u, 0.001, 0.028);
      if (this.intensity >= MUSIC.sparkleFrom && !muted) {
        this.tone({ freq: freq * (ev.voice === 0 ? 4 : 2), t, atk: 0.001, dec: 0.22, gain: 0.02, dest: layer });
      }
    }

    if (ev.coincidence > 0 && Math.abs(ev.time - this.lastChordTime) > CHORD_DEDUP_WINDOW_SEC) {
      this.lastChordTime = ev.time;
      this.playCoincidenceChord(ev.time, ev.isDownbeat, ev.coincidence + 1, dest, chord);
    }
  }

  // -------------------------------------------------------------------------
  // SFX (manual actions and game events — immediate, on the SFX bus)
  // -------------------------------------------------------------------------

  private sfx(fn: (dest: AudioNode, t: number, ctx: AudioContext) => void): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    this.inSfx = true;
    try {
      fn(dest, ctx.currentTime, ctx);
    } finally {
      this.inSfx = false;
    }
  }

  /**
   * Manual pulse. JUST rings a pentatonic note that climbs with the pulse
   * multiplier and gains overtones and sparkle on the way up; SUPER JUST (on a
   * Coincidence) adds a rising D-major flourish on top; GOOD is the plain
   * thump with a quiet root; MISS is a dull, short thud.
   * @param level how far up the multiplier is after this pulse, in four steps (1..4)
   */
  sfxPulse(judge: 'super' | 'just' | 'good' | 'miss', level: number): void {
    this.sfx((dest, t) => {
      if (judge === 'miss') {
        this.tone({ freq: 124, endFreq: 54, sweepSec: 0.1, t, atk: 0.002, dec: 0.15, gain: 0.2, dest });
        this.noiseBurst(t, dest, 'lowpass', 620, 0.7, 0.045, 0.004, 0.1, 220);
        return;
      }
      if (judge === 'good') {
        this.tone({ freq: 168, endFreq: 68, sweepSec: 0.12, t, atk: 0.002, dec: 0.22, gain: 0.3, dest });
        this.tone({ freq: PENTATONIC[0] / 2, t, atk: 0.003, dec: 0.3, gain: 0.075, dest });
        this.tone({ type: 'triangle', freq: PENTATONIC[0], t, atk: 0.003, dec: 0.18, gain: 0.03, dest });
        this.noiseBurst(t, dest, 'bandpass', 1400, 1.1, 0.07, 0.004, 0.13, 420);
        return;
      }
      const lv = Math.min(4, Math.max(1, Math.round(level)));
      const note = PENTATONIC[lv - 1];
      this.tone({ freq: 220, endFreq: 73.42, sweepSec: 0.16, t, atk: 0.002, dec: 0.36, gain: 0.4, dest });
      this.tone({ freq: note, t, atk: 0.002, dec: 0.55, gain: 0.17, dest });
      this.tone({ freq: note * 2, t, atk: 0.002, dec: 0.32, gain: 0.06, dest });
      this.tone({ type: 'triangle', freq: note * 1.5, t: t + 0.03, atk: 0.003, dec: 0.4, gain: 0.05, dest });
      this.noiseBurst(t, dest, 'highpass', 6500, 0.7, 0.06, 0.002, 0.2);
      this.noiseBurst(t, dest, 'bandpass', 700, 0.9, 0.09, 0.004, 0.22, 2600);
      // Overtones and sparkle stack up with the multiplier.
      if (lv >= 2) this.tone({ freq: note * 2, t: t + 0.012, atk: 0.002, dec: 0.6, gain: 0.04, dest });
      if (lv >= 3) {
        this.tone({ type: 'triangle', freq: note * 3, t: t + 0.024, atk: 0.002, dec: 0.5, gain: 0.026, dest });
        this.noiseBurst(t + 0.01, dest, 'highpass', 9000, 0.7, 0.035, 0.002, 0.3);
      }
      if (lv >= 4) {
        this.tone({ freq: PENTATONIC[5], t: t + 0.06, atk: 0.002, dec: 0.34, gain: 0.04, dest });
        this.tone({ freq: PENTATONIC[7], t: t + 0.12, atk: 0.002, dec: 0.5, gain: 0.034, dest });
        this.tone({ freq: note * 4, t: t + 0.03, atk: 0.002, dec: 0.4, gain: 0.014, dest });
      }
      if (judge === 'super') {
        // D A D F# A, an octave above the chord it landed on.
        const rise = [587.33, 880.0, 1174.66, 1479.98, 1760.0];
        for (let i = 0; i < rise.length; i++) {
          this.tone({ type: 'triangle', freq: rise[i], t: t + 0.02 + i * 0.032, atk: 0.002, dec: 0.5, gain: 0.05, dest });
        }
        this.tone({ freq: 73.42, endFreq: 55, sweepSec: 0.2, t, atk: 0.003, dec: 0.5, gain: 0.26, dest });
        this.noiseBurst(t + 0.02, dest, 'highpass', 8000, 0.6, 0.05, 0.004, 0.42);
      }
    });
  }

  /** @param weight 0 light (swarmers, mites) / 1 normal / 2 heavy */
  sfxKill(weight: number): void {
    this.sfx((dest, t) => {
      if (t - this.lastKillSfx < 0.035) return;
      this.lastKillSfx = t;
      const heavy = weight >= 2;
      const light = weight <= 0;
      const note = PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)] * (heavy ? 1 : 2);
      this.tone({ freq: note, t, atk: 0.001, dec: heavy ? 0.34 : light ? 0.08 : 0.13, gain: heavy ? 0.1 : light ? 0.032 : 0.05, dest });
      this.tone({ freq: note * 2.76, t, atk: 0.001, dec: 0.05, gain: light ? 0.01 : 0.018, dest });
      if (heavy) {
        this.tone({ freq: 130, endFreq: 52, sweepSec: 0.14, t, atk: 0.002, dec: 0.3, gain: 0.22, dest });
        this.noiseBurst(t, dest, 'bandpass', 900, 0.8, 0.08, 0.003, 0.2, 300);
      }
    });
  }

  /**
   * The front of a manual pulse reaches an enemy: a light, dry tick. The wave crosses the
   * field off the beat, so the tick carries no pitch — it cannot clash with the song.
   * @param count enemies reached this frame (a row struck at once ticks a little louder, not longer)
   */
  sfxWaveHit(count: number): void {
    this.sfx((dest, t) => {
      if (t - this.lastWaveHitSfx < 0.03) return;
      this.lastWaveHitSfx = t;
      const g = Math.min(1.8, 0.8 + 0.2 * count);
      this.noiseBurst(t, dest, 'bandpass', 3400, 2.2, 0.05 * g, 0.001, 0.045, 1500);
      this.noiseBurst(t, dest, 'highpass', 7200, 0.7, 0.022 * g, 0.001, 0.03);
    });
  }

  /**
   * A beat node throws its orb. One short pluck per orbit, in the key of the song and
   * always on the beat that fired it: A low and round, B glassy, C a soft bell.
   */
  sfxOrb(voice: number, downbeat: boolean): void {
    this.sfx((dest, t) => {
      if (t - this.lastShotSfx[voice] < 0.03) return;
      this.lastShotSfx[voice] = t;
      const g = downbeat ? 1.4 : 1;
      if (voice === 0) {
        this.tone({ type: 'triangle', freq: 587.33, endFreq: 293.66, sweepSec: 0.09, t, atk: 0.001, dec: 0.12, gain: 0.045 * g, dest });
        this.noiseBurst(t, dest, 'bandpass', 2400, 1.6, 0.03 * g, 0.001, 0.05, 900);
      } else if (voice === 1) {
        this.tone({ freq: 1760, endFreq: 1174.66, sweepSec: 0.06, t, atk: 0.001, dec: 0.08, gain: 0.022 * g, dest });
        this.tone({ type: 'triangle', freq: 880, t, atk: 0.001, dec: 0.05, gain: 0.012 * g, dest });
      } else {
        this.tone({ freq: 739.99, endFreq: 493.88, sweepSec: 0.12, t, atk: 0.002, dec: 0.16, gain: 0.03 * g, dest });
        this.noiseBurst(t, dest, 'lowpass', 1400, 0.8, 0.02 * g, 0.002, 0.08, 500);
      }
    });
  }

  /** Orbit C's orb bursts where it lands. Unpitched: it happens off the beat and must not clash with the song. */
  sfxSplash(): void {
    this.sfx((dest, t) => {
      if (t - this.lastSplashSfx < 0.06) return;
      this.lastSplashSfx = t;
      this.noiseBurst(t, dest, 'bandpass', 760, 0.9, 0.035, 0.003, 0.14, 260);
    });
  }

  /** A boss is about to act (one node crossing ahead): a single low blip that bends up into the tritone. */
  sfxBossTell(): void {
    this.sfx((dest, t) => {
      this.tone({ type: 'triangle', freq: 146.83, endFreq: 207.65, sweepSec: 0.12, t, atk: 0.004, dec: 0.2, gain: 0.075, dest });
      this.noiseBurst(t, dest, 'bandpass', 900, 1.6, 0.03, 0.002, 0.07, 1800);
    });
  }

  /** COUNTER: a boss's attack broken by a SUPER JUST. A bright D major chord, struck all at once. */
  sfxCounter(): void {
    this.sfx((dest, t) => {
      const chord = [293.66, 587.33, 739.99, 880.0, 1174.66, 1479.98];
      for (let i = 0; i < chord.length; i++) {
        this.tone({ type: i % 2 === 0 ? 'triangle' : 'sine', freq: chord[i], t: t + 0.004 * i, atk: 0.002, dec: 0.7, gain: 0.07, dest });
      }
      this.tone({ freq: 196, endFreq: 73.42, sweepSec: 0.12, t, atk: 0.002, dec: 0.4, gain: 0.36, dest });
      this.noiseBurst(t, dest, 'highpass', 6000, 0.7, 0.09, 0.001, 0.18);
      this.noiseBurst(t, dest, 'bandpass', 1200, 0.8, 0.1, 0.002, 0.12, 3400);
    });
  }

  /** A noise bolt leaves its Spire (or a boss): a short dry rasp, no pitch. */
  sfxNoiseShot(): void {
    this.sfx((dest, t) => {
      this.noiseBurst(t, dest, 'bandpass', 1500, 2.2, 0.05, 0.002, 0.09, 520);
    });
  }

  /** A JUST wave erases a noise bolt: a small snap. Unpitched — the wave reaches it off the beat. */
  sfxShotCancel(): void {
    this.sfx((dest, t) => {
      if (t - this.lastCancelSfx < 0.04) return;
      this.lastCancelSfx = t;
      this.noiseBurst(t, dest, 'highpass', 4800, 0.8, 0.06, 0.001, 0.05);
      this.noiseBurst(t, dest, 'bandpass', 2300, 3.0, 0.04, 0.001, 0.035);
    });
  }

  /** Dissonance zones appear on the floor: a low breath of noise rising under the bar line. */
  sfxHazardArm(): void {
    this.sfx((dest, t) => {
      this.noiseBurst(t, dest, 'bandpass', 180, 1.4, 0.07, 0.02, 0.34, 420);
    });
  }

  /** The zones go off, one cycle later on the downbeat: a dull blast. */
  sfxHazard(): void {
    this.sfx((dest, t) => {
      this.tone({ freq: 110, endFreq: 46, sweepSec: 0.16, t, atk: 0.002, dec: 0.26, gain: 0.22, dest });
      this.noiseBurst(t, dest, 'lowpass', 900, 0.8, 0.12, 0.002, 0.2, 200);
    });
  }

  /** A Jammer breaks and the nodes it muted ring free: two bright notes up the scale. */
  sfxJamClear(): void {
    this.sfx((dest, t) => {
      this.tone({ type: 'triangle', freq: 880.0, t, atk: 0.002, dec: 0.2, gain: 0.07, dest });
      this.tone({ type: 'triangle', freq: 1174.66, t: t + 0.06, atk: 0.002, dec: 0.3, gain: 0.08, dest });
      this.tone({ freq: 2349.32, t: t + 0.06, atk: 0.002, dec: 0.16, gain: 0.025, dest });
    });
  }

  /** Beat step: the heart darts. Air, no pitch. */
  sfxStep(): void {
    this.sfx((dest, t) => {
      this.noiseBurst(t, dest, 'bandpass', 700, 1.2, 0.04, 0.004, 0.12, 2600);
    });
  }

  /** The cards are dealt again. */
  sfxReroll(): void {
    this.sfx((dest, t) => {
      const arp = [739.99, 587.33, 440.0, 587.33, 880.0];
      for (let i = 0; i < arp.length; i++) {
        this.tone({ type: 'triangle', freq: arp[i], t: t + i * 0.035, atk: 0.003, dec: 0.22, gain: 0.06, dest });
      }
      this.noiseBurst(t, dest, 'highpass', 6500, 0.6, 0.03, 0.004, 0.18);
    });
  }

  /** A new attack sector is about to open: two low warning notes (the tritone the noise is made of). */
  sfxWarn(): void {
    this.sfx((dest, t) => {
      this.tone({ type: 'triangle', freq: 207.65, t, atk: 0.004, dec: 0.14, gain: 0.07, dest });
      this.tone({ type: 'triangle', freq: 207.65, t: t + 0.2, atk: 0.004, dec: 0.2, gain: 0.07, dest });
      this.tone({ freq: 103.83, t, atk: 0.004, dec: 0.36, gain: 0.08, dest });
    });
  }

  /** A stage opens: the resonance nodes ring in, one bright note each. */
  sfxStage(nodes: number): void {
    this.sfx((dest, t) => {
      const notes = [1174.66, 1479.98, 1760];
      for (let i = 0; i < Math.min(3, nodes); i++) {
        this.tone({ freq: notes[i], t: t + i * 0.11, atk: 0.002, dec: 0.7, gain: 0.07, dest });
        this.tone({ type: 'triangle', freq: notes[i] * 2, t: t + i * 0.11, atk: 0.002, dec: 0.3, gain: 0.025, dest });
      }
    });
  }

  /** Every stage cleared: a rising D major run that lands on a wide chord. */
  sfxVictory(): void {
    this.sfx((dest, t) => {
      const run = [293.66, 369.99, 440, 587.33, 739.99, 880, 1174.66];
      for (let i = 0; i < run.length; i++) {
        this.tone({ type: 'triangle', freq: run[i], t: t + i * 0.09, atk: 0.004, dec: 0.5, gain: 0.07, dest });
      }
      const chord = [146.83, 220, 293.66, 369.99, 440, 587.33, 880, 1174.66];
      for (let i = 0; i < chord.length; i++) {
        this.tone({ type: i % 2 === 0 ? 'triangle' : 'sine', freq: chord[i], t: t + 0.72, atk: 0.02, dec: 2.4, gain: 0.055, dest });
      }
    });
  }

  /** A Splitter cracking into Mites. */
  sfxSplit(): void {
    this.sfx((dest, t) => {
      this.tone({ type: 'triangle', freq: 880, endFreq: 1479.98, sweepSec: 0.08, t, atk: 0.001, dec: 0.12, gain: 0.05, dest });
      this.noiseBurst(t, dest, 'highpass', 4200, 0.9, 0.05, 0.001, 0.09);
    });
  }

  /** The boss arrives: a low dissonant swell (the tritone against D). */
  sfxBossArrive(): void {
    this.sfx((dest, t, ctx) => {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(300, t);
      lp.frequency.exponentialRampToValueAtTime(1400, t + 1.1);
      lp.connect(dest);
      this.tone({ type: 'sawtooth', freq: 73.42, t, atk: 0.5, dec: 1.4, gain: 0.16, dest: lp });
      this.tone({ type: 'sawtooth', freq: 103.83, t, atk: 0.6, dec: 1.3, gain: 0.12, dest: lp });
      this.tone({ freq: 36.71, t, atk: 0.3, dec: 1.6, gain: 0.3, dest });
      this.noiseBurst(t, dest, 'bandpass', 240, 0.8, 0.07, 0.6, 0.9, 900);
    });
  }

  /** The boss calls a flight of Swarmers. */
  sfxBossSummon(): void {
    this.sfx((dest, t) => {
      this.tone({ type: 'sawtooth', freq: 207.65, endFreq: 146.83, sweepSec: 0.22, t, atk: 0.01, dec: 0.3, gain: 0.07, dest });
      this.tone({ freq: 103.83, endFreq: 73.42, sweepSec: 0.22, t, atk: 0.01, dec: 0.34, gain: 0.14, dest });
      this.noiseBurst(t, dest, 'bandpass', 1800, 1.4, 0.05, 0.01, 0.2, 500);
    });
  }

  /** The boss breaks: the dissonance resolves into a wide D major. */
  sfxBossDown(): void {
    this.sfx((dest, t) => {
      this.tone({ freq: 110, endFreq: 30, sweepSec: 0.5, t, atk: 0.002, dec: 0.9, gain: 0.5, dest });
      this.noiseBurst(t, dest, 'lowpass', 2400, 0.7, 0.22, 0.004, 0.7, 180);
      this.noiseBurst(t + 0.05, dest, 'highpass', 5200, 0.6, 0.07, 0.01, 0.9);
      const chord = [146.83, 220.0, 293.66, 369.99, 440.0, 587.33, 739.99, 880.0, 1174.66];
      for (let i = 0; i < chord.length; i++) {
        this.tone({ type: i % 2 === 0 ? 'triangle' : 'sine', freq: chord[i], t: t + 0.12 + i * 0.045, atk: 0.01, dec: 1.6, gain: 0.06, dest });
      }
    });
  }

  sfxCoreHit(): void {
    this.sfx((dest, t, ctx) => {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(520, t);
      lp.frequency.exponentialRampToValueAtTime(140, t + 0.4);
      lp.connect(dest);
      // A minor-second cluster: the one deliberately sour sound in the game.
      this.tone({ type: 'sawtooth', freq: 82.41, t, atk: 0.003, dec: 0.46, gain: 0.2, dest: lp });
      this.tone({ type: 'sawtooth', freq: 87.31, t, atk: 0.003, dec: 0.46, gain: 0.2, dest: lp });
      this.tone({ freq: 62, endFreq: 34, sweepSec: 0.22, t, atk: 0.002, dec: 0.4, gain: 0.34, dest });
      this.noiseBurst(t, dest, 'lowpass', 1800, 0.7, 0.16, 0.002, 0.2, 240);
    });
  }

  sfxCard(): void {
    this.sfx((dest, t) => {
      const arp = [293.66, 369.99, 440.0, 587.33, 739.99];
      for (let i = 0; i < arp.length; i++) {
        this.tone({ type: 'triangle', freq: arp[i], t: t + i * 0.05, atk: 0.004, dec: 0.4, gain: 0.085, dest });
      }
      this.noiseBurst(t, dest, 'highpass', 7000, 0.6, 0.03, 0.01, 0.3);
    });
  }

  sfxWaveClear(): void {
    this.sfx((dest, t) => {
      const arp = [293.66, 440.0, 739.99, 880.0, 1174.66];
      for (let i = 0; i < arp.length; i++) {
        this.tone({ freq: arp[i], t: t + i * 0.035, atk: 0.008, dec: 0.85, gain: 0.07, dest });
      }
    });
  }

  sfxStart(): void {
    this.sfx((dest, t) => {
      const notes = [146.83, 220.0, 293.66, 440.0];
      for (let i = 0; i < notes.length; i++) {
        this.tone({ freq: notes[i], t: t + i * 0.012, atk: 0.22, dec: 1.1, gain: 0.06, dest });
      }
      this.noiseBurst(t, dest, 'bandpass', 500, 0.8, 0.05, 0.25, 0.5, 3600);
    });
  }

  sfxGameOver(): void {
    this.sfx((dest, t, ctx) => {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1500, t);
      lp.connect(dest);
      const fall = [587.33, 466.16, 349.23, 293.66, 233.08, 146.83];
      for (let i = 0; i < fall.length; i++) {
        this.tone({ type: 'triangle', freq: fall[i], t: t + i * 0.17, atk: 0.01, dec: 1.3, gain: 0.1, dest: lp });
        this.tone({ freq: fall[i] / 2, t: t + i * 0.17, atk: 0.01, dec: 1.0, gain: 0.06, dest: lp });
      }
      this.tone({ freq: 73.42, endFreq: 30, sweepSec: 1.2, t, atk: 0.01, dec: 1.6, gain: 0.3, dest });
    });
  }
}

export { VOICE_COUNT };
export type { BeatEvent };
