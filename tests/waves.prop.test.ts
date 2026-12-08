import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { STAGES } from '../src/game/config';
import { buildWave, LAST_WAVE, stageOf, waveInStage } from '../src/game/sim/waves';
import { expectSaneWave } from './checks';
import { mulberry32, seedArb } from './support';

describe('waves', () => {
  it('every wave of the three stages is ordered, announced, and carries the boss it should', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: LAST_WAVE }), seedArb, (index, seed) => {
        const w = buildWave(index, mulberry32(seed));
        expectSaneWave(w, index);
        if (w.boss !== null) expect(w.boss).toBe(STAGES.bosses[w.stage - 1]);
      }),
      { numRuns: 400 },
    );
  });

  it('inside a stage, the noise only ever gets tougher and faster', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: LAST_WAVE - 1 }), (index) => {
        const a = buildWave(index, mulberry32(1));
        const b = buildWave(index + 1, mulberry32(1));
        expect(b.hpMult).toBeGreaterThan(a.hpMult);
        expect(b.speedMult).toBeGreaterThanOrEqual(a.speedMult);
      }),
    );
  });

  it('stage and wave-in-stage are consistent for any wave number', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 400 }), (wave) => {
        expect(stageOf(wave)).toBeGreaterThanOrEqual(1);
        expect(stageOf(wave)).toBeLessThanOrEqual(STAGES.count);
        expect(waveInStage(wave)).toBeGreaterThanOrEqual(1);
        expect(waveInStage(wave)).toBeLessThanOrEqual(STAGES.wavesPerStage);
        expect(waveInStage(wave + STAGES.wavesPerStage)).toBe(waveInStage(wave));
      }),
    );
  });
});
