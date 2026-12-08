import type { VoiceCfg, VoiceIndex } from '../config';

export const VOICE_COUNT = 3;
const COINCIDENCE_EPS = 1e-6;
/** A voice re-based by a config change never sounds closer than this to its own last scheduled beat. */
const MIN_BEAT_GAP_SEC = 1e-6;

export interface PhaseConfig {
  cycleSec: number;
  voices: readonly VoiceCfg[];
}

export interface BeatEvent {
  voice: VoiceIndex;
  beatIndex: number;
  /** Which cycle since the clock started (0, 1, 2 …): what the music's slow changes are counted in. */
  cycle: number;
  /** Position inside the shared cycle, 0..1. */
  cyclePos: number;
  /** AudioContext time at which the beat sounds. */
  time: number;
  isDownbeat: boolean;
  /** Number of OTHER enabled voices striking at the same instant. */
  coincidence: number;
}

export interface NearestBeat {
  /** Signed seconds to the nearest beat (positive = the beat is still ahead). */
  delta: number;
  voice: VoiceIndex;
  /**
   * Seconds between the two beats (of any voice) that bracket the queried
   * time: how much room there is to be early or late before the press belongs
   * to the neighbouring beat instead. 0 when the time sits exactly on a beat.
   */
  gap: number;
}

export interface NearestResonance {
  /** Signed seconds to the nearest resonance node crossing (positive = still ahead). */
  delta: number;
  /** Which node (0 = the one at the head of the cycle). */
  index: number;
  /** Seconds between two consecutive crossings. */
  interval: number;
}

function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

function cloneConfig(cfg: PhaseConfig): PhaseConfig {
  const voices: VoiceCfg[] = [];
  for (let i = 0; i < VOICE_COUNT; i++) {
    const v = cfg.voices[i];
    const n = v ? Math.round(v.n) : 4;
    voices.push({ n: n >= 1 ? n : 4, enabled: Boolean(v && v.enabled) });
  }
  return { cycleSec: Math.max(0.1, cfg.cycleSec), voices };
}

function countCoincidence(cfg: PhaseConfig, voiceIdx: number, beatIndex: number, n: number): number {
  const pos = beatIndex / n;
  let count = 0;
  for (let j = 0; j < VOICE_COUNT; j++) {
    if (j === voiceIdx) continue;
    const vj = cfg.voices[j];
    if (!vj.enabled) continue;
    const l = Math.round(pos * vj.n);
    if (l >= 0 && l < vj.n && Math.abs(pos - l / vj.n) <= COINCIDENCE_EPS) count++;
  }
  return count;
}

/**
 * Phase-continuous polyrhythm clock. All voices share one cycle; voice i
 * divides it into n_i equal beats. Pure logic: it never touches AudioContext,
 * the caller feeds it timestamps.
 */
export class PhaseModel {
  private config: PhaseConfig;
  private started = false;
  private anchorTime = 0;
  private anchorPhase = 0;
  private nextBeatAbs = [0, 0, 0];
  private lastScheduledBeatTime = [-Infinity, -Infinity, -Infinity];
  private pending: BeatEvent[] = [];
  /** Resonance nodes per cycle: evenly spaced instants, the first at the head of the cycle. */
  private resonance = 1;
  private nextResAbs = 0;
  private lastScheduledRes = -Infinity;

  constructor(cfg: PhaseConfig) {
    this.config = cloneConfig(cfg);
  }

  start(t0: number, cfg?: PhaseConfig): void {
    if (cfg) this.config = cloneConfig(cfg);
    this.started = true;
    this.anchorTime = t0;
    this.anchorPhase = 0;
    this.nextBeatAbs = [0, 0, 0];
    this.lastScheduledBeatTime = [-Infinity, -Infinity, -Infinity];
    this.nextResAbs = 0;
    this.lastScheduledRes = -Infinity;
  }

  reset(): void {
    this.started = false;
    this.anchorTime = 0;
    this.anchorPhase = 0;
    this.nextBeatAbs = [0, 0, 0];
    this.lastScheduledBeatTime = [-Infinity, -Infinity, -Infinity];
    this.nextResAbs = 0;
    this.lastScheduledRes = -Infinity;
  }

  isStarted(): boolean {
    return this.started;
  }

  getConfig(): PhaseConfig {
    return cloneConfig(this.config);
  }

  /** Cycles elapsed since start (unbounded). */
  phaseAt(t: number): number {
    if (!this.started || t <= this.anchorTime) return this.anchorPhase;
    return this.anchorPhase + (t - this.anchorTime) / this.config.cycleSec;
  }

  /** Position inside the current cycle, 0..1. */
  cyclePosAt(t: number): number {
    const p = this.phaseAt(t);
    if (p <= 0) return 0;
    const frac = p - Math.floor(p);
    return frac >= 1 ? 0 : frac;
  }

  /** Analytic distance to the nearest beat of any enabled voice. */
  nearestBeat(t: number): NearestBeat | null {
    if (!this.started) return null;
    const cycle = this.config.cycleSec;
    const phase = this.anchorPhase + (t - this.anchorTime) / cycle;
    let best: NearestBeat | null = null;
    // Latest beat at or before t, earliest beat at or after t, over every voice.
    let behind = Infinity;
    let ahead = Infinity;
    for (let i = 0; i < VOICE_COUNT; i++) {
      const v = this.config.voices[i];
      if (!v.enabled) continue;
      const x = phase * v.n;
      const k = Math.max(0, Math.round(x));
      const delta = ((k - x) / v.n) * cycle;
      if (!best || Math.abs(delta) < Math.abs(best.delta)) {
        best = { delta, voice: i as VoiceIndex, gap: 0 };
      }
      const beatSec = cycle / v.n;
      behind = Math.min(behind, (x - Math.floor(x + 1e-9)) * beatSec);
      ahead = Math.min(ahead, (Math.ceil(x - 1e-9) - x) * beatSec);
    }
    if (best) best.gap = Math.max(0, behind) + Math.max(0, ahead);
    return best;
  }

  /**
   * Signed seconds to the nearest instant at which two or more enabled voices
   * strike together (positive = still ahead), or null with fewer than two
   * voices. Voices dividing the cycle into n_i and n_j beats meet gcd(n_i, n_j)
   * times per cycle, evenly spaced.
   */
  nearestCoincidence(t: number): number | null {
    if (!this.started) return null;
    const cycle = this.config.cycleSec;
    const phase = this.anchorPhase + (t - this.anchorTime) / cycle;
    const voices = this.config.voices;
    let best: number | null = null;
    for (let i = 0; i < VOICE_COUNT; i++) {
      if (!voices[i].enabled) continue;
      for (let j = i + 1; j < VOICE_COUNT; j++) {
        if (!voices[j].enabled) continue;
        const g = gcd(voices[i].n, voices[j].n);
        const x = phase * g;
        const k = Math.max(0, Math.round(x));
        const delta = ((k - x) / g) * cycle;
        if (best === null || Math.abs(delta) < Math.abs(best)) best = delta;
      }
    }
    return best;
  }

  getResonance(): number {
    return this.resonance;
  }

  /**
   * Change how many resonance nodes the cycle carries. The phase is untouched;
   * crossings already handed to the scheduler are not repeated.
   */
  setResonance(count: number, atTime: number): void {
    const n = Math.max(1, Math.round(count));
    if (n === this.resonance) return;
    this.resonance = n;
    if (!this.started) return;
    const from = Math.max(atTime, this.lastScheduledRes);
    const phase = this.anchorPhase + Math.max(0, from - this.anchorTime) / this.config.cycleSec;
    this.nextResAbs = Math.ceil((phase + 1e-6) * n - 1e-9);
  }

  /** Analytic distance to the nearest resonance node crossing. */
  nearestResonance(t: number): NearestResonance | null {
    if (!this.started) return null;
    const cycle = this.config.cycleSec;
    const n = this.resonance;
    const x = (this.anchorPhase + (t - this.anchorTime) / cycle) * n;
    const k = Math.max(0, Math.round(x));
    return { delta: ((k - x) / n) * cycle, index: k % n, interval: cycle / n };
  }

  /** Emit every resonance crossing up to `horizon`, in time order. */
  scheduleResonanceUntil(horizon: number, onCross: (time: number, index: number) => void): void {
    if (!this.started) return;
    const n = this.resonance;
    let guard = 0;
    while (guard++ < 256) {
      const m = this.nextResAbs;
      let time = this.anchorTime + (m / n - this.anchorPhase) * this.config.cycleSec;
      if (time > horizon + 1e-12) break;
      // Strictly rising, like the beats (see scheduleUntil).
      if (time < this.lastScheduledRes + MIN_BEAT_GAP_SEC) time = this.lastScheduledRes + MIN_BEAT_GAP_SEC;
      this.lastScheduledRes = time;
      this.nextResAbs = m + 1;
      onCross(time, m % n);
    }
  }

  /**
   * Swap in a new config at `atTime` without a discontinuity: accumulated
   * phase is flushed under the old tempo first, and voices whose division
   * changed resume from the next beat that has not already been scheduled.
   */
  updateConfig(next: PhaseConfig, atTime: number): boolean {
    const nextCfg = cloneConfig(next);
    const oldCfg = this.config;

    let same = Math.abs(oldCfg.cycleSec - nextCfg.cycleSec) <= 1e-12;
    for (let c = 0; same && c < VOICE_COUNT; c++) {
      if (oldCfg.voices[c].n !== nextCfg.voices[c].n || oldCfg.voices[c].enabled !== nextCfg.voices[c].enabled) {
        same = false;
      }
    }
    if (same) return false;

    if (!this.started) {
      this.config = nextCfg;
      return true;
    }

    const tEff = atTime > this.anchorTime ? atTime : this.anchorTime;
    const dt = tEff - this.anchorTime;
    if (dt > 0) {
      this.anchorPhase += dt / oldCfg.cycleSec;
      this.anchorTime = tEff;
    }

    this.config = nextCfg;

    for (let v = 0; v < VOICE_COUNT; v++) {
      const oldV = oldCfg.voices[v];
      const newV = nextCfg.voices[v];
      if (!newV.enabled) continue;
      if (oldV.n !== newV.n || !oldV.enabled) {
        // The first beat of the new division at or after the switch …
        let m = Math.ceil(this.anchorPhase * newV.n - 1e-9);
        // … but never one this voice has already sounded, nor one on top of it: the test is
        // made in time, the unit the beats were handed out in, so no rounding of the phase can
        // let the same instant through twice.
        const last = this.lastScheduledBeatTime[v];
        let guard = 0;
        while (guard++ < 4096 && this.anchorTime + (m / newV.n - this.anchorPhase) * nextCfg.cycleSec <= last + MIN_BEAT_GAP_SEC) m++;
        this.nextBeatAbs[v] = m;
      }
    }
    return true;
  }

  /** Emit every beat up to `horizon`, in time order. */
  scheduleUntil(horizon: number, onBeat: (ev: BeatEvent) => void): void {
    if (!this.started) return;
    const cfg = this.config;
    const pending = this.pending;
    pending.length = 0;

    for (let i = 0; i < VOICE_COUNT; i++) {
      const v = cfg.voices[i];
      if (!v.enabled) continue;
      const n = v.n;
      let guard = 0;
      while (guard++ < 4096) {
        const m = this.nextBeatAbs[i];
        const cycleIndex = Math.floor(m / n);
        const beatIndex = m - cycleIndex * n;
        const cyclePos = beatIndex / n;
        let evTime = this.anchorTime + (cycleIndex + cyclePos - this.anchorPhase) * cfg.cycleSec;
        if (evTime > horizon + 1e-12) break;
        // A voice's beats are handed out in strictly rising time. This only bites for a beat that
        // was already overdue when the tempo changed (its place under the new tempo can fall
        // before the beat ahead of it): it is stamped just after that one instead.
        const floor = this.lastScheduledBeatTime[i] + MIN_BEAT_GAP_SEC;
        if (evTime < floor) evTime = floor;

        pending.push({
          voice: i as VoiceIndex,
          beatIndex,
          cycle: cycleIndex,
          cyclePos,
          time: evTime,
          isDownbeat: beatIndex === 0,
          coincidence: countCoincidence(cfg, i, beatIndex, n),
        });
        this.lastScheduledBeatTime[i] = evTime;
        this.nextBeatAbs[i] = m + 1;
      }
    }

    if (pending.length > 1) {
      pending.sort((a, b) => {
        const d = a.time - b.time;
        return Math.abs(d) > 1e-9 ? d : a.voice - b.voice;
      });
    }
    for (let b = 0; b < pending.length; b++) onBeat(pending[b]);
  }
}
