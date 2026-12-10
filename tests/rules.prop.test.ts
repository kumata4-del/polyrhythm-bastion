import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ARENA, BALANCE, INITIAL_VOICES, KIND, MAX_BEATS, SPLITTER, TOUCH } from '../src/game/config';
import { cardPool, initialStats } from '../src/game/sim/cards';
import { clampFreeBeats, freeVoices, moveStep, stickFollow, stickInput, type CoreMotion } from '../src/game/sim/rules';
import { expectOfferable } from './checks';
import { armorDamage, burstCharge, comboMult, isJust, judgePulse, miteShielded, nextCombo, nextStreak, pulseCooldown, type Judgement } from '../src/game/sim/rules';
import { voicesArb } from './support';

const P = BALANCE.pulse;
const C = BALANCE.combo;
const judgeArb = fc.constantFrom<Judgement>('super', 'just', 'good', 'miss');

/**
 * Crossings come every `interval`; the press is judged `delta` before the nearest one and the
 * pulse fires `lag` later (0 for the keyboard, up to the tap limit for a pointer released late).
 */
const pressArb = fc.record({
  interval: fc.double({ min: 0.5, max: 3.2, noNaN: true }),
  where: fc.double({ min: -0.5, max: 0.5, noNaN: true }),
  lag: fc.oneof(fc.constant(0), fc.double({ min: 0, max: 0.4, noNaN: true })),
  judgeTime: fc.double({ min: 0, max: 600, noNaN: true }),
});

/** What the cooldown owes the player, for one press. Returns nothing; throws on a broken promise. */
function expectNeverBlocks(interval: number, delta: number, lag: number, judgeTime: number): void {
  const now = judgeTime + lag;
  const judge = judgePulse(delta);
  const cooldown = pulseCooldown(now, judgeTime, judge, delta, interval);
  const base = P.cooldownSec * (isJust(judge) ? P.justCooldownFactor : 1);
  expect(Number.isFinite(cooldown)).toBe(true);
  expect(cooldown).toBeGreaterThanOrEqual(0);
  expect(cooldown).toBeLessThanOrEqual(base + 1e-12);
  const readyAt = now + cooldown;

  // The node this press was judged against is spent — unless the press was a MISS ahead of it.
  const first = judge === 'miss' && delta > 0 ? 0 : 1;
  for (let j = first; j < first + 4; j++) {
    const crossing = judgeTime + delta + j * interval;
    const opens = crossing - P.goodWindowSec;
    const closes = crossing + P.goodWindowSec;
    if (closes <= now) continue;
    // Every node still to come: the pulse is ready before its window opens (or at once, if it is open already).
    if (opens > now + 1e-9) expect(readyAt, `node ${j}: ready ${readyAt - now}s from now, window opens in ${opens - now}s`).toBeLessThan(opens);
    else expect(readyAt).toBeLessThanOrEqual(now + 1e-9);
  }
}

describe('manual pulse: judgement', () => {
  it('the windows nest: SUPER inside JUST inside GOOD, symmetric around the crossing', () => {
    fc.assert(
      fc.property(fc.double({ min: -2, max: 2, noNaN: true }), (offset) => {
        const judge = judgePulse(offset);
        expect(judgePulse(-offset)).toBe(judge);
        const off = Math.abs(offset);
        expect(judge === 'super').toBe(off <= P.superJustWindowSec);
        expect(isJust(judge)).toBe(off <= P.justWindowSec);
        expect(judge === 'miss').toBe(off > P.goodWindowSec);
      }),
    );
    expect(judgePulse(Infinity)).toBe('miss');
    expect(judgePulse(Number.NaN)).toBe('miss');
  });
});

describe('manual pulse: cooldown', () => {
  it('never keeps the player out of a resonance node still to come', () => {
    fc.assert(
      fc.property(pressArb, ({ interval, where, lag, judgeTime }) => {
        expectNeverBlocks(interval, where * interval, lag, judgeTime);
      }),
      { numRuns: 2000 },
    );
  });

  it('regression: a MISS a hair ahead of the GOOD window still leaves the whole window open', () => {
    // Found by the property above: 230 ms early is a MISS, and the window opens 10 ms later.
    expectNeverBlocks(3.2, 0.23, 0, 10);
    expectNeverBlocks(3.2, P.goodWindowSec + 1e-6, 0, 10);
    expectNeverBlocks(0.8, 0.26, 0, 3);
  });

  it('regression: a tap released after its node has gone does not lock out the node after it', () => {
    // Judged at pointer-down as an early MISS; by pointer-up the node it was early for is behind.
    expectNeverBlocks(0.79, 0.3, 0.39, 5);
    // Three nodes at the fastest tempo: a late GOOD held to the tap limit lands inside the next window.
    expectNeverBlocks(2 / 3, -0.21, 0.4, 5);
  });

  it('with no clock to judge against it is the plain recharge', () => {
    expect(pulseCooldown(1, 1, 'miss', null, 0)).toBe(P.cooldownSec);
    expect(pulseCooldown(1, 1, 'just', null, 0)).toBeCloseTo(P.cooldownSec * P.justCooldownFactor, 12);
  });
});

describe('manual pulse: multiplier and streak', () => {
  it('for any run of verdicts the multiplier stays on the 0.1 grid inside ×1.0 … ×2.0', () => {
    fc.assert(
      fc.property(fc.array(judgeArb, { maxLength: 400 }), (judges) => {
        let combo = 0;
        let streak = 0;
        for (const judge of judges) {
          const before = combo;
          combo = nextCombo(combo, judge);
          streak = nextStreak(streak, judge);
          expect(Number.isInteger(combo)).toBe(true);
          expect(combo).toBeGreaterThanOrEqual(0);
          expect(combo).toBeLessThanOrEqual(C.steps);
          if (isJust(judge)) expect(combo).toBe(Math.min(C.steps, before + 1));
          else if (judge === 'good') expect(combo).toBe(before);
          else expect(combo).toBe(Math.max(0, before - C.missDrop));

          const mult = comboMult(combo);
          // Exactly the decimal it is shown as: no drift however long the run.
          expect(mult).toBe(Number((1 + combo / 10).toFixed(1)));
          expect(Number(mult.toFixed(1))).toBe(mult);
          expect(mult).toBeGreaterThanOrEqual(1);
          expect(mult).toBeLessThanOrEqual(1 + C.step * C.steps);

          expect(Number.isInteger(streak)).toBe(true);
          expect(streak).toBeGreaterThanOrEqual(0);
          if (judge === 'miss') expect(streak).toBe(0);
        }
      }),
    );
  });

  it('the steps are exactly ×1.0, ×1.1 … ×2.0', () => {
    const all = Array.from({ length: C.steps + 1 }, (_, i) => comboMult(i));
    expect(all).toEqual([1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2]);
  });
});

describe('Coincidence Burst: recharge', () => {
  it('the charge is always inside [0, 1] and never falls with a longer wait', () => {
    fc.assert(
      fc.property(fc.double({ min: -50, max: 5000, noNaN: true }), fc.double({ min: 0, max: 10, noNaN: true }), fc.double({ min: 0.5, max: 6, noNaN: true }), (since, more, cycleSec) => {
        const a = burstCharge(since, cycleSec);
        const b = burstCharge(since + more, cycleSec);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(1);
        expect(b).toBeGreaterThanOrEqual(a);
        if (since >= cycleSec * BALANCE.burst.rechargeCycles) expect(a).toBe(1);
      }),
    );
  });

  it('however many coincidences a rhythm has, a cycle of bursts is worth at most √k full ones', () => {
    fc.assert(
      fc.property(voicesArb, fc.double({ min: 1, max: 6, noNaN: true }), (voices, cycleSec) => {
        // Where in the cycle two or more voices meet, as exact fractions of 2520 = lcm(1..9).
        const hits = new Map<number, number>();
        for (const v of voices) {
          if (!v.enabled) continue;
          for (let k = 0; k < v.n; k++) hits.set((k * 2520) / v.n, (hits.get((k * 2520) / v.n) ?? 0) + 1);
        }
        const at = [...hits.entries()].filter(([, n]) => n >= 2).map(([pos]) => pos / 2520).sort((x, y) => x - y);
        if (at.length === 0) return;
        // Steady state: each burst has waited since the one before it, round the cycle.
        let total = 0;
        for (let i = 0; i < at.length; i++) {
          const wait = (i === 0 ? at[0] + 1 - at[at.length - 1] : at[i] - at[i - 1]) * cycleSec;
          const charge = burstCharge(wait, cycleSec);
          expect(charge).toBeLessThanOrEqual(1);
          total += charge;
        }
        expect(total).toBeLessThanOrEqual(Math.sqrt(at.length) + 1e-9);
        expect(at.length).toBeLessThanOrEqual(MAX_BEATS);
        // So the damage of a cycle of bursts is bounded by a constant, not by the number of coincidences.
        expect(total).toBeLessThanOrEqual(Math.sqrt(MAX_BEATS) + 1e-9);
      }),
    );
  });
});

describe('small rules', () => {
  it('a fresh Mite is untouchable for exactly its grace time, and nothing else ever is', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 12 }), fc.double({ min: 0, max: 5, noNaN: true }), (kind, age) => {
        expect(miteShielded(kind, age)).toBe(kind === KIND.mite && age < SPLITTER.graceSec);
      }),
    );
    expect(miteShielded(KIND.mite, SPLITTER.graceSec)).toBe(false);
    expect(miteShielded(KIND.mite, 0)).toBe(true);
  });

  it('armour only ever removes a share of a hit, and a piercing hit ignores it', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 500, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.boolean(), (amount, armor, pierce) => {
        const through = armorDamage(amount, armor, pierce);
        expect(through).toBeGreaterThanOrEqual(0);
        expect(through).toBeLessThanOrEqual(amount);
        if (pierce || armor === 0) expect(through).toBe(amount);
      }),
    );
  });
});

describe('Free mode', () => {
  const anyNumber = fc.oneof(fc.integer({ min: -20, max: 40 }), fc.double({ min: -20, max: 40, noNaN: true }), fc.constantFrom(NaN, Infinity, -Infinity));

  it('whatever is asked for, orbit A sounds, every orbit has 1 to 9 beats, and B and C are silent exactly at 0', () => {
    fc.assert(
      fc.property(fc.array(anyNumber, { maxLength: 5 }), (beats) => {
        const voices = freeVoices(beats);
        expect(voices.length).toBe(INITIAL_VOICES.length);
        expect(voices[0].enabled).toBe(true);
        voices.forEach((v, i) => {
          expect(Number.isInteger(v.n)).toBe(true);
          expect(v.n).toBeGreaterThanOrEqual(1);
          expect(v.n).toBeLessThanOrEqual(MAX_BEATS);
          const asked = clampFreeBeats(i, beats[i] ?? INITIAL_VOICES[i].n);
          expect(v.enabled).toBe(asked > 0);
          // A sounding orbit has the beats asked for; a silent one keeps its usual count for the card that wakes it.
          expect(v.n).toBe(asked > 0 ? asked : INITIAL_VOICES[i].n);
        });
      }),
    );
  });

  it('stepping a count up or down never leaves the range, and a count in range is left alone', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 0, max: MAX_BEATS }), fc.array(fc.constantFrom(-1, 1), { maxLength: 40 }), (voice, start, steps) => {
        const min = voice === 0 ? 1 : 0;
        let n = clampFreeBeats(voice, start);
        for (const step of steps) {
          const next = clampFreeBeats(voice, n + step);
          expect(next).toBeGreaterThanOrEqual(min);
          expect(next).toBeLessThanOrEqual(MAX_BEATS);
          expect(Math.abs(next - n)).toBeLessThanOrEqual(1);
          n = next;
        }
        expect(clampFreeBeats(voice, n)).toBe(n);
      }),
    );
  });

  it('any Free opening is a run the cards can build on: every card offered is one that can be taken', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_BEATS }), fc.integer({ min: 0, max: MAX_BEATS }), fc.integer({ min: 0, max: MAX_BEATS }), fc.integer({ min: 1, max: 30 }), (a, b, c, wave) => {
        const ctx = { voices: freeVoices([a, b, c]), stats: initialStats(), hp: BALANCE.coreMaxHp, maxHp: BALANCE.coreMaxHp, wave };
        const pool = cardPool(ctx);
        expect(pool.length).toBeGreaterThan(0);
        for (const w of pool) expectOfferable(w.card, ctx);
      }),
    );
  });
});

describe('touch stick', () => {
  const px = fc.double({ min: -400, max: 400, noNaN: true });

  it('asks for a heading no longer than 1, along the thumb, and nothing inside the dead zone', () => {
    fc.assert(
      fc.property(px, px, (dx, dy) => {
        const v = stickInput(dx, dy, { x: 0, y: 0 });
        const len = Math.hypot(dx, dy);
        const push = Math.hypot(v.x, v.y);
        expect(push).toBeLessThanOrEqual(1 + 1e-9);
        if (len <= TOUCH.stickDead) {
          expect(push).toBe(0);
        } else {
          expect(push).toBeGreaterThan(0);
          // Same heading as the thumb: no sideways part, and not backwards.
          expect(Math.abs(v.x * dy - v.y * dx)).toBeLessThan(1e-6 * (1 + len));
          expect(v.x * dx + v.y * dy).toBeGreaterThan(0);
        }
        if (len >= TOUCH.stickRadius) expect(push).toBeCloseTo(1, 9);
      }),
    );
  });

  it('pushes harder the further the thumb goes, never less', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: Math.PI * 2, noNaN: true }), fc.double({ min: 0, max: 300, noNaN: true }), fc.double({ min: 0, max: 300, noNaN: true }), (angle, a, b) => {
        const near = Math.min(a, b);
        const far = Math.max(a, b);
        const at = (d: number) => {
          const v = stickInput(Math.cos(angle) * d, Math.sin(angle) * d, { x: 0, y: 0 });
          return Math.hypot(v.x, v.y);
        };
        expect(at(far)).toBeGreaterThanOrEqual(at(near) - 1e-9);
      }),
    );
  });

  it('keeps its centre within reach of the thumb, and still while the thumb is inside the rim', () => {
    fc.assert(
      fc.property(px, px, px, px, (ox, oy, x, y) => {
        const c = stickFollow(ox, oy, x, y, { x: 0, y: 0 });
        const before = Math.hypot(x - ox, y - oy);
        expect(Math.hypot(x - c.x, y - c.y)).toBeLessThanOrEqual(TOUCH.stickRadius + 1e-6);
        if (before <= TOUCH.stickRadius) {
          expect(c.x).toBe(ox);
          expect(c.y).toBe(oy);
        } else {
          // Dragged straight toward the thumb, exactly far enough to put it back on the rim.
          expect(Math.hypot(c.x - ox, c.y - oy)).toBeCloseTo(before - TOUCH.stickRadius, 6);
          // After following, the stick is at full push.
          const v = stickInput(x - c.x, y - c.y, { x: 0, y: 0 });
          expect(Math.hypot(v.x, v.y)).toBeCloseTo(1, 6);
        }
      }),
    );
  });

  it('never walks the heart faster than the keys do, and a half-pushed stick settles at half speed', () => {
    const input = fc.double({ min: -2, max: 2, noNaN: true });
    fc.assert(
      fc.property(fc.array(fc.record({ ix: input, iz: input, dt: fc.double({ min: 0.001, max: 0.05, noNaN: true }) }), { minLength: 1, maxLength: 120 }), (frames) => {
        const m: CoreMotion = { x: 0, z: 0, vx: 0, vz: 0 };
        for (const f of frames) {
          moveStep(m, f.ix, f.iz, f.dt);
          expect(Math.hypot(m.vx, m.vz)).toBeLessThanOrEqual(ARENA.moveSpeed + 1e-9);
          expect(Math.hypot(m.x, m.z)).toBeLessThanOrEqual(ARENA.moveRadius + 1e-9);
        }
      }),
    );
    fc.assert(
      fc.property(fc.double({ min: 0, max: Math.PI * 2, noNaN: true }), fc.double({ min: 0.05, max: 1, noNaN: true }), (angle, push) => {
        const m: CoreMotion = { x: 0, z: 0, vx: 0, vz: 0 };
        // Long enough to settle, short enough to stay clear of the limit of its room.
        for (let i = 0; i < 40; i++) moveStep(m, Math.cos(angle) * push, Math.sin(angle) * push, 1 / 60);
        expect(Math.hypot(m.vx, m.vz)).toBeCloseTo(ARENA.moveSpeed * push, 1);
      }),
    );
  });

  it('leaves the keys exactly as they were: any key combination travels at full speed', () => {
    for (const ix of [-1, 0, 1]) {
      for (const iz of [-1, 0, 1]) {
        const m: CoreMotion = { x: 0, z: 0, vx: 0, vz: 0 };
        for (let i = 0; i < 40; i++) moveStep(m, ix, iz, 1 / 60);
        expect(Math.hypot(m.vx, m.vz)).toBeCloseTo(ix === 0 && iz === 0 ? 0 : ARENA.moveSpeed, 1);
      }
    }
  });
});
