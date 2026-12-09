import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ARENA, BALANCE, ENEMY_SPECS, HAZARD, JAMMER, KIND, KNOCK, MAX_BEATS, MAX_HAZARDS, MAX_NOISE_SHOTS, NOISE_SHOT, RING_SPECS, SECTORS, STAGES, TWO_PI } from '../src/game/config';
import {
  addKnockStress,
  canCancelNoiseShot,
  decayKnockStress,
  hazardExit,
  hazardHits,
  hazardProgress,
  holdsHere,
  isGateNode,
  jamTarget,
  knockbackFactor,
  layHazards,
  placeHazard,
  telegraphSlot,
  type HazardSpot,
  type Judgement,
} from '../src/game/sim/rules';
import { buildWave, LAST_WAVE, telegraphSecAt } from '../src/game/sim/waves';
import { mulberry32, seedArb } from './support';

const judgeArb = fc.constantFrom<Judgement>('super', 'just', 'good', 'miss');
const coord = fc.double({ min: -30, max: 30, noNaN: true });

// ---------------------------------------------------------------------------
// Bracing: a wave that pushes an enemy makes the next one push less
// ---------------------------------------------------------------------------

describe('bracing', () => {
  it('the knockback factor stays inside [minFactor, 1] and never rises with more stress', () => {
    fc.assert(
      fc.property(fc.double({ min: -5, max: 50, noNaN: true }), fc.double({ min: 0, max: 20, noNaN: true }), (stress, more) => {
        const a = knockbackFactor(stress);
        const b = knockbackFactor(stress + more);
        expect(a).toBeGreaterThanOrEqual(KNOCK.minFactor);
        expect(a).toBeLessThanOrEqual(1);
        expect(b).toBeLessThanOrEqual(a);
      }),
    );
    // A rested enemy is pushed in full.
    expect(knockbackFactor(0)).toBe(1);
    expect(knockbackFactor(KNOCK.maxStress)).toBeGreaterThanOrEqual(KNOCK.minFactor);
  });

  it('stress only ever fades with time, never below zero, and the fade does not depend on how the time is cut', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: KNOCK.maxStress, noNaN: true }), fc.double({ min: 0, max: 30, noNaN: true }), fc.double({ min: 0, max: 30, noNaN: true }), (stress, a, b) => {
        const once = decayKnockStress(stress, a);
        expect(once).toBeGreaterThanOrEqual(0);
        expect(once).toBeLessThanOrEqual(stress);
        expect(decayKnockStress(stress, a + b)).toBeLessThanOrEqual(once);
        // Frame-rate independent: two steps are one step of their sum.
        expect(decayKnockStress(once, b)).toBeCloseTo(decayKnockStress(stress, a + b), 9);
        // A paused frame changes nothing.
        expect(decayKnockStress(stress, 0)).toBe(stress);
      }),
    );
  });

  it('whatever waves arrive and however long the gaps, stress stays inside [0, maxStress]', () => {
    const step = fc.record({ hit: fc.boolean(), wait: fc.double({ min: 0, max: 8, noNaN: true }) });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 200 }), (steps) => {
        let stress = 0;
        for (const s of steps) {
          stress = decayKnockStress(stress, s.wait);
          if (s.hit) {
            const before = stress;
            stress = addKnockStress(stress);
            expect(stress).toBeGreaterThanOrEqual(before);
          }
          expect(stress).toBeGreaterThanOrEqual(0);
          expect(stress).toBeLessThanOrEqual(KNOCK.maxStress);
          expect(knockbackFactor(stress)).toBeGreaterThanOrEqual(KNOCK.minFactor);
        }
      }),
    );
  });

  it('the constants leave room: one wave already braces, and the floor is above zero', () => {
    expect(KNOCK.gain).toBeGreaterThan(0);
    expect(KNOCK.decaySec).toBeGreaterThan(0);
    expect(KNOCK.minFactor).toBeGreaterThan(0);
    expect(KNOCK.minFactor).toBeLessThan(1);
    expect(knockbackFactor(addKnockStress(0))).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------------------
// Noise bolts
// ---------------------------------------------------------------------------

describe('noise bolts', () => {
  it('only a JUST or a SUPER JUST erases one', () => {
    fc.assert(
      fc.property(judgeArb, (judge) => {
        expect(canCancelNoiseShot(judge)).toBe(judge === 'super' || judge === 'just');
      }),
    );
  });

  it('a bolt can be seen coming and can be outrun', () => {
    expect(NOISE_SHOT.speed).toBeGreaterThan(0);
    expect(NOISE_SHOT.fanSpeed).toBeGreaterThan(0);
    // Slower than the heart at a run would be a non-threat; much faster could not be read.
    expect(NOISE_SHOT.fanSpeed).toBeLessThanOrEqual(NOISE_SHOT.speed);
    expect(NOISE_SHOT.speed).toBeLessThanOrEqual(4.0);
    expect(NOISE_SHOT.damage).toBe(1);
    expect(MAX_NOISE_SHOTS).toBeGreaterThanOrEqual(48);
    // Every kind that shoots waits in place (inside the arena) and gives up after a finite time.
    for (const spec of ENEMY_SPECS) {
      if (spec.shoot <= 0) continue;
      expect(Number.isInteger(spec.shoot)).toBe(true);
      expect(spec.hold).toBeGreaterThan(0);
      expect(Number.isFinite(spec.hold)).toBe(true);
      expect(spec.holdMin).toBeLessThanOrEqual(spec.holdMax);
      expect(spec.holdMin).toBeGreaterThan(BALANCE.coreRadius);
      expect(spec.holdMax).toBeLessThan(ARENA.radius);
    }
    expect(ENEMY_SPECS[KIND.spire].shoot).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Dissonance zones
// ---------------------------------------------------------------------------

describe('dissonance zones', () => {
  it('a zone is always placed inside the heart\'s room, wherever it was asked for', () => {
    const anywhere = fc.oneof(coord, fc.constantFrom(NaN, Infinity, -Infinity));
    fc.assert(
      fc.property(anywhere, anywhere, (x, z) => {
        const out = { x: 99, z: 99 };
        placeHazard(x, z, out);
        expect(Number.isFinite(out.x)).toBe(true);
        expect(Number.isFinite(out.z)).toBe(true);
        expect(Math.hypot(out.x, out.z)).toBeLessThanOrEqual(ARENA.moveRadius + 1e-9);
        // One already inside is left where it is.
        if (Number.isFinite(x) && Number.isFinite(z) && Math.hypot(x, z) <= ARENA.moveRadius) {
          expect(out.x).toBeCloseTo(x, 12);
          expect(out.z).toBeCloseTo(z, 12);
        }
      }),
    );
  });

  it('progress runs 0 → 1 over exactly one cycle and never goes back', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100000 }), fc.double({ min: -3, max: 5, noNaN: true }), fc.double({ min: 0, max: 3, noNaN: true }), (born, at, more) => {
        const a = hazardProgress(born, born + at);
        const b = hazardProgress(born, born + at + more);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(1);
        expect(b).toBeGreaterThanOrEqual(a);
        if (at <= 0) expect(a).toBe(0);
        if (at >= 1) expect(a).toBe(1);
      }),
    );
    expect(hazardProgress(7, 7)).toBe(0);
    expect(hazardProgress(7, 7.5)).toBeCloseTo(0.5, 12);
    expect(hazardProgress(7, 8)).toBe(1);
  });

  it('whether it strikes is nothing but the distance from its centre to the heart\'s', () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, fc.double({ min: 0.1, max: 5, noNaN: true }), coord, coord, (cx, cz, x, z, radius, sx, sz) => {
        const hit = hazardHits(cx, cz, x, z, radius);
        expect(hit).toBe(Math.hypot(cx - x, cz - z) <= radius);
        // The centre is always struck; a point well outside never is.
        expect(hazardHits(x, z, x, z, radius)).toBe(true);
        expect(hazardHits(x + radius * 1.01 + 1e-6, z, x, z, radius)).toBe(false);
        // Moving both together changes nothing (no dependence on where in the arena it is).
        const d = Math.hypot(cx - x, cz - z);
        if (Math.abs(d - radius) > 1e-6) expect(hazardHits(cx + sx, cz + sz, x + sx, z + sz, radius)).toBe(hit);
      }),
    );
  });

  it('however zones are laid, they lie in the room, the first is under the heart, and a way out is left open', () => {
    const inRoom = fc.tuple(fc.double({ min: 0, max: ARENA.moveRadius, noNaN: true }), fc.double({ min: 0, max: TWO_PI, noNaN: true })).map(([r, a]) => ({ x: Math.sin(a) * r, z: -Math.cos(a) * r }));
    const velocity = fc.oneof(fc.constant(0), fc.double({ min: -ARENA.stepMaxSpeed, max: ARENA.stepMaxSpeed, noNaN: true }));
    fc.assert(
      fc.property(inRoom, velocity, velocity, fc.integer({ min: 0, max: 5 }), seedArb, (core, vx, vz, count, seed) => {
        const out: HazardSpot[] = [0, 1, 2].map(() => ({ x: 99, z: 99, radius: -1 }));
        const n = layHazards(core.x, core.z, vx, vz, count, mulberry32(seed), out);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(Math.max(1, Math.min(out.length, count)));
        const exit = { x: 0, z: 0 };
        hazardExit(out[0].x, out[0].z, vx, vz, out[0].radius, exit);
        // The way out is a place the heart can stand.
        expect(Math.hypot(exit.x, exit.z)).toBeLessThanOrEqual(ARENA.moveRadius + 1e-9);
        for (let i = 0; i < n; i++) {
          const zone = out[i];
          expect(Math.hypot(zone.x, zone.z)).toBeLessThanOrEqual(ARENA.moveRadius + 1e-9);
          expect(zone.radius).toBeGreaterThanOrEqual(HAZARD.radiusMin);
          expect(zone.radius).toBeLessThanOrEqual(HAZARD.radiusMax);
          expect(hazardHits(exit.x, exit.z, zone.x, zone.z, zone.radius)).toBe(false);
        }
        // Standing still is never the answer.
        expect(hazardHits(core.x, core.z, out[0].x, out[0].z, out[0].radius)).toBe(true);
      }),
      { numRuns: 400 },
    );
  });

  it('the way out can be walked to inside one cycle, even at the fastest tempo, and the pool holds every zone a bar can lay', () => {
    // Furthest the way out can be from the heart: the largest zone and its margin (see hazardExit).
    const far = HAZARD.radiusMax + 0.25;
    // Half the shortest cycle at plain walking speed is already enough.
    expect(ARENA.moveSpeed * 1.0).toBeGreaterThan(far);
    const most = Math.max(HAZARD.prismZones[1], HAZARD.overlordZones[1], HAZARD.waveZones[1]);
    expect(most).toBeLessThanOrEqual(3);
    // Zones of one bar are gone (but for a short afterglow) when the next bar lays its own.
    expect(MAX_HAZARDS).toBeGreaterThanOrEqual(most * 2);
    expect(HAZARD.fadeSec).toBeLessThan(1);
    expect(HAZARD.damage).toBe(1);
    expect(HAZARD.waveFromStage).toBe(STAGES.count);
  });
});

// ---------------------------------------------------------------------------
// Jammer
// ---------------------------------------------------------------------------

describe('Jammer', () => {
  const angle = fc.double({ min: -40, max: 40, noNaN: true });

  it('never mutes a node that stands where a resonance node does, and mutes none only when every node is one', () => {
    fc.assert(
      fc.property(angle, angle, fc.integer({ min: 1, max: MAX_BEATS }), fc.integer({ min: 0, max: 3 }), (theta, yaw, n, gates) => {
        const k = jamTarget(theta, yaw, n, gates);
        const free: number[] = [];
        for (let i = 0; i < n; i++) if (!isGateNode(i, n, gates)) free.push(i);
        if (free.length === 0) {
          expect(k).toBe(-1);
          return;
        }
        expect(Number.isInteger(k)).toBe(true);
        expect(free).toContain(k);
        // It is the nearest of the nodes it may mute.
        const gapTo = (i: number): number => {
          const d = Math.abs((i / n) * TWO_PI - (theta + yaw)) % TWO_PI;
          return d > Math.PI ? TWO_PI - d : d;
        };
        for (const i of free) expect(gapTo(k)).toBeLessThanOrEqual(gapTo(i) + 1e-9);
      }),
    );
  });

  it('the downbeat node of orbit A is a resonance node in every stage, so it is never muted', () => {
    for (const gates of STAGES.resonance) {
      for (let n = 1; n <= MAX_BEATS; n++) {
        expect(isGateNode(0, n, gates)).toBe(true);
        for (let step = 0; step < 64; step++) expect(jamTarget((step / 64) * TWO_PI, 0.3, n, gates)).not.toBe(0);
      }
    }
    // Orbits B and C carry no resonance node: any of their nodes can be muted.
    for (let n = 1; n <= MAX_BEATS; n++) expect(jamTarget(0, 0, n, 0)).toBe(0);
  });

  it('bad input mutes nothing', () => {
    expect(jamTarget(NaN, 0, 4, 0)).toBe(-1);
    expect(jamTarget(0, Infinity, 4, 0)).toBe(-1);
    expect(jamTarget(0, 0, 0, 0)).toBe(-1);
  });

  it('nothing that holds its distance ever stops outside the arena, wherever the heart stands', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 30, noNaN: true }), fc.double({ min: 0, max: 12, noNaN: true }), fc.double({ min: 0, max: 30, noNaN: true }), (r, holdR, worldR) => {
        const holds = holdsHere(r, holdR, worldR);
        if (holds) {
          expect(worldR).toBeLessThanOrEqual(ARENA.radius - ARENA.holdInset);
          expect(r).toBeLessThanOrEqual(holdR);
        }
        // Deep inside the arena it is the holding distance alone that decides.
        if (worldR <= ARENA.radius - ARENA.holdInset) expect(holds).toBe(r <= holdR);
      }),
    );
    // Every holding kind still has room to stop when the heart is as near to its side of the rim as it can go.
    for (const spec of ENEMY_SPECS) {
      if (spec.hold <= 0) continue;
      expect(ARENA.radius - ARENA.holdInset - ARENA.moveRadius).toBeGreaterThan(BALANCE.coreRadius);
      expect(spec.holdMin).toBeLessThan(ARENA.radius - ARENA.holdInset + ARENA.moveRadius);
    }
    // The outer orbit stays inside the boundary ring wherever the heart goes.
    expect(ARENA.moveRadius + Math.max(...RING_SPECS.map((s) => s.r))).toBeLessThan(ARENA.radius);
  });

  it('a Jammer stops where it can reach the orbits, and never stays for ever', () => {
    for (const spec of ENEMY_SPECS) {
      if (spec.jam <= 0) continue;
      expect(spec.hold).toBeGreaterThan(0);
      expect(Number.isFinite(spec.hold)).toBe(true);
      expect(spec.holdMin).toBeLessThanOrEqual(spec.holdMax);
      expect(spec.holdMin).toBeGreaterThan(BALANCE.coreRadius);
      expect(spec.holdMax).toBeLessThanOrEqual(JAMMER.range);
      expect(spec.boss).toBe(false);
    }
    expect(ENEMY_SPECS[KIND.jammer].jam).toBeGreaterThan(0);
    expect(JAMMER.threadEverySec).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The rim's warning arcs
// ---------------------------------------------------------------------------

describe('telegraph', () => {
  it('two phases running at once (three directions each) never share an arc, and every arc exists', () => {
    expect(SECTORS.maxArcs).toBeGreaterThanOrEqual(SECTORS.maxDirsPerPhase * 2);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500 }), (p) => {
        const used = new Set<number>();
        for (const phase of [p, p + 1]) {
          for (let d = 0; d < SECTORS.maxDirsPerPhase; d++) {
            const slot = telegraphSlot(phase, d);
            expect(Number.isInteger(slot)).toBe(true);
            expect(slot).toBeGreaterThanOrEqual(0);
            expect(slot).toBeLessThan(SECTORS.maxArcs);
            expect(used.has(slot)).toBe(false);
            used.add(slot);
          }
        }
        // The phase after next takes over the same arcs.
        for (let d = 0; d < SECTORS.maxDirsPerPhase; d++) expect(telegraphSlot(p + 2, d)).toBe(telegraphSlot(p, d));
      }),
    );
  });

  it('the warning shortens with the stage but never vanishes', () => {
    for (let stage = 1; stage <= STAGES.count; stage++) {
      expect(telegraphSecAt(stage)).toBe(SECTORS.telegraphByStage[stage - 1]);
      expect(telegraphSecAt(stage)).toBeGreaterThanOrEqual(1);
      if (stage > 1) expect(telegraphSecAt(stage)).toBeLessThanOrEqual(telegraphSecAt(stage - 1));
    }
    // Out of range falls back to the nearest stage.
    expect(telegraphSecAt(0)).toBe(telegraphSecAt(1));
    expect(telegraphSecAt(99)).toBe(telegraphSecAt(STAGES.count));
  });
});

// ---------------------------------------------------------------------------
// The roster of the new kinds
// ---------------------------------------------------------------------------

describe('roster', () => {
  const count = (index: number, seed: number, kind: number): number => buildWave(index, mulberry32(seed)).spawns.filter((s) => s.kind === kind).length;

  it('Stage 1 shows exactly one Spire, in wave 4; Jammers never come before wave 8', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: LAST_WAVE + 40 }), seedArb, (index, seed) => {
        const spires = count(index, seed, KIND.spire);
        const jammers = count(index, seed, KIND.jammer);
        if (index < 4) expect(spires).toBe(0);
        if (index === 4) expect(spires).toBe(1);
        if (index === 5) expect(spires).toBe(0);
        if (index < 8) expect(jammers).toBe(0);
        if (index === 8) expect(jammers).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: 300 },
    );
  });

  it('three directions at once only from late Stage 2, and always far enough apart that no turn faces them all', () => {
    const gap = (a: number, b: number): number => {
      const d = Math.abs(a - b) % TWO_PI;
      return d > Math.PI ? TWO_PI - d : d;
    };
    fc.assert(
      fc.property(fc.integer({ min: 1, max: LAST_WAVE + 40 }), seedArb, (index, seed) => {
        const w = buildWave(index, mulberry32(seed));
        for (const ph of w.sectors) {
          if (ph.dirs.length < 3) continue;
          expect(index).toBeGreaterThanOrEqual(SECTORS.triangleFromWave);
          expect(gap(ph.dirs[0], ph.dirs[1])).toBeGreaterThanOrEqual(SECTORS.triangleMinGap - 1e-9);
          expect(gap(ph.dirs[1], ph.dirs[2])).toBeGreaterThanOrEqual(SECTORS.triangleMinGap - 1e-9);
          expect(gap(ph.dirs[0], ph.dirs[2])).toBeGreaterThanOrEqual(SECTORS.triangleMinGap - 1e-9);
        }
      }),
      { numRuns: 300 },
    );
    expect(SECTORS.triangleChance[0]).toBe(0);
    expect(SECTORS.sweepChance[0]).toBe(0);
  });
});
