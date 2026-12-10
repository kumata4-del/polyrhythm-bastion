import { MUSIC, type VoiceCfg } from '../config';
import { PhaseModel, VOICE_COUNT, type BeatEvent, type NearestResonance, type PhaseConfig } from './phaseModel';

const SCHEDULER_INTERVAL_MS = 25;
const LOOKAHEAD_SEC = 0.1;
const START_LEAD_SEC = 0.05;
const CHORD_DEDUP_WINDOW_SEC = 0.005;
const MASTER_GAIN = Math.pow(0.8, 1.35) * 0.85;

/** D major pentatonic, D5 upward. Manual-action SFX stay inside it. */
const PENTATONIC = [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51, 1479.98] as const;
const SUPER_RISE = [587.33, 880.0, 1174.66, 1479.98, 1760.0] as const;
const COUNTER_CHORD = [293.66, 587.33, 739.99, 880.0, 1174.66, 1479.98] as const;
const REROLL_ARP = [739.99, 587.33, 440.0, 587.33, 880.0] as const;
const STAGE_NOTES = [1174.66, 1479.98, 1760.0] as const;
const VICTORY_RUN = [293.66, 369.99, 440.0, 587.33, 739.99, 880.0, 1174.66] as const;
const VICTORY_CHORD = [146.83, 220.0, 293.66, 369.99, 440.0, 587.33, 880.0, 1174.66] as const;
const BOSS_DOWN_CHORD = [146.83, 220.0, 293.66, 369.99, 440.0, 587.33, 739.99, 880.0, 1174.66] as const;
const CARD_ARP = [293.66, 369.99, 440.0, 587.33, 739.99] as const;
const CLEAR_ARP = [293.66, 440.0, 739.99, 880.0, 1174.66] as const;
const START_NOTES = [146.83, 220.0, 293.66, 440.0] as const;
const GAMEOVER_FALL = [587.33, 466.16, 349.23, 293.66, 233.08, 146.83] as const;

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
  /** Persistent constant filters hanging off `sessionBus` (no per-beat BiquadFilterNode churn). */
  private voiceBLp: BiquadFilterNode | null = null;
  private coincDownLp: BiquadFilterNode | null = null;
  private coincMidLp: BiquadFilterNode | null = null;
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
  private lastCancelSfx = -Infinity;
  private muted = false;
  /** Which progression plays (0..2 = Stage 1..3) and whether a boss is on the field. */
  private musicStage = 0;
  private bossMusic = false;
  /** The pulse multiplier, 0..1 of its range. */
  private intensity = 0;
  private frozenPos = 0;
  /** Beat nodes a Jammer is muting, one bit mask per orbit (bit k = node k): they sound as a damped thud. */
  private readonly jam = [0, 0, 0];
  /** While true, scheduled sources are one-shots that outlive the music bus. */
  private inSfx = false;

  private readonly onSourceEnded = (ev: Event): void => {
    const src = ev.target as AudioScheduledSourceNode;
    const list = this.activeSources;
    const idx = list.indexOf(src);
    if (idx !== -1) {
      const last = list.length - 1;
      if (idx !== last) list[idx] = list[last];
      list.length = last;
    }
  };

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

    // iOS: a page's WebAudio follows the ringer switch unless it says it is playing media. Without this
    // a phone on silent shows the whole game with no beat to hear.
    try {
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
    } catch {
      // Not there, or not allowed: the game still runs, with the ringer switch in charge.
    }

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

    const mkLp = (freq: number, q = 1): BiquadFilterNode => {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = freq;
      lp.Q.value = q;
      lp.connect(bus);
      return lp;
    };
    this.voiceBLp = mkLp(2800);
    this.coincDownLp = mkLp(2300, 0.7);
    this.coincMidLp = mkLp(1900, 0.7);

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
    this.voiceBLp = null;
    this.coincDownLp = null;
    this.coincMidLp = null;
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

  /** Distance from `t` to the nearest resonance node crossing: what the manual pulse is judged against. */
  nearestResonance(t: number): NearestResonance | null {
    return this.running ? this.model.nearestResonance(t) : null;
  }

  /** Resonance nodes per cycle (1..3). Takes effect from the next crossing; the music is untouched. */
  setResonance(count: number): void {
    this.model.setResonance(count, this.now());
    if (this.running) this.tick();
  }

  setVoices(voices: readonly VoiceCfg[], cycleSec: number): void {
    if (this.model.updateConfig({ cycleSec, voices }, this.now()) && this.running) this.tick();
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
    this.voiceBLp = null;
    this.coincDownLp = null;
    this.coincMidLp = null;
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
    for (let i = 0; i < sources.length; i++) {
      try {
        sources[i].stop(t + fadeSec + 0.003);
      } catch {
        /* already stopped */
      }
    }
  }

  private register(src: AudioScheduledSourceNode): void {
    if (this.inSfx) return;
    this.activeSources.push(src);
    src.onended = this.onSourceEnded;
  }

  private tone(
    dest: AudioNode,
    t: number,
    freq: number,
    dec: number,
    gainPeak: number,
    type: OscillatorType = 'sine',
    atk = 0.002,
    endFreq = 0,
    sweepSec = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq > 0 && sweepSec > 0) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, t + sweepSec);
    }
    const peak = Math.max(0.0002, gainPeak);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + atk);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + atk + dec);
    osc.connect(gain);
    gain.connect(dest);
    this.register(osc);
    osc.start(t);
    osc.stop(t + atk + dec + 0.015);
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
    this.tone(dest, t, 96, 0.06, 0.15, 'sine', 0.002, 60, 0.05);
    this.noiseBurst(t, dest, 'lowpass', 420, 0.7, 0.09, 0.001, 0.045);
  }

  /** Voice A: warm low wooden pluck (marimba). `freq` is its fundamental. */
  private playVoiceA(time: number, down: boolean, dest: AudioNode, freq: number): void {
    const t = Math.max(this.now(), time);
    this.tone(dest, t, freq, down ? 0.34 : 0.25, down ? 0.34 : 0.25);
    this.tone(dest, t, freq / 2, down ? 0.28 : 0.16, down ? 0.16 : 0.055, 'sine', 0.003);
    // The mallet's click stays where it is: it is the wood, not the note.
    this.tone(dest, t, 1170.0, 0.042, down ? 0.1 : 0.07, 'sine', 0.001);
    this.noiseBurst(t, dest, 'bandpass', down ? 1420 : 1260, 3.2, down ? 0.14 : 0.09, 0.0012, 0.017);
  }

  /** Voice B: crisp higher pluck (kalimba). */
  private playVoiceB(time: number, down: boolean, dest: AudioNode, freq: number): void {
    if (!this.ctx || !this.voiceBLp) return;
    const t = Math.max(this.ctx.currentTime, time);
    this.tone(dest, t, freq, down ? 0.29 : 0.21, down ? 0.25 : 0.19);
    this.tone(this.voiceBLp, t, freq * 2, down ? 0.085 : 0.065, down ? 0.085 : 0.06, 'triangle', 0.0015);
    this.tone(dest, t, freq * 4, 0.024, down ? 0.065 : 0.045, 'sine', 0.001, freq * 2, 0.009);
  }

  /** Voice C: crystalline bell with inharmonic shimmer partials. */
  private playVoiceC(time: number, down: boolean, dest: AudioNode, freq: number): void {
    const t = Math.max(this.now(), time);
    this.tone(dest, t, freq, down ? 0.6 : 0.48, down ? 0.155 : 0.12, 'sine', 0.0015);
    this.tone(dest, t, freq * 2.0034, down ? 0.38 : 0.3, down ? 0.062 : 0.046, 'sine', 0.0015);
    this.tone(dest, t, freq * 2.756, 0.16, down ? 0.032 : 0.022, 'sine', 0.001);
    // The last stage leans on the bell's third partial: the same notes, a harder light.
    if (this.musicStage >= 2) this.tone(dest, t, freq * 3, 0.1, 0.012, 'triangle', 0.001);
  }

  /** Coincidence: the chord of the moment, once per simultaneous timestamp, with a soft kick underneath. */
  private playCoincidenceChord(time: number, down: boolean, voices: number, dest: AudioNode, chord: ChordTable): void {
    const lp = down ? this.coincDownLp : this.coincMidLp;
    if (!this.ctx || !lp) return;
    const t = Math.max(this.ctx.currentTime, time);

    // The whole voicing on the downbeat (low root and all); elsewhere a lighter one without the low root.
    const notes = chord.stack;
    const decay = down ? 0.78 : 0.54;
    const perNote = (down ? 0.062 : 0.052) * (voices >= 3 ? 1.25 : 1);
    for (let i = down ? 0 : 1; i < notes.length; i++) {
      this.tone(lp, t, notes[i], decay, perNote, i === 1 || i === 2 ? 'triangle' : 'sine', 0.014);
    }
    this.tone(dest, t, 118, down ? 0.34 : 0.24, down ? 0.36 : 0.24, 'sine', 0.002, 46, 0.1);
    this.noiseBurst(t, dest, 'highpass', 5200, 0.6, down ? 0.04 : 0.026, 0.004, 0.24);
  }

  /** A comet crossing a resonance node: a small glassy D–A chime that sits above the three voices. */
  private playResonance(time: number): void {
    const dest = this.sessionBus;
    if (!this.ctx || !dest) return;
    this.tone(dest, time, 2349.32, 0.3, 0.05, 'sine', 0.001);
    this.tone(dest, time, 1760, 0.16, 0.035, 'triangle', 0.001);
    this.tone(dest, time, 4698.64, 0.08, 0.012, 'sine', 0.001);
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
      if (sub > 0) this.tone(dest, t, chord.bass / 4 >= 40 ? chord.bass / 4 : chord.bass / 2, 0.7, sub, 'sine', 0.006);
      if (this.bossMusic) {
        this.tone(dest, t, MUSIC.rootHz / 4, 1.5, MUSIC.bossPedalGain, 'sine', 0.01);
        this.tone(dest, t, (MUSIC.rootHz / 4) * 3, 0.5, MUSIC.bossPedalGain * 0.14, 'triangle', 0.01);
      }
    }

    // The player is in the pocket: a fine tick rides every beat, and at the top an octave sparkle with it.
    const layer = this.layerBus;
    if (layer && this.intensity >= MUSIC.tickFrom) {
      const t = Math.max(this.now(), ev.time);
      const u = (this.intensity - MUSIC.tickFrom) / Math.max(1e-6, 1 - MUSIC.tickFrom);
      this.noiseBurst(t, layer, 'highpass', 9200, 0.7, 0.011 + 0.007 * u, 0.001, 0.028);
      if (this.intensity >= MUSIC.sparkleFrom && !muted) {
        this.tone(layer, t, freq * (ev.voice === 0 ? 4 : 2), 0.22, 0.02, 'sine', 0.001);
      }
    }

    if (ev.coincidence > 0 && Math.abs(ev.time - this.lastChordTime) > CHORD_DEDUP_WINDOW_SEC) {
      this.lastChordTime = ev.time;
      this.playCoincidenceChord(ev.time, ev.isDownbeat, ev.coincidence + 1, dest, chord);
    }
  }

  // -------------------------------------------------------------------------
  // SFX (manual actions and game events — immediate, on the SFX bus, zero closures)
  // -------------------------------------------------------------------------

  /**
   * Manual pulse. JUST rings a pentatonic note that climbs with the pulse
   * multiplier and gains overtones and sparkle on the way up; SUPER JUST
   * adds a rising D-major flourish on top; GOOD is the plain thump with a
   * quiet root; MISS is a dull, short thud.
   * @param level how far up the multiplier is after this pulse, in four steps (1..4)
   */
  sfxPulse(judge: 'super' | 'just' | 'good' | 'miss', level: number): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    if (judge === 'miss') {
      this.tone(dest, t, 124, 0.15, 0.2, 'sine', 0.002, 54, 0.1);
      this.noiseBurst(t, dest, 'lowpass', 620, 0.7, 0.045, 0.004, 0.1, 220);
    } else if (judge === 'good') {
      this.tone(dest, t, 168, 0.22, 0.3, 'sine', 0.002, 68, 0.12);
      this.tone(dest, t, PENTATONIC[0] / 2, 0.3, 0.075, 'sine', 0.003);
      this.tone(dest, t, PENTATONIC[0], 0.18, 0.03, 'triangle', 0.003);
      this.noiseBurst(t, dest, 'bandpass', 1400, 1.1, 0.07, 0.004, 0.13, 420);
    } else {
      const lv = Math.min(4, Math.max(1, Math.round(level)));
      const note = PENTATONIC[lv - 1];
      this.tone(dest, t, 220, 0.36, 0.4, 'sine', 0.002, 73.42, 0.16);
      this.tone(dest, t, note, 0.55, 0.17);
      this.tone(dest, t, note * 2, 0.32, 0.06);
      this.tone(dest, t + 0.03, note * 1.5, 0.4, 0.05, 'triangle', 0.003);
      this.noiseBurst(t, dest, 'highpass', 6500, 0.7, 0.06, 0.002, 0.2);
      this.noiseBurst(t, dest, 'bandpass', 700, 0.9, 0.09, 0.004, 0.22, 2600);
      if (lv >= 2) this.tone(dest, t + 0.012, note * 2, 0.6, 0.04);
      if (lv >= 3) {
        this.tone(dest, t + 0.024, note * 3, 0.5, 0.026, 'triangle');
        this.noiseBurst(t + 0.01, dest, 'highpass', 9000, 0.7, 0.035, 0.002, 0.3);
      }
      if (lv >= 4) {
        this.tone(dest, t + 0.06, PENTATONIC[5], 0.34, 0.04);
        this.tone(dest, t + 0.12, PENTATONIC[7], 0.5, 0.034);
        this.tone(dest, t + 0.03, note * 4, 0.4, 0.014);
      }
      if (judge === 'super') {
        for (let i = 0; i < SUPER_RISE.length; i++) {
          this.tone(dest, t + 0.02 + i * 0.032, SUPER_RISE[i], 0.5, 0.05, 'triangle');
        }
        this.tone(dest, t, 73.42, 0.5, 0.26, 'sine', 0.003, 55, 0.2);
        this.noiseBurst(t + 0.02, dest, 'highpass', 8000, 0.6, 0.05, 0.004, 0.42);
      }
    }
    this.inSfx = false;
  }

  /** @param weight 0 light (swarmers, mites) / 1 normal / 2 heavy */
  sfxKill(weight: number): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    if (t - this.lastKillSfx < 0.035) return;
    this.lastKillSfx = t;
    this.inSfx = true;
    const heavy = weight >= 2;
    const light = weight <= 0;
    const note = PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)] * (heavy ? 1 : 2);
    this.tone(dest, t, note, heavy ? 0.34 : light ? 0.08 : 0.13, heavy ? 0.1 : light ? 0.032 : 0.05, 'sine', 0.001);
    this.tone(dest, t, note * 2.76, 0.05, light ? 0.01 : 0.018, 'sine', 0.001);
    if (heavy) {
      this.tone(dest, t, 130, 0.3, 0.22, 'sine', 0.002, 52, 0.14);
      this.noiseBurst(t, dest, 'bandpass', 900, 0.8, 0.08, 0.003, 0.2, 300);
    }
    this.inSfx = false;
  }

  /**
   * The front of a manual pulse reaches an enemy: a light, dry tick. The wave crosses the
   * field off the beat, so the tick carries no pitch — it cannot clash with the song.
   */
  sfxWaveHit(count: number): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    if (t - this.lastWaveHitSfx < 0.03) return;
    this.lastWaveHitSfx = t;
    this.inSfx = true;
    const g = Math.min(1.8, 0.8 + 0.2 * count);
    this.noiseBurst(t, dest, 'bandpass', 3400, 2.2, 0.05 * g, 0.001, 0.045, 1500);
    this.noiseBurst(t, dest, 'highpass', 7200, 0.7, 0.022 * g, 0.001, 0.03);
    this.inSfx = false;
  }

  /**
   * A beat node throws its orb. One short pluck per orbit, in the key of the song and
   * always on the beat that fired it: A low and round, B glassy, C a soft bell.
   */
  sfxOrb(voice: number, downbeat: boolean): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    if (t - this.lastShotSfx[voice] < 0.03) return;
    this.lastShotSfx[voice] = t;
    this.inSfx = true;
    const g = downbeat ? 1.4 : 1;
    if (voice === 0) {
      this.tone(dest, t, 587.33, 0.12, 0.045 * g, 'triangle', 0.001, 293.66, 0.09);
      this.noiseBurst(t, dest, 'bandpass', 2400, 1.6, 0.03 * g, 0.001, 0.05, 900);
    } else if (voice === 1) {
      this.tone(dest, t, 1760, 0.08, 0.022 * g, 'sine', 0.001, 1174.66, 0.06);
      this.tone(dest, t, 880, 0.05, 0.012 * g, 'triangle', 0.001);
    } else {
      this.tone(dest, t, 739.99, 0.16, 0.03 * g, 'sine', 0.002, 493.88, 0.12);
      this.noiseBurst(t, dest, 'lowpass', 1400, 0.8, 0.02 * g, 0.002, 0.08, 500);
    }
    this.inSfx = false;
  }

  /** Orbit C's orb bursts where it lands. Unpitched: it happens off the beat and must not clash with the song. */
  sfxSplash(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    if (t - this.lastSplashSfx < 0.06) return;
    this.lastSplashSfx = t;
    this.inSfx = true;
    this.noiseBurst(t, dest, 'bandpass', 760, 0.9, 0.035, 0.003, 0.14, 260);
    this.inSfx = false;
  }

  /** A boss is about to act (one node crossing ahead): a single low blip that bends up into the tritone. */
  sfxBossTell(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 146.83, 0.2, 0.075, 'triangle', 0.004, 207.65, 0.12);
    this.noiseBurst(t, dest, 'bandpass', 900, 1.6, 0.03, 0.002, 0.07, 1800);
    this.inSfx = false;
  }

  /** COUNTER: a boss's attack broken by a SUPER JUST. A bright D major chord, struck all at once. */
  sfxCounter(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    for (let i = 0; i < COUNTER_CHORD.length; i++) {
      this.tone(dest, t + 0.004 * i, COUNTER_CHORD[i], 0.7, 0.07, i % 2 === 0 ? 'triangle' : 'sine');
    }
    this.tone(dest, t, 196, 0.4, 0.36, 'sine', 0.002, 73.42, 0.12);
    this.noiseBurst(t, dest, 'highpass', 6000, 0.7, 0.09, 0.001, 0.18);
    this.noiseBurst(t, dest, 'bandpass', 1200, 0.8, 0.1, 0.002, 0.12, 3400);
    this.inSfx = false;
  }

  /** A noise bolt leaves its Spire (or a boss): a short dry rasp, no pitch. */
  sfxNoiseShot(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    this.inSfx = true;
    this.noiseBurst(ctx.currentTime, dest, 'bandpass', 1500, 2.2, 0.05, 0.002, 0.09, 520);
    this.inSfx = false;
  }

  /** A JUST wave erases a noise bolt: a small snap. Unpitched — the wave reaches it off the beat. */
  sfxShotCancel(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    if (t - this.lastCancelSfx < 0.04) return;
    this.lastCancelSfx = t;
    this.inSfx = true;
    this.noiseBurst(t, dest, 'highpass', 4800, 0.8, 0.06, 0.001, 0.05);
    this.noiseBurst(t, dest, 'bandpass', 2300, 3.0, 0.04, 0.001, 0.035);
    this.inSfx = false;
  }

  /** Dissonance zones appear on the floor: a low breath of noise rising under the bar line. */
  sfxHazardArm(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    this.inSfx = true;
    this.noiseBurst(ctx.currentTime, dest, 'bandpass', 180, 1.4, 0.07, 0.02, 0.34, 420);
    this.inSfx = false;
  }

  /** The zones go off, one cycle later on the downbeat: a dull blast. */
  sfxHazard(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 110, 0.26, 0.22, 'sine', 0.002, 46, 0.16);
    this.noiseBurst(t, dest, 'lowpass', 900, 0.8, 0.12, 0.002, 0.2, 200);
    this.inSfx = false;
  }

  /** A Jammer breaks and the nodes it muted ring free: two bright notes up the scale. */
  sfxJamClear(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 880.0, 0.2, 0.07, 'triangle');
    this.tone(dest, t + 0.06, 1174.66, 0.3, 0.08, 'triangle');
    this.tone(dest, t + 0.06, 2349.32, 0.16, 0.025);
    this.inSfx = false;
  }

  /** Beat step: the heart darts. Air, no pitch. */
  sfxStep(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    this.inSfx = true;
    this.noiseBurst(ctx.currentTime, dest, 'bandpass', 700, 1.2, 0.04, 0.004, 0.12, 2600);
    this.inSfx = false;
  }

  /** The cards are dealt again. */
  sfxReroll(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    for (let i = 0; i < REROLL_ARP.length; i++) {
      this.tone(dest, t + i * 0.035, REROLL_ARP[i], 0.22, 0.06, 'triangle', 0.003);
    }
    this.noiseBurst(t, dest, 'highpass', 6500, 0.6, 0.03, 0.004, 0.18);
    this.inSfx = false;
  }

  /** A new attack sector is about to open: two low warning notes (the tritone the noise is made of). */
  sfxWarn(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 207.65, 0.14, 0.07, 'triangle', 0.004);
    this.tone(dest, t + 0.2, 207.65, 0.2, 0.07, 'triangle', 0.004);
    this.tone(dest, t, 103.83, 0.36, 0.08, 'sine', 0.004);
    this.inSfx = false;
  }

  /** A stage opens: the resonance nodes ring in, one bright note each. */
  sfxStage(nodes: number): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    const limit = Math.min(3, nodes);
    for (let i = 0; i < limit; i++) {
      this.tone(dest, t + i * 0.11, STAGE_NOTES[i], 0.7, 0.07);
      this.tone(dest, t + i * 0.11, STAGE_NOTES[i] * 2, 0.3, 0.025, 'triangle');
    }
    this.inSfx = false;
  }

  /** Every stage cleared: a rising D major run that lands on a wide chord. */
  sfxVictory(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    for (let i = 0; i < VICTORY_RUN.length; i++) {
      this.tone(dest, t + i * 0.09, VICTORY_RUN[i], 0.5, 0.07, 'triangle', 0.004);
    }
    for (let i = 0; i < VICTORY_CHORD.length; i++) {
      this.tone(dest, t + 0.72, VICTORY_CHORD[i], 2.4, 0.055, i % 2 === 0 ? 'triangle' : 'sine', 0.02);
    }
    this.inSfx = false;
  }

  /** A Splitter cracking into Mites. */
  sfxSplit(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 880, 0.12, 0.05, 'triangle', 0.001, 1479.98, 0.08);
    this.noiseBurst(t, dest, 'highpass', 4200, 0.9, 0.05, 0.001, 0.09);
    this.inSfx = false;
  }

  /** The boss arrives: a low dissonant swell (the tritone against D). */
  sfxBossArrive(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(300, t);
    lp.frequency.exponentialRampToValueAtTime(1400, t + 1.1);
    lp.connect(dest);
    this.tone(lp, t, 73.42, 1.4, 0.16, 'sawtooth', 0.5);
    this.tone(lp, t, 103.83, 1.3, 0.12, 'sawtooth', 0.6);
    this.tone(dest, t, 36.71, 1.6, 0.3, 'sine', 0.3);
    this.noiseBurst(t, dest, 'bandpass', 240, 0.8, 0.07, 0.6, 0.9, 900);
    this.inSfx = false;
  }

  /** The boss calls a flight of Swarmers. */
  sfxBossSummon(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 207.65, 0.3, 0.07, 'sawtooth', 0.01, 146.83, 0.22);
    this.tone(dest, t, 103.83, 0.34, 0.14, 'sine', 0.01, 73.42, 0.22);
    this.noiseBurst(t, dest, 'bandpass', 1800, 1.4, 0.05, 0.01, 0.2, 500);
    this.inSfx = false;
  }

  /** The boss breaks: the dissonance resolves into a wide D major. */
  sfxBossDown(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    this.tone(dest, t, 110, 0.9, 0.5, 'sine', 0.002, 30, 0.5);
    this.noiseBurst(t, dest, 'lowpass', 2400, 0.7, 0.22, 0.004, 0.7, 180);
    this.noiseBurst(t + 0.05, dest, 'highpass', 5200, 0.6, 0.07, 0.01, 0.9);
    for (let i = 0; i < BOSS_DOWN_CHORD.length; i++) {
      this.tone(dest, t + 0.12 + i * 0.045, BOSS_DOWN_CHORD[i], 1.6, 0.06, i % 2 === 0 ? 'triangle' : 'sine', 0.01);
    }
    this.inSfx = false;
  }

  sfxCoreHit(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(520, t);
    lp.frequency.exponentialRampToValueAtTime(140, t + 0.4);
    lp.connect(dest);
    // A minor-second cluster: the one deliberately sour sound in the game.
    this.tone(lp, t, 82.41, 0.46, 0.2, 'sawtooth', 0.003);
    this.tone(lp, t, 87.31, 0.46, 0.2, 'sawtooth', 0.003);
    this.tone(dest, t, 62, 0.4, 0.34, 'sine', 0.002, 34, 0.22);
    this.noiseBurst(t, dest, 'lowpass', 1800, 0.7, 0.16, 0.002, 0.2, 240);
    this.inSfx = false;
  }

  sfxCard(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    for (let i = 0; i < CARD_ARP.length; i++) {
      this.tone(dest, t + i * 0.05, CARD_ARP[i], 0.4, 0.085, 'triangle', 0.004);
    }
    this.noiseBurst(t, dest, 'highpass', 7000, 0.6, 0.03, 0.01, 0.3);
    this.inSfx = false;
  }

  sfxWaveClear(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    for (let i = 0; i < CLEAR_ARP.length; i++) {
      this.tone(dest, t + i * 0.035, CLEAR_ARP[i], 0.85, 0.07, 'sine', 0.008);
    }
    this.inSfx = false;
  }

  sfxStart(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    for (let i = 0; i < START_NOTES.length; i++) {
      this.tone(dest, t + i * 0.012, START_NOTES[i], 1.1, 0.06, 'sine', 0.22);
    }
    this.noiseBurst(t, dest, 'bandpass', 500, 0.8, 0.05, 0.25, 0.5, 3600);
    this.inSfx = false;
  }

  sfxGameOver(): void {
    const ctx = this.ctx;
    const dest = this.sfxBus;
    if (!ctx || !dest) return;
    const t = ctx.currentTime;
    this.inSfx = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1500, t);
    lp.connect(dest);
    for (let i = 0; i < GAMEOVER_FALL.length; i++) {
      this.tone(lp, t + i * 0.17, GAMEOVER_FALL[i], 1.3, 0.1, 'triangle', 0.01);
      this.tone(lp, t + i * 0.17, GAMEOVER_FALL[i] / 2, 1.0, 0.06, 'sine', 0.01);
    }
    this.tone(dest, t, 73.42, 1.6, 0.3, 'sine', 0.01, 30, 1.2);
    this.inSfx = false;
  }
}

export { VOICE_COUNT };
export type { BeatEvent };
