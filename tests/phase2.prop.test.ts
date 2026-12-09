import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PhaseModel } from '../src/game/audio/phaseModel';
import { ARENA, BALANCE, BOSS, ENEMY_SPECS, INITIAL_VOICES, KIND, MAX_ENEMIES, MIN_CYCLE_SEC, PRESETS, SIPHON, STAGES, TIMING_GUIDE } from '../src/game/config';
import {
  applyCardStats,
  applyCardToRun,
  cadenceFactor,
  cadenceSec,
  cardPool,
  copyStats,
  crescendoMult,
  cycleSecAt,
  initialStats,
  OFFER_COUNT,
  rerollOffers,
  rollOffers,
  shatterMult,
  type OfferContext,
  type RunBuild,
} from '../src/game/sim/cards';
import {
  armorDamage,
  beatStep,
  bossDownbeat,
  bossFirstWait,
  bossPeriod,
  bossTells,
  burstCharge,
  canParry,
  effectiveArmor,
  guideRingsNeeded,
  isGrandBurst,
  judgePulse,
  moveStep,
  pulseCooldown,
  type CoreMotion,
} from '../src/game/sim/rules';
import { bossHpMultAt, bossOf, buildWave, hpMultAt, isEncore, LAST_WAVE, speedMultAt } from '../src/game/sim/waves';
import { expectOfferable, expectSaneStats, expectSaneWave } from './checks';
import { mulberry32, seedArb, startArb, voicesArb } from './support';

const C = BALANCE.cards;
const P = BALANCE.pulse;

function newRun(preset = 0): RunBuild {
  return {
    voices: INITIAL_VOICES.map((v, i) => ({ n: PRESETS[preset].beats[i], enabled: v.enabled })),
    stats: initialStats(),
    hp: BALANCE.coreMaxHp,
    maxHp: BALANCE.coreMaxHp,
  };
}

function context(run: RunBuild, wave: number): OfferContext {
  return { voices: run.voices, stats: run.stats, hp: run.hp, maxHp: run.maxHp, wave };
}

/** A run after `picks` random legal picks. */
function playedRun(seed: number, picks: number, preset: number, wave: number): RunBuild {
  const rand = mulberry32(seed);
  const run = newRun(preset);
  for (let i = 0; i < picks; i++) {
    const offers = rollOffers(context(run, wave), rand);
    if (offers.length === 0) break;
    applyCardToRun(run, offers[Math.floor(rand() * offers.length)]);
  }
  return run;
}

const presetArb = fc.integer({ min: 0, max: PRESETS.length - 1 });

// ---------------------------------------------------------------------------
// Accelerando
// ---------------------------------------------------------------------------

describe('Accelerando', () => {
  it('never takes the cycle below the floor, and every level is a real step faster', () => {
    expect(cycleSecAt(0)).toBe(BALANCE.cycleSec);
    for (let level = 0; level <= C.accelMaxLevel + 6; level++) {
      const sec = cycleSecAt(level);
      expect(Number.isFinite(sec)).toBe(true);
      expect(sec).toBeGreaterThanOrEqual(MIN_CYCLE_SEC);
      if (level > 0) expect(sec).toBeLessThanOrEqual(cycleSecAt(level - 1));
    }
    // The levels the game can reach are all strictly faster than the one before (the card is never a dud).
    for (let level = 1; level <= C.accelMaxLevel; level++) expect(cycleSecAt(level)).toBeLessThan(cycleSecAt(level - 1) - 0.2);
    expect(MIN_CYCLE_SEC).toBeGreaterThanOrEqual(2);
  });

  it('whatever is picked, the run cycle length is exactly cycleSecAt(tempoLevel) and inside [MIN_CYCLE_SEC, base]', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 70 }), presetArb, (seed, picks, preset) => {
        const run = playedRun(seed, picks, preset, 30);
        expect(run.stats.cycleSec).toBe(cycleSecAt(run.stats.tempoLevel));
        expect(run.stats.cycleSec).toBeGreaterThanOrEqual(MIN_CYCLE_SEC);
        expect(run.stats.cycleSec).toBeLessThanOrEqual(BALANCE.cycleSec);
        expect(run.stats.tempoLevel).toBeLessThanOrEqual(C.accelMaxLevel);
      }),
    );
  });

  it('switching tempo mid-song keeps the phase continuous and the resonance crossings in order', () => {
    fc.assert(
      fc.property(
        startArb,
        presetArb,
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.double({ min: 0.01, max: 9, noNaN: true }), { minLength: C.accelMaxLevel, maxLength: C.accelMaxLevel }),
        fc.double({ min: 0.005, max: 0.3, noNaN: true }),
        (t0, preset, nodes, waits, step) => {
          const voices = INITIAL_VOICES.map((v, i) => ({ n: PRESETS[preset].beats[i], enabled: v.enabled }));
          const m = new PhaseModel({ cycleSec: cycleSecAt(0), voices });
          m.start(t0, { cycleSec: cycleSecAt(0), voices });
          m.setResonance(nodes, t0);
          let t = t0;
          let lastCross = -Infinity;
          let crossings = 0;
          const onCross = (time: number): void => {
            expect(time).toBeGreaterThan(lastCross);
            lastCross = time;
            crossings++;
          };
          for (let level = 1; level <= C.accelMaxLevel; level++) {
            // The engine keeps scheduling 100 ms ahead while the card screen is up.
            for (const end = t + waits[level - 1]; t < end; t = Math.min(end, t + step)) m.scheduleResonanceUntil(t + 0.1, onCross);
            const before = m.phaseAt(t);
            m.updateConfig({ cycleSec: cycleSecAt(level), voices }, t);
            expect(Math.abs(m.phaseAt(t) - before)).toBeLessThanOrEqual(1e-9 * Math.max(1, before));
            // The new tempo runs from here: one cycle later the phase is one further.
            expect(m.phaseAt(t + cycleSecAt(level)) - m.phaseAt(t)).toBeCloseTo(1, 9);
            const near = m.nearestResonance(t);
            expect(near).not.toBeNull();
            if (near) {
              expect(near.interval).toBeCloseTo(cycleSecAt(level) / nodes, 9);
              expect(Math.abs(near.delta)).toBeLessThanOrEqual(near.interval / 2 + 1e-9);
            }
          }
          const tail = t + 2 * cycleSecAt(C.accelMaxLevel);
          const from = crossings;
          for (; t < tail; t += step) m.scheduleResonanceUntil(t + 0.1, onCross);
          // Two cycles at the final tempo carry two rounds of nodes, give or take the one on the edge.
          expect(Math.abs(crossings - from - 2 * nodes)).toBeLessThanOrEqual(1);
        },
      ),
    );
  });

  it('the timing guide never needs more rings than it has, at any tempo the game can reach', () => {
    fc.assert(
      fc.property(fc.double({ min: MIN_CYCLE_SEC, max: BALANCE.cycleSec, noNaN: true }), fc.integer({ min: 1, max: Math.max(...STAGES.resonance) }), fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }), (cycleSec, nodes, pos) => {
        const rings = guideRingsNeeded(pos, cycleSec, nodes);
        // (None at all is fine: with one node there are stretches with no crossing inside the lead time.)
        expect(rings).toBeGreaterThanOrEqual(0);
        expect(rings).toBeLessThanOrEqual(TIMING_GUIDE.maxRings);
      }),
      { numRuns: 1000 },
    );
  });

  it('the pulse recharge still never blocks a node at the fastest tempo, with any audio offset', () => {
    const fastest = MIN_CYCLE_SEC / Math.max(...STAGES.resonance);
    fc.assert(
      fc.property(
        fc.double({ min: fastest, max: BALANCE.cycleSec, noNaN: true }),
        fc.double({ min: -0.5, max: 0.5, noNaN: true }),
        // The press is judged at pointer-down less the audio offset (±100 ms), and fires up to 0.4 s later.
        fc.double({ min: -0.1, max: 0.5, noNaN: true }),
        fc.double({ min: 1, max: 600, noNaN: true }),
        (interval, where, lag, judged) => {
          const delta = where * interval;
          const now = judged + lag;
          const judge = judgePulse(delta);
          const cooldown = pulseCooldown(now, judged, judge, delta, interval);
          expect(cooldown).toBeGreaterThanOrEqual(0);
          expect(cooldown).toBeLessThanOrEqual(P.cooldownSec + 1e-12);
          const readyAt = now + cooldown;
          const first = judge === 'miss' && delta > 0 ? 0 : 1;
          for (let j = first; j < first + 5; j++) {
            const crossing = judged + delta + j * interval;
            if (crossing + P.goodWindowSec <= now) continue;
            const opens = crossing - P.goodWindowSec;
            if (opens > now + 1e-9) expect(readyAt).toBeLessThan(opens);
            else expect(readyAt).toBeLessThanOrEqual(now + 1e-9);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });
});

// ---------------------------------------------------------------------------
// The new cards
// ---------------------------------------------------------------------------

describe('Resonant Shatter, Cadence Break, Crescendo', () => {
  it('are only on the table when they can be taken, and never past their caps', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 70 }), presetArb, fc.integer({ min: 1, max: 40 }), (seed, picks, preset, wave) => {
        const run = playedRun(seed, picks, preset, wave);
        const ctx = context(run, wave);
        const pool = cardPool(ctx);
        for (const w of pool) expectOfferable(w.card, ctx);
        const has = (id: string): boolean => pool.some((w) => w.card.id === id);
        // Exactly when their conditions hold — no sooner, and not withheld either.
        expect(has('shatter')).toBe(run.voices[2].enabled && run.stats.shatterLevel < C.shatterMaxLevel);
        expect(has('cadence')).toBe(wave >= C.cadenceFromWave && run.stats.cadenceLevel < C.cadenceMaxLevel);
        expect(has('crescendo')).toBe(run.stats.crescendoLevel < C.crescendoMaxLevel);
        expect(has('tempo')).toBe(run.stats.tempoLevel < C.accelMaxLevel);
        expect(run.stats.shatterLevel).toBeLessThanOrEqual(C.shatterMaxLevel);
        expect(run.stats.cadenceLevel).toBeLessThanOrEqual(C.cadenceMaxLevel);
        expect(run.stats.crescendoLevel).toBeLessThanOrEqual(C.crescendoMaxLevel);
        expectSaneStats(run.stats);
      }),
      { numRuns: 300 },
    );
  });

  it('their numbers are what the card says: bounded, and growing with each pick', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 70 }), fc.integer({ min: 0, max: 60 }), (seed, picks, streak) => {
        const s = playedRun(seed, picks, 0, 30).stats;
        expect(shatterMult(s)).toBeCloseTo(1 + C.shatterAdd * s.shatterLevel, 12);
        expect(shatterMult(s)).toBeLessThanOrEqual(1 + C.shatterAdd * C.shatterMaxLevel + 1e-12);

        const sec = cadenceSec(s);
        const left = cadenceFactor(s);
        expect(sec).toBeGreaterThanOrEqual(0);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left).toBeLessThanOrEqual(1);
        // Without the card nothing is cut; with it something always is.
        expect(sec === 0).toBe(s.cadenceLevel === 0);
        expect(left === 1).toBe(s.cadenceLevel === 0);

        const swell = crescendoMult(s, streak);
        expect(swell).toBeGreaterThanOrEqual(1);
        expect(swell).toBeLessThanOrEqual(1 + C.crescendoAdd * C.crescendoMaxLevel + C.crescendoPeakAdd + 1e-12);
        expect(swell === 1).toBe(s.crescendoLevel === 0 || streak < C.crescendoStreak);
        // A longer streak never weakens it, and a MISS (streak 0) always ends it.
        expect(crescendoMult(s, streak + 1)).toBeGreaterThanOrEqual(swell);
        expect(crescendoMult(s, 0)).toBe(1);
      }),
    );
  });

  it('the preview arithmetic is the real thing: a copy with the card applied equals the run after taking it', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 40 }), presetArb, fc.integer({ min: 0, max: 30 }), (seed, picks, preset, streak) => {
        const run = playedRun(seed, picks, preset, 30);
        const ctx = context(run, 30);
        for (const { card } of cardPool(ctx)) {
          const shown = copyStats(run.stats, initialStats());
          applyCardStats(shown, card);
          const taken: RunBuild = { voices: run.voices.map((v) => ({ ...v })), stats: copyStats(run.stats, initialStats()), hp: run.hp, maxHp: run.maxHp };
          const rhythm = applyCardToRun(taken, card);
          expect(taken.stats).toEqual(shown);
          // What the preview draws is computed from `shown` by the same functions the game uses on `taken`.
          expect(shatterMult(shown)).toBe(shatterMult(taken.stats));
          expect(cadenceSec(shown)).toBe(cadenceSec(taken.stats));
          expect(cadenceFactor(shown)).toBe(cadenceFactor(taken.stats));
          expect(crescendoMult(shown, streak)).toBe(crescendoMult(taken.stats, streak));
          expect(shown.cycleSec).toBe(taken.stats.cycleSec);
          // Only beats, unlocks and tempo touch the rhythm.
          expect(rhythm).toBe(card.kind === 'beat' || card.kind === 'unlock' || card.kind === 'tempo');
          if (card.kind === 'tempo') expect(taken.stats.cycleSec).toBeLessThan(run.stats.cycleSec);
        }
      }),
      { numRuns: 60 },
    );
  });
});

// ---------------------------------------------------------------------------
// Reroll
// ---------------------------------------------------------------------------

describe('reroll', () => {
  it('deals as many cards as were on the table: distinct, takeable, and new wherever the pool allows', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 70 }), presetArb, fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: OFFER_COUNT }), (seed, picks, preset, wave, onTable) => {
        const run = playedRun(seed, picks, preset, wave);
        const ctx = context(run, wave);
        const rand = mulberry32(seed ^ 0x5f5f);
        // A boss reward leaves fewer cards on the table after the first pick.
        const current = rollOffers(ctx, rand).slice(0, onTable);
        const pool = cardPool(ctx);
        const snapshot = JSON.stringify(run);
        const next = rerollOffers(ctx, current, rand);
        // Rerolling changes nothing about the run.
        expect(JSON.stringify(run)).toBe(snapshot);

        if (current.length === 0) {
          expect(pool.length).toBe(0);
          expect(next).toEqual([]);
          return;
        }
        expect(next.length).toBe(Math.min(pool.length, current.length));
        expect(new Set(next.map((c) => c.id)).size).toBe(next.length);
        for (const c of next) {
          expect(pool.some((w) => w.card.id === c.id)).toBe(true);
          expectOfferable(c, ctx);
        }
        // Old cards come back only as filler, when the rest of the pool cannot cover the table.
        const fresh = pool.filter((w) => !current.some((c) => c.id === w.card.id)).length;
        const repeats = next.filter((c) => current.some((o) => o.id === c.id)).length;
        expect(repeats).toBe(Math.max(0, next.length - fresh));
      }),
      { numRuns: 300 },
    );
  });
});

// ---------------------------------------------------------------------------
// Encore
// ---------------------------------------------------------------------------

describe('Encore', () => {
  it('waves 16 to 100 are as well-formed as the first fifteen, and the bosses return in turn', () => {
    fc.assert(
      fc.property(fc.integer({ min: LAST_WAVE + 1, max: 100 }), seedArb, (index, seed) => {
        const w = buildWave(index, mulberry32(seed));
        expectSaneWave(w, index);
        expect(w.encore).toBe(true);
        expect(w.boss).toBe(bossOf(index));
        if (index % BOSS.everyWaves === 0) {
          expect(w.boss).toBe(STAGES.bosses[(index / BOSS.everyWaves - 1) % STAGES.bosses.length]);
          expect(Number.isFinite(w.bossHpMult)).toBe(true);
          expect(w.bossHpMult).toBeGreaterThanOrEqual(1);
        } else {
          expect(w.boss).toBeNull();
          expect(w.bossHpMult).toBe(1);
        }
        // Never more in one wave than the enemy pool holds.
        expect(w.spawns.length).toBeLessThanOrEqual(MAX_ENEMIES);
      }),
      { numRuns: 400 },
    );
  });

  it('scaling stays finite and never eases off, and a returning boss is always tougher than its last visit', () => {
    for (let wave = 1; wave <= 200; wave++) {
      expect(isEncore(wave)).toBe(wave > LAST_WAVE);
      expect(Number.isFinite(hpMultAt(wave))).toBe(true);
      expect(hpMultAt(wave)).toBeGreaterThanOrEqual(1);
      expect(speedMultAt(wave)).toBeGreaterThanOrEqual(1);
      expect(speedMultAt(wave)).toBeLessThanOrEqual(1.45 * Math.max(...STAGES.speedFactor) + 1e-9);
      if (wave > 1) expect(hpMultAt(wave)).toBeGreaterThan(hpMultAt(wave - 1));
      const boss = bossOf(wave);
      const mult = bossHpMultAt(wave);
      expect(Number.isFinite(mult)).toBe(true);
      if (!isEncore(wave) || boss === null) {
        expect(mult).toBe(1);
        continue;
      }
      // The same boss came by 15 waves ago.
      const hp = ENEMY_SPECS[boss].hp * mult;
      const lastVisit = ENEMY_SPECS[boss].hp * bossHpMultAt(wave - LAST_WAVE);
      expect(bossOf(wave - LAST_WAVE)).toBe(boss);
      expect(hp).toBeGreaterThan(lastVisit);
    }
  });

  it('main-game bosses keep their own HP', () => {
    for (let wave = 1; wave <= LAST_WAVE; wave++) {
      expect(buildWave(wave, mulberry32(wave)).bossHpMult).toBe(1);
      expect(buildWave(wave, mulberry32(wave)).encore).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Bosses on the bar line
// ---------------------------------------------------------------------------

const bossKindArb = fc.constantFrom<number>(KIND.boss, KIND.prism, KIND.overlord);

interface BossSim {
  left: number;
  told: boolean;
  acts: number[];
}

/**
 * The game's use of the boss rules, one cycle at a time: with two or three resonance nodes
 * the warning comes at the last node before the bar line, with one it comes on the bar line
 * before. `inRange` says whether the boss was close enough at each of those moments.
 */
function runBoss(kind: number, first: boolean, nodes: number, cycles: number, inRangeMid: (c: number) => boolean, inRangeBar: (c: number) => boolean, lone: (c: number) => boolean, phase2: (c: number) => boolean): BossSim {
  const b: BossSim = { left: bossFirstWait(kind, first), told: false, acts: [] };
  for (let c = 1; c <= cycles; c++) {
    if (nodes > 1 && inRangeMid(c) && !b.told && bossTells(b.left)) b.told = true;
    if (!inRangeBar(c)) continue;
    const toldBefore = b.told;
    b.left = bossDownbeat(b.left, b.told);
    expect(Number.isInteger(b.left)).toBe(true);
    expect(b.left).toBeGreaterThanOrEqual(0);
    if (b.left === 0) {
      // Never without its warning.
      expect(toldBefore).toBe(true);
      b.acts.push(c);
      b.left = bossPeriod(kind, lone(c), phase2(c));
      b.told = false;
    }
    if (nodes === 1 && !b.told && bossTells(b.left)) b.told = true;
    expect(b.left).toBeGreaterThanOrEqual(1);
  }
  return b;
}

describe('bosses act on the bar line', () => {
  it('periods are whole cycles, and a cornered boss is never slower', () => {
    for (const kind of [KIND.boss, KIND.prism, KIND.overlord]) {
      for (const lone of [false, true]) {
        for (const phase2 of [false, true]) {
          const period = bossPeriod(kind, lone, phase2);
          expect(Number.isInteger(period)).toBe(true);
          expect(period).toBeGreaterThanOrEqual(1);
          expect(period).toBeLessThanOrEqual(bossPeriod(kind, false, false));
        }
      }
      expect(Number.isInteger(bossFirstWait(kind, true))).toBe(true);
      expect(bossFirstWait(kind, true)).toBeGreaterThanOrEqual(1);
      expect(bossFirstWait(kind, false)).toBeGreaterThanOrEqual(bossFirstWait(kind, true));
    }
  });

  it('a boss that stays in range acts exactly every period, on downbeats only, each time after a warning', () => {
    fc.assert(
      fc.property(bossKindArb, fc.boolean(), fc.integer({ min: 1, max: 3 }), fc.boolean(), fc.boolean(), (kind, first, nodes, lone, phase2) => {
        const b = runBoss(kind, first, nodes, 40, () => true, () => true, () => lone, () => phase2);
        const period = bossPeriod(kind, lone, phase2);
        expect(b.acts[0]).toBe(bossFirstWait(kind, first));
        for (let i = 1; i < b.acts.length; i++) expect(b.acts[i] - b.acts[i - 1]).toBe(period);
        expect(b.acts.length).toBe(1 + Math.floor((40 - b.acts[0]) / period));
      }),
    );
  });

  it('pushed in and out of range at any moment, it still never acts unwarned, and never sooner than its period', () => {
    fc.assert(
      fc.property(bossKindArb, fc.boolean(), fc.integer({ min: 1, max: 3 }), seedArb, (kind, first, nodes, seed) => {
        const rand = mulberry32(seed);
        const mid = Array.from({ length: 61 }, () => rand() < 0.7);
        const bar = Array.from({ length: 61 }, () => rand() < 0.7);
        const lone = Array.from({ length: 61 }, () => rand() < 0.3);
        const p2 = Array.from({ length: 61 }, () => rand() < 0.3);
        const b = runBoss(kind, first, nodes, 60, (c) => mid[c], (c) => bar[c], (c) => lone[c], (c) => p2[c]);
        for (let i = 1; i < b.acts.length; i++) {
          // At least the period that was set when it last acted (being out of range only delays it).
          const period = bossPeriod(kind, lone[b.acts[i - 1]], p2[b.acts[i - 1]]);
          expect(b.acts[i] - b.acts[i - 1]).toBeGreaterThanOrEqual(period);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('the Twin Prisms take turns: while both stand, never on the same downbeat', () => {
    for (const nodes of [1, 2, 3]) {
      const a = runBoss(KIND.prism, true, nodes, 40, () => true, () => true, () => false, () => false);
      const b = runBoss(KIND.prism, false, nodes, 40, () => true, () => true, () => false, () => false);
      for (const c of a.acts) expect(b.acts.includes(c)).toBe(false);
      // Between them there is a row on every downbeat once both have started.
      const all = [...a.acts, ...b.acts].sort((x, y) => x - y);
      for (let i = 1; i < all.length; i++) expect(all[i] - all[i - 1]).toBe(1);
    }
  });
});

describe('SUPER JUST counter', () => {
  it('a charging boss is always counterable; otherwise only one about to strike and not still recoiling', () => {
    const bossSize = fc.constantFrom(...ENEMY_SPECS.filter((s) => s.boss).map((s) => s.size));
    fc.assert(
      fc.property(fc.double({ min: 0, max: 20, noNaN: true }), bossSize, fc.double({ min: -6, max: 20, noNaN: true }), (r, size, knock) => {
        expect(canParry(true, r, size, knock)).toBe(true);
        const touch = BALANCE.coreRadius + size * 0.5;
        const ok = canParry(false, r, size, knock);
        expect(ok).toBe(knock <= 1 && r <= touch + BOSS.parryRange);
        // Closer is never worse; a boss thrown back by its own strike (or the last counter) cannot be countered again at once.
        if (ok) expect(canParry(false, r * 0.5, size, knock)).toBe(true);
        expect(canParry(false, r, size, BOSS.recoilKnock)).toBe(false);
        expect(canParry(false, r, size, BOSS.parryKnock)).toBe(false);
      }),
    );
    // On the boundary: touching the heart counts, a hair past the range does not.
    const size = ENEMY_SPECS[KIND.overlord].size;
    const touch = BALANCE.coreRadius + size * 0.5;
    expect(canParry(false, touch, size, 0)).toBe(true);
    expect(canParry(false, touch + BOSS.parryRange, size, 0)).toBe(true);
    expect(canParry(false, touch + BOSS.parryRange + 1e-6, size, 0)).toBe(false);
    expect(canParry(false, touch, size, 1)).toBe(true);
    expect(canParry(false, touch, size, 1 + 1e-6)).toBe(false);
  });

  it('the counter throws a boss clear of the range it was countered in (no chain of counters without a new approach)', () => {
    // A knock of k carries an enemy about k / 4.2 units before it dies away.
    expect(BOSS.parryKnock / 4.2).toBeGreaterThan(BOSS.parryRange);
    expect(BOSS.parryKnock).toBeGreaterThan(1);
    expect(BOSS.parryStunSec).toBeGreaterThan(0);
    expect(BOSS.overlordChargeSec).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Armour, lent and broken
// ---------------------------------------------------------------------------

describe('armour', () => {
  it('is never negative, never more than the thicker of its own and a loan, and gone when fully broken', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 0.9, noNaN: true }),
        fc.double({ min: 0, max: 2, noNaN: true }),
        fc.double({ min: 0, max: 8, noNaN: true }),
        fc.constantFrom(1, ...C.cadenceArmorFactor),
        fc.double({ min: 0, max: 500, noNaN: true }),
        (own, lent, breakSec, factor, amount) => {
          const armor = effectiveArmor(own, lent, breakSec, factor);
          const whole = Math.max(own, lent > 0 ? SIPHON.armor : 0);
          expect(armor).toBeGreaterThanOrEqual(0);
          expect(armor).toBeLessThanOrEqual(whole);
          expect(armor).toBeLessThan(1);
          if (breakSec <= 0) expect(armor).toBe(whole);
          else expect(armor).toBeCloseTo(whole * factor, 12);
          // A hit always does something, never more than itself, and Cadence Break only ever helps.
          const through = armorDamage(amount, armor, false);
          expect(through).toBeLessThanOrEqual(amount);
          expect(through).toBeGreaterThanOrEqual(armorDamage(amount, whole, false));
          if (amount > 1e-6) expect(through).toBeGreaterThan(0);
          expect(armorDamage(amount, armor, true)).toBe(amount);
        },
      ),
    );
  });

  it('a Siphon lends less than a Bastion owns, and only enemies with a hold or an aura in their spec stall or lend', () => {
    expect(SIPHON.armor).toBeGreaterThan(0);
    expect(SIPHON.armor).toBeLessThan(ENEMY_SPECS[KIND.bastion].armor + 1e-9);
    expect(ENEMY_SPECS[KIND.siphon].holdMin).toBeLessThanOrEqual(ENEMY_SPECS[KIND.siphon].holdMax);
    expect(ENEMY_SPECS[KIND.siphon].holdMin).toBeGreaterThan(BALANCE.coreRadius);
    for (const spec of ENEMY_SPECS) {
      expect(spec.stride).toBeGreaterThanOrEqual(0);
      expect(spec.hold).toBeGreaterThanOrEqual(0);
      expect(spec.aura).toBeGreaterThanOrEqual(0);
      // Bosses are driven by their own rules, not by these.
      if (spec.boss) expect(spec.stride + spec.hold + spec.aura).toBe(0);
    }
    expect(ENEMY_SPECS[KIND.strider].stride).toBeGreaterThan(0);
    expect(ENEMY_SPECS[KIND.siphon].hold).toBeGreaterThan(0);
    expect(ENEMY_SPECS[KIND.siphon].aura).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The heart's movement and the beat step
// ---------------------------------------------------------------------------

describe('movement', () => {
  it('whatever is held and whenever a beat step lands, the heart stays in its room and under the step speed cap', () => {
    const frame = fc.record({
      ix: fc.integer({ min: -1, max: 1 }),
      iz: fc.integer({ min: -1, max: 1 }),
      dt: fc.oneof(fc.constant(0), fc.double({ min: 1e-4, max: 0.05, noNaN: true })),
      step: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(frame, { maxLength: 400 }), (frames) => {
        const m: CoreMotion = { x: 0, z: 0, vx: 0, vz: 0 };
        const cap = Math.max(ARENA.stepMaxSpeed, ARENA.moveSpeed);
        for (const f of frames) {
          if (f.step) {
            const before = { ...m };
            const stepped = beatStep(m, f.ix, f.iz);
            expect(stepped).toBe(f.ix !== 0 || f.iz !== 0);
            if (!stepped) expect(m).toEqual(before);
            else {
              // Along the heading, faster than before, and it does not move the heart by itself.
              const len = Math.hypot(f.ix, f.iz);
              const speed = Math.hypot(m.vx, m.vz);
              expect(m.vx * (f.ix / len) + m.vz * (f.iz / len)).toBeCloseTo(speed, 9);
              expect(speed).toBeGreaterThanOrEqual(Math.min(ARENA.stepMaxSpeed, ARENA.stepBoost) - 1e-9);
              expect(m.x).toBe(before.x);
              expect(m.z).toBe(before.z);
            }
          }
          moveStep(m, f.ix, f.iz, f.dt);
          expect(Number.isFinite(m.x) && Number.isFinite(m.z) && Number.isFinite(m.vx) && Number.isFinite(m.vz)).toBe(true);
          expect(Math.hypot(m.x, m.z)).toBeLessThanOrEqual(ARENA.moveRadius + 1e-9);
          expect(Math.hypot(m.vx, m.vz)).toBeLessThanOrEqual(cap + 1e-9);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('a beat step is an instant: left alone, the heart is back at travel speed within a second', () => {
    const m: CoreMotion = { x: 0, z: 0, vx: 0, vz: 0 };
    beatStep(m, 1, 0);
    expect(Math.hypot(m.vx, m.vz)).toBeGreaterThan(ARENA.moveSpeed);
    for (let t = 0; t < 1; t += 1 / 60) moveStep(m, 1, 0, 1 / 60);
    expect(Math.hypot(m.vx, m.vz)).toBeLessThanOrEqual(ARENA.moveSpeed + 1e-3);
  });
});

// ---------------------------------------------------------------------------
// Grand bursts
// ---------------------------------------------------------------------------

describe('grand bursts', () => {
  it('for any rhythm at most two bursts a cycle are grand, and the forked lightning adds a bounded amount', () => {
    const B = BALANCE.burst;
    fc.assert(
      fc.property(voicesArb, fc.double({ min: MIN_CYCLE_SEC, max: BALANCE.cycleSec, noNaN: true }), (voices, cycleSec) => {
        // Where two or more orbits meet in the cycle (exact fractions of 2520 = lcm(1..9)), and how many meet there.
        const hits = new Map<number, number>();
        for (const v of voices) {
          if (!v.enabled) continue;
          for (let k = 0; k < v.n; k++) hits.set((k * 2520) / v.n, (hits.get((k * 2520) / v.n) ?? 0) + 1);
        }
        const at = [...hits.entries()].filter(([, n]) => n >= 2).sort((x, y) => x[0] - y[0]);
        if (at.length === 0) return;
        let grand = 0;
        let plain = 0;
        let forked = 0;
        for (let i = 0; i < at.length; i++) {
          const wait = ((i === 0 ? at[0][0] + 2520 - at[at.length - 1][0] : at[i][0] - at[i - 1][0]) / 2520) * cycleSec;
          const charge = burstCharge(wait, cycleSec);
          const isGrand = isGrandBurst(at[i][1], charge);
          if (isGrand) grand++;
          // Lightning per aligned node, weighted by the charge it strikes with.
          plain += charge;
          forked += charge * (isGrand ? B.grandForks : 1);
        }
        expect(grand).toBeLessThanOrEqual(2);
        expect(forked - plain).toBeLessThanOrEqual(2 * (B.grandForks - 1) + 1e-9);
        // A rhythm that meets once a cycle always gets its grand burst: that is its character.
        if (at.length === 1) expect(grand).toBe(1);
      }),
      { numRuns: 500 },
    );
  });

  it('a rhythm that strikes together on every beat is never grand (no free lightning for 4 : 4 or 5 : 5 : 5)', () => {
    for (let n = 3; n <= 9; n++) {
      const charge = burstCharge(BALANCE.cycleSec / n, BALANCE.cycleSec);
      expect(isGrandBurst(2, charge)).toBe(false);
      expect(isGrandBurst(3, charge)).toBe(false);
    }
    // 3 : 4 : 5 and 3 : 4 — one meeting a cycle, fully charged.
    expect(isGrandBurst(3, 1)).toBe(true);
    expect(isGrandBurst(2, 1)).toBe(true);
    // 2 : 4 : 6 — the three meet twice a cycle.
    expect(isGrandBurst(3, burstCharge(BALANCE.cycleSec / 2, BALANCE.cycleSec))).toBe(true);
    expect(isGrandBurst(2, burstCharge(BALANCE.cycleSec / 2, BALANCE.cycleSec))).toBe(false);
  });
});
