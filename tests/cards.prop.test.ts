import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BALANCE, INITIAL_VOICES, MAX_BEATS } from '../src/game/config';
import { applyCardStats, applyCardToRun, cardPool, copyStats, guardHeal, initialStats, rollOffers, type OfferContext, type RunBuild } from '../src/game/sim/cards';
import { expectOfferable, expectSaneStats, positive } from './checks';
import { mulberry32, seedArb } from './support';

const C = BALANCE.cards;

function newRun(): RunBuild {
  return { voices: INITIAL_VOICES.map((v) => ({ ...v })), stats: initialStats(), hp: BALANCE.coreMaxHp, maxHp: BALANCE.coreMaxHp };
}

function context(run: RunBuild, wave: number): OfferContext {
  return { voices: run.voices, stats: run.stats, hp: run.hp, maxHp: run.maxHp, wave };
}

describe('cards', () => {
  it('any legal run of picks keeps every derived number finite and positive, and never offers a capped card', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 70 }), fc.integer({ min: 1, max: 3 }), (seed, picks, wavesPerPick) => {
        const rand = mulberry32(seed);
        const run = newRun();
        let wave = 1;
        expectSaneStats(run.stats);
        for (let i = 0; i < picks; i++) {
          const ctx = context(run, wave);
          const pool = cardPool(ctx);
          // No duplicates in the pool, nothing capped, nothing before its time.
          expect(new Set(pool.map((w) => w.card.id)).size).toBe(pool.length);
          for (const w of pool) {
            positive(w.weight);
            expectOfferable(w.card, ctx);
          }
          const offers = rollOffers(ctx, rand);
          expect(offers.length).toBe(Math.min(3, pool.length));
          expect(new Set(offers.map((c) => c.id)).size).toBe(offers.length);
          for (const c of offers) expect(pool.some((w) => w.card.id === c.id)).toBe(true);
          if (offers.length === 0) break;

          const card = offers[Math.floor(rand() * offers.length)];
          // The preview's arithmetic: a copy of the stats with the card applied …
          const snapshot = JSON.stringify(run.stats);
          const preview = copyStats(run.stats, initialStats());
          applyCardStats(preview, card);
          // … leaves the run untouched …
          expect(JSON.stringify(run.stats)).toBe(snapshot);
          const hpBefore = run.hp;
          const maxBefore = run.maxHp;
          applyCardToRun(run, card);
          // … and is exactly what taking the card does.
          expect(run.stats).toEqual(preview);

          expectSaneStats(run.stats);
          expect(run.hp).toBeGreaterThanOrEqual(hpBefore);
          expect(run.hp).toBeLessThanOrEqual(run.maxHp);
          expect(run.maxHp).toBeGreaterThanOrEqual(maxBefore);
          for (const v of run.voices) {
            expect(v.n).toBeGreaterThanOrEqual(1);
            expect(v.n).toBeLessThanOrEqual(MAX_BEATS);
          }
          expect(run.stats.powerLevel).toBeLessThanOrEqual(C.powerMaxLevel);
          expect(run.stats.pulseLevel).toBeLessThanOrEqual(C.pulseMaxLevel);
          expect(run.stats.burstLevel).toBeLessThanOrEqual(C.burstMaxLevel);
          expect(run.stats.guardLevel).toBeLessThanOrEqual(C.guardMaxLevel);
          for (let v = 0; v < 3; v++) expect(run.stats.orbLevel[v]).toBeLessThanOrEqual(C.orbMaxLevel[v]);
          // Take some damage on the way, so Sostenuto is offered in every state.
          run.hp = Math.max(1, run.hp - Math.floor(rand() * 4));
          wave += wavesPerPick;
        }
      }),
      { numRuns: 300 },
    );
  });

  it('the pool runs dry only when every card is at its cap, and rollOffers then returns nothing', () => {
    fc.assert(
      fc.property(seedArb, (seed) => {
        const rand = mulberry32(seed);
        const run = newRun();
        let guard = 0;
        for (;;) {
          const offers = rollOffers(context(run, 99), rand);
          if (offers.length === 0) break;
          applyCardToRun(run, offers[0]);
          expect(++guard).toBeLessThan(200);
        }
        expect(cardPool(context(run, 99))).toEqual([]);
        for (const v of run.voices) {
          expect(v.enabled).toBe(true);
          expect(v.n).toBe(MAX_BEATS);
        }
        expectSaneStats(run.stats);
      }),
      { numRuns: 40 },
    );
  });

  it('copyStats copies everything and shares nothing', () => {
    fc.assert(
      fc.property(seedArb, fc.integer({ min: 0, max: 40 }), (seed, picks) => {
        const rand = mulberry32(seed);
        const run = newRun();
        for (let i = 0; i < picks; i++) {
          const offers = rollOffers(context(run, 20), rand);
          if (offers.length === 0) break;
          applyCardToRun(run, offers[Math.floor(rand() * offers.length)]);
        }
        const copy = copyStats(run.stats, initialStats());
        expect(copy).toEqual(run.stats);
        expect(copy.orbitPower).not.toBe(run.stats.orbitPower);
        expect(copy.orbLevel).not.toBe(run.stats.orbLevel);
      }),
    );
  });

  it('Sostenuto never lowers HP, never overfills it, and raises the maximum by exactly its share', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 60 }), fc.double({ min: 0, max: 1, noNaN: true }), (maxHp, share) => {
        const hp = Math.floor(maxHp * share);
        const after = guardHeal(hp, maxHp);
        expect(after.maxHp).toBe(maxHp + C.guardMaxHp);
        expect(after.hp).toBeGreaterThanOrEqual(hp);
        expect(after.hp).toBeLessThanOrEqual(after.maxHp);
        expect(Number.isInteger(after.hp)).toBe(true);
      }),
    );
  });
});
