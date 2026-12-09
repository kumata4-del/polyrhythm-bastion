import { expect } from 'vitest';
import { BALANCE, BOSS, ENEMY_SPECS, KIND, MAX_BEATS, MIN_CYCLE_SEC, SECTORS, STAGES, TWO_PI } from '../src/game/config';
import {
  burstDamageMult,
  burstKnockback,
  burstRadius,
  cadenceFactor,
  cadenceSec,
  crescendoMult,
  cycleSecAt,
  guardDamage,
  guardKnockback,
  guardRadius,
  orbCount,
  orbDamage,
  orbPierce,
  orbRadius,
  orbSpeed,
  pulseDamageMult,
  pulseRadiusMult,
  shatterMult,
  slowFactor,
  slowSec,
  splashRadius,
  type CardDef,
  type OfferContext,
  type RunStats,
} from '../src/game/sim/cards';
import { LAST_WAVE, stageOf, telegraphSecAt, waveInStage, type WavePlan } from '../src/game/sim/waves';

/** Checks shared by the property tests: what any run's stats, any card on offer and any wave plan must satisfy. */

const C = BALANCE.cards;

export const positive = (x: number): void => {
  expect(Number.isFinite(x)).toBe(true);
  expect(x).toBeGreaterThan(0);
};

/** Everything the weapons read from the stats must stay a usable number. */
export function expectSaneStats(s: RunStats): void {
  for (let v = 0; v < 3; v++) {
    positive(orbDamage(s, v, false));
    positive(orbDamage(s, v, true));
    expect(orbDamage(s, v, true)).toBeGreaterThan(orbDamage(s, v, false));
    positive(orbSpeed(s, v));
    positive(orbRadius(s, v));
    positive(orbCount(s, v));
    expect(Number.isInteger(orbCount(s, v))).toBe(true);
    expect(Number.isInteger(orbPierce(s, v))).toBe(true);
    expect(orbPierce(s, v)).toBeGreaterThanOrEqual(0);
  }
  // Orbit A's orb always passes through at least one enemy.
  expect(orbPierce(s, 0)).toBeGreaterThanOrEqual(1);
  positive(splashRadius(s));
  positive(slowSec(s));
  expect(slowFactor(s)).toBeGreaterThan(0);
  expect(slowFactor(s)).toBeLessThan(1);
  positive(pulseDamageMult(s));
  positive(pulseRadiusMult(s));
  positive(burstDamageMult(s));
  positive(burstRadius(s));
  positive(burstKnockback(s));
  positive(guardRadius(s));
  positive(guardKnockback(s));
  expect(guardDamage(s)).toBeGreaterThanOrEqual(0);
  expect(Number.isFinite(guardDamage(s))).toBe(true);
  positive(s.cycleSec);
  // Accelerando: the cycle is exactly what its level says, and never under the floor.
  expect(s.cycleSec).toBe(cycleSecAt(s.tempoLevel));
  expect(s.cycleSec).toBeGreaterThanOrEqual(MIN_CYCLE_SEC);
  expect(shatterMult(s)).toBeGreaterThanOrEqual(1);
  expect(Number.isFinite(shatterMult(s))).toBe(true);
  expect(cadenceSec(s)).toBeGreaterThanOrEqual(0);
  expect(cadenceFactor(s)).toBeGreaterThanOrEqual(0);
  expect(cadenceFactor(s)).toBeLessThanOrEqual(1);
  for (const streak of [0, C.crescendoStreak - 1, C.crescendoStreak, C.crescendoPeakStreak, 500]) {
    expect(crescendoMult(s, streak)).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(crescendoMult(s, streak))).toBe(true);
  }
}

/** A card on the table must still have room to be taken. */
export function expectOfferable(card: CardDef, ctx: OfferContext): void {
  const s = ctx.stats;
  switch (card.kind) {
    case 'beat':
      expect(card.voice).toBeDefined();
      expect(ctx.voices[card.voice as number].enabled).toBe(true);
      expect(ctx.voices[card.voice as number].n).toBeLessThan(MAX_BEATS);
      break;
    case 'unlock':
      expect(ctx.wave).toBeGreaterThanOrEqual(C.unlockFromWave);
      expect(ctx.voices[card.voice as number].enabled).toBe(false);
      break;
    case 'power':
      expect(s.powerLevel).toBeLessThan(C.powerMaxLevel);
      break;
    case 'orb':
      expect(ctx.voices[card.voice as number].enabled).toBe(true);
      expect(s.orbLevel[card.voice as number]).toBeLessThan(C.orbMaxLevel[card.voice as number]);
      break;
    case 'pulse':
      expect(s.pulseLevel).toBeLessThan(C.pulseMaxLevel);
      break;
    case 'burst':
      expect(s.burstLevel).toBeLessThan(C.burstMaxLevel);
      break;
    case 'guard':
      expect(s.guardLevel).toBeLessThan(C.guardMaxLevel);
      break;
    case 'tempo':
      expect(s.tempoLevel).toBeLessThan(C.accelMaxLevel);
      // The step on offer is a real one: still above the floor.
      expect(BALANCE.cycleSec * Math.pow(C.accelMult, s.tempoLevel + 1)).toBeGreaterThanOrEqual(MIN_CYCLE_SEC);
      break;
    case 'shatter':
      // It answers orbit C's slow: no use before that orbit is awake.
      expect(ctx.voices[2].enabled).toBe(true);
      expect(s.shatterLevel).toBeLessThan(C.shatterMaxLevel);
      break;
    case 'cadence':
      expect(ctx.wave).toBeGreaterThanOrEqual(C.cadenceFromWave);
      expect(s.cadenceLevel).toBeLessThan(C.cadenceMaxLevel);
      break;
    case 'crescendo':
      expect(s.crescendoLevel).toBeLessThan(C.crescendoMaxLevel);
      break;
    default: {
      // A new kind of card must be added here (and to the previews) before it can be offered.
      const unknown: never = card.kind;
      throw new Error(`unchecked card kind: ${String(unknown)}`);
    }
  }
}

function angularGap(a: number, b: number): number {
  const d = Math.abs(a - b) % TWO_PI;
  return d > Math.PI ? TWO_PI - d : d;
}

/** Everything a wave plan promises the game, for any wave number and any roll of the dice. */
export function expectSaneWave(w: WavePlan, index: number): void {
  expect(w.index).toBe(index);
  expect(w.waveInStage).toBe(waveInStage(index));
  expect(w.stage).toBe(stageOf(index));
  expect(w.spawns.length).toBeGreaterThan(0);

  // In time order, and nothing before its sector has had its warning.
  for (let i = 0; i < w.spawns.length; i++) {
    const s = w.spawns[i];
    expect(Number.isFinite(s.t)).toBe(true);
    expect(Number.isFinite(s.theta)).toBe(true);
    expect(Number.isFinite(s.depth)).toBe(true);
    expect(s.depth).toBeGreaterThanOrEqual(0);
    expect(ENEMY_SPECS[s.kind]).toBeDefined();
    if (i > 0) expect(s.t).toBeGreaterThanOrEqual(w.spawns[i - 1].t);
  }
  // Each stage has its own warning time (shorter later), and the plan honours it.
  const telegraph = telegraphSecAt(w.stage);
  expect(w.spawns[0].t).toBeGreaterThanOrEqual(telegraph);
  expect(w.duration).toBe(w.spawns[w.spawns.length - 1].t);

  expect(w.sectors.length).toBeGreaterThan(0);
  for (let p = 0; p < w.sectors.length; p++) {
    const ph = w.sectors[p];
    expect(ph.t0).toBeLessThanOrEqual(ph.t1);
    expect(ph.dirs.length).toBeGreaterThanOrEqual(1);
    expect(ph.dirs.length).toBeLessThanOrEqual(SECTORS.maxDirsPerPhase);
    for (const d of ph.dirs) expect(Number.isFinite(d)).toBe(true);
    expect(ph.t0).toBeGreaterThanOrEqual(telegraph);
    // Sectors open one after another …
    if (p > 0) expect(ph.t0).toBeGreaterThan(w.sectors[p - 1].t0);
    // … and the telegraph slots a phase uses (shared with the one two before it) are free by the time its warning starts.
    if (p > 1) expect(ph.t0 - telegraph).toBeGreaterThan(w.sectors[p - 2].t1);
  }

  // The warning is honest: every enemy enters through a sector that is lit at that moment, inside its arc.
  for (const s of w.spawns) {
    const home = w.sectors.find((ph) => s.t >= ph.t0 - 1e-9 && s.t <= ph.t1 + 1e-9 && ph.dirs.some((d) => angularGap(d, s.theta) <= SECTORS.halfWidth + 1e-9));
    expect(home, `spawn at t=${s.t} theta=${s.theta}`).toBeDefined();
  }

  // Scaling stays usable.
  expect(Number.isFinite(w.hpMult)).toBe(true);
  expect(w.hpMult).toBeGreaterThanOrEqual(1);
  expect(Number.isFinite(w.speedMult)).toBe(true);
  expect(w.speedMult).toBeGreaterThanOrEqual(1);
  expect(w.speedMult).toBeLessThanOrEqual(1.45 * Math.max(...STAGES.speedFactor) + 1e-9);

  // The fifth wave of a stage carries its boss; the others carry none.
  const bosses = w.spawns.filter((s) => ENEMY_SPECS[s.kind].boss);
  if (w.waveInStage === BOSS.everyWaves) {
    expect(w.boss).not.toBeNull();
    expect(bosses.length).toBe(w.boss === KIND.prism ? 2 : 1);
    for (const b of bosses) expect(b.kind).toBe(w.boss);
    if (w.boss === KIND.prism) expect(angularGap(bosses[0].theta, bosses[1].theta)).toBeCloseTo(Math.PI, 6);
  } else {
    expect(w.boss).toBeNull();
    expect(bosses.length).toBe(0);
  }
  // Past the last stage the run is the Encore; only there does a boss come back tougher.
  expect(w.encore).toBe(index > LAST_WAVE);
  expect(Number.isFinite(w.bossHpMult)).toBe(true);
  expect(w.bossHpMult).toBeGreaterThanOrEqual(1);
  if (!w.encore || w.boss === null) expect(w.bossHpMult).toBe(1);
}
