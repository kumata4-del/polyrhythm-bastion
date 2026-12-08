import fc from 'fast-check';
import { MAX_BEATS, type VoiceCfg } from '../src/game/config';
import type { PhaseConfig } from '../src/game/audio/phaseModel';

/** Small deterministic PRNG, so a failing wave or card roll can be replayed from its seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const seedArb = fc.integer({ min: 0, max: 0x7fffffff });

const voiceArb = fc.record({ n: fc.integer({ min: 1, max: MAX_BEATS }), enabled: fc.boolean() });

/** Any three voices with at least one sounding. */
export const voicesArb: fc.Arbitrary<VoiceCfg[]> = fc
  .tuple(voiceArb, voiceArb, voiceArb)
  .map((vs) => vs.map((v) => ({ ...v })))
  .filter((vs) => vs.some((v) => v.enabled));

/** Cycle lengths well past what the game can reach (2.0 … 3.2 s) on both sides. */
export const cycleArb = fc.double({ min: 1, max: 6, noNaN: true });

export const configArb: fc.Arbitrary<PhaseConfig> = fc.record({ cycleSec: cycleArb, voices: voicesArb });

/** AudioContext start times: a fresh context, and one that has been open for a long while. */
export const startArb = fc.oneof(fc.double({ min: 0, max: 2, noNaN: true }), fc.double({ min: 0, max: 5000, noNaN: true }));

export function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}
