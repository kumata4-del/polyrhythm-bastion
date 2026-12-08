import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PhaseModel, VOICE_COUNT, type BeatEvent, type PhaseConfig } from '../src/game/audio/phaseModel';
import { coincidencesPerCycle } from '../src/game/sim/cards';
import { configArb, cycleArb, startArb, voicesArb } from './support';

/** The engine's lookahead: every scheduling call asks for beats up to `now + 0.1`. */
const LOOKAHEAD = 0.1;

const waitArb = fc.double({ min: 0, max: 12, noNaN: true });

describe('PhaseModel: phase', () => {
  it('is continuous (C0) and never runs backwards across any change of voices or tempo', () => {
    fc.assert(
      fc.property(startArb, configArb, fc.array(fc.record({ wait: waitArb, cfg: configArb }), { maxLength: 14 }), (t0, cfg0, ops) => {
        const m = new PhaseModel(cfg0);
        m.start(t0, cfg0);
        let t = t0;
        let last = m.phaseAt(t);
        expect(last).toBe(0);
        for (const op of ops) {
          const cycle = m.getConfig().cycleSec;
          const base = m.phaseAt(t);
          // Inside a segment the phase is the straight line the tempo draws.
          for (const f of [0.3, 0.7, 1]) {
            const p = m.phaseAt(t + op.wait * f);
            expect(p).toBeGreaterThanOrEqual(last);
            expect(Math.abs(p - (base + (op.wait * f) / cycle))).toBeLessThanOrEqual(1e-9 * Math.max(1, p));
            last = p;
          }
          t += op.wait;
          const before = m.phaseAt(t);
          m.updateConfig(op.cfg, t);
          const after = m.phaseAt(t);
          // The switch itself moves nothing.
          expect(Math.abs(after - before)).toBeLessThanOrEqual(1e-9 * Math.max(1, before));
          expect(m.phaseAt(t + 1e-4)).toBeGreaterThanOrEqual(after);
          last = Math.max(last, after);
        }
      }),
    );
  });

  it('keeps the cycle position inside [0, 1)', () => {
    fc.assert(
      fc.property(startArb, configArb, fc.array(fc.record({ wait: waitArb, cfg: configArb }), { maxLength: 8 }), fc.double({ min: -5, max: 400, noNaN: true }), (t0, cfg0, ops, probe) => {
        const m = new PhaseModel(cfg0);
        m.start(t0, cfg0);
        let t = t0;
        for (const op of ops) {
          t += op.wait;
          m.updateConfig(op.cfg, t);
          const pos = m.cyclePosAt(t);
          expect(pos).toBeGreaterThanOrEqual(0);
          expect(pos).toBeLessThan(1);
        }
        const pos = m.cyclePosAt(t0 + probe);
        expect(pos).toBeGreaterThanOrEqual(0);
        expect(pos).toBeLessThan(1);
      }),
    );
  });
});

describe('PhaseModel: beat scheduler', () => {
  it('emits every (voice, beat) exactly once, in time order, whatever the step between calls', () => {
    fc.assert(
      fc.property(startArb, configArb, fc.array(fc.double({ min: 0, max: 0.9, noNaN: true }), { minLength: 1, maxLength: 50 }), (t0, cfg, steps) => {
        const m = new PhaseModel(cfg);
        m.start(t0, cfg);
        const got: BeatEvent[] = [];
        let horizon = t0 - 0.2;
        for (const s of steps) {
          horizon += s;
          m.scheduleUntil(horizon, (ev) => got.push({ ...ev }));
        }
        // Globally ordered by time.
        for (let i = 1; i < got.length; i++) expect(got[i].time).toBeGreaterThanOrEqual(got[i - 1].time - 1e-9);

        for (let v = 0; v < VOICE_COUNT; v++) {
          const mine = got.filter((e) => e.voice === v);
          const voice = cfg.voices[v];
          if (!voice.enabled) {
            expect(mine.length).toBe(0);
            continue;
          }
          const beatSec = cfg.cycleSec / voice.n;
          // Beats 0, 1, 2 … with no gap and no repeat.
          for (let k = 0; k < mine.length; k++) {
            expect(mine[k].beatIndex).toBe(k % voice.n);
            expect(mine[k].isDownbeat).toBe(k % voice.n === 0);
            expect(Math.abs(mine[k].time - (t0 + k * beatSec))).toBeLessThanOrEqual(1e-9 * Math.max(1, mine[k].time));
          }
          // And exactly as many as fit before the horizon (a beat sitting on the horizon itself may fall either way).
          const due = (eps: number): number => Math.max(0, Math.floor((horizon - t0 + eps) / beatSec) + 1);
          const lo = horizon - 1e-7 < t0 ? 0 : due(-1e-7);
          const hi = horizon + 1e-7 < t0 ? 0 : due(1e-7);
          expect(mine.length).toBeGreaterThanOrEqual(lo);
          expect(mine.length).toBeLessThanOrEqual(hi);
        }
      }),
    );
  });

  it('never repeats or reorders a voice when voices or tempo change under a running scheduler', () => {
    const opArb = fc.record({
      dt: fc.double({ min: 0, max: 0.35, noNaN: true }),
      change: fc.option(configArb, { freq: 4, nil: null }),
    });
    fc.assert(
      fc.property(startArb, configArb, fc.array(opArb, { minLength: 4, maxLength: 60 }), (t0, cfg0, ops) => {
        const m = new PhaseModel(cfg0);
        m.start(t0, cfg0);
        const lastTime = [-Infinity, -Infinity, -Infinity];
        // Absolute beat number of each voice's last event, or -1 after a change that re-bases the voice.
        const lastAbs = [-1, -1, -1];
        let enabled = cfg0.voices.map((v) => v.enabled);
        let ns = cfg0.voices.map((v) => v.n);
        let now = t0;
        const onBeat = (ev: BeatEvent): void => {
          expect(enabled[ev.voice]).toBe(true);
          expect(ev.beatIndex).toBeLessThan(ns[ev.voice]);
          // A voice never sounds twice at one instant and never steps back in time.
          expect(ev.time).toBeGreaterThan(lastTime[ev.voice] + 1e-7);
          lastTime[ev.voice] = ev.time;
          // A voice whose division did not change plays on from the very next beat: none dropped, none repeated.
          const abs = ev.cycle * ns[ev.voice] + ev.beatIndex;
          if (lastAbs[ev.voice] >= 0) expect(abs).toBe(lastAbs[ev.voice] + 1);
          lastAbs[ev.voice] = abs;
          // The coincidence count is what the configuration says it is at this position.
          let others = 0;
          for (let j = 0; j < VOICE_COUNT; j++) {
            if (j !== ev.voice && enabled[j] && (ev.beatIndex * ns[j]) % ns[ev.voice] === 0) others++;
          }
          expect(ev.coincidence).toBe(others);
        };
        m.scheduleUntil(now + LOOKAHEAD, onBeat);
        for (const op of ops) {
          now += op.dt;
          if (op.change) {
            m.updateConfig(op.change, now);
            for (let v = 0; v < VOICE_COUNT; v++) {
              const next = op.change.voices[v];
              if (next.n !== ns[v] || next.enabled !== enabled[v]) lastAbs[v] = -1;
            }
            enabled = op.change.voices.map((v) => v.enabled);
            ns = op.change.voices.map((v) => v.n);
          }
          m.scheduleUntil(now + LOOKAHEAD, onBeat);
        }
        // Left alone from here on, every sounding voice ticks evenly: nothing was dropped at the last change.
        const cfg = m.getConfig();
        const tail: number[][] = [[], [], []];
        m.scheduleUntil(now + LOOKAHEAD + 2 * cfg.cycleSec, (ev) => {
          onBeat(ev);
          tail[ev.voice].push(ev.time);
        });
        for (let v = 0; v < VOICE_COUNT; v++) {
          if (!cfg.voices[v].enabled) continue;
          const beatSec = cfg.cycleSec / cfg.voices[v].n;
          expect(tail[v].length).toBeGreaterThanOrEqual(2 * cfg.voices[v].n - 1);
          for (let k = 1; k < tail[v].length; k++) expect(Math.abs(tail[v][k] - tail[v][k - 1] - beatSec)).toBeLessThanOrEqual(1e-7);
        }
      }),
    );
  });

  it('counts a Coincidence the same way from every voice, as often per cycle as the cards say', () => {
    fc.assert(
      fc.property(startArb, cycleArb, voicesArb, fc.integer({ min: 1, max: 4 }), (t0, cycleSec, voices, cycles) => {
        const cfg: PhaseConfig = { cycleSec, voices };
        const m = new PhaseModel(cfg);
        m.start(t0, cfg);
        const got: BeatEvent[] = [];
        // Stop just short of the downbeat that would open the next cycle.
        m.scheduleUntil(t0 + cycles * cycleSec - cycleSec / 200, (ev) => got.push({ ...ev }));
        // Group what sounds together.
        const groups: BeatEvent[][] = [];
        for (const ev of got) {
          const g = groups[groups.length - 1];
          if (g && Math.abs(g[0].time - ev.time) < 1e-6) g.push(ev);
          else groups.push([ev]);
        }
        let together = 0;
        for (const g of groups) {
          for (const ev of g) expect(ev.coincidence).toBe(g.length - 1);
          if (g.length >= 2) together++;
        }
        expect(together).toBe(cycles * coincidencesPerCycle(voices));
      }),
    );
  });
});

describe('PhaseModel: resonance nodes', () => {
  it('crossings come in strictly rising time under any mix of tempo and node-count changes', () => {
    const opArb = fc.record({
      dt: fc.double({ min: 0, max: 0.35, noNaN: true }),
      count: fc.option(fc.integer({ min: 1, max: 3 }), { freq: 4, nil: null }),
      cycleSec: fc.option(cycleArb, { freq: 4, nil: null }),
    });
    fc.assert(
      fc.property(startArb, cycleArb, voicesArb, fc.array(opArb, { minLength: 4, maxLength: 80 }), (t0, cycle0, voices, ops) => {
        const m = new PhaseModel({ cycleSec: cycle0, voices });
        m.start(t0);
        let now = t0;
        let last = -Infinity;
        const onCross = (time: number): void => {
          expect(time).toBeGreaterThan(last + 1e-7);
          last = time;
        };
        m.scheduleResonanceUntil(now + LOOKAHEAD, onCross);
        for (const op of ops) {
          now += op.dt;
          if (op.cycleSec !== null) m.updateConfig({ cycleSec: op.cycleSec, voices }, now);
          if (op.count !== null) m.setResonance(op.count, now);
          m.scheduleResonanceUntil(now + LOOKAHEAD, onCross);
        }
      }),
    );
  });


  it('nearestResonance is the nearest crossing, never further than half an interval', () => {
    fc.assert(
      fc.property(startArb, cycleArb, voicesArb, fc.integer({ min: 1, max: 3 }), fc.double({ min: 0, max: 300, noNaN: true }), (t0, cycleSec, voices, count, after) => {
        const m = new PhaseModel({ cycleSec, voices });
        m.start(t0);
        m.setResonance(count, t0);
        const t = t0 + after;
        const near = m.nearestResonance(t);
        expect(near).not.toBeNull();
        if (!near) return;
        expect(near.interval).toBeCloseTo(cycleSec / count, 12);
        expect(Math.abs(near.delta)).toBeLessThanOrEqual(near.interval / 2 + 1e-9);
        // t + delta sits on the grid of crossings, and `index` names the node there.
        const x = ((t + near.delta - t0) / cycleSec) * count;
        const k = Math.round(x);
        expect(Math.abs(x - k)).toBeLessThanOrEqual(1e-6);
        expect(k).toBeGreaterThanOrEqual(0);
        expect(near.index).toBe((k % count) + 0);
      }),
    );
  });

  it('before the clock starts, the nearest crossing is the first one', () => {
    fc.assert(
      fc.property(startArb, cycleArb, voicesArb, fc.integer({ min: 1, max: 3 }), fc.double({ min: 0, max: 3, noNaN: true }), (t0, cycleSec, voices, count, early) => {
        const m = new PhaseModel({ cycleSec, voices });
        m.start(t0);
        m.setResonance(count, t0);
        const near = m.nearestResonance(t0 - early);
        expect(near?.index).toBe(0);
        expect(near?.delta).toBeCloseTo(early, 9);
      }),
    );
  });

  it('schedules every crossing exactly once, in order, whatever the step between calls', () => {
    fc.assert(
      fc.property(startArb, cycleArb, voicesArb, fc.integer({ min: 1, max: 3 }), fc.array(fc.double({ min: 0, max: 0.9, noNaN: true }), { minLength: 1, maxLength: 50 }), (t0, cycleSec, voices, count, steps) => {
        const m = new PhaseModel({ cycleSec, voices });
        m.setResonance(count, 0);
        m.start(t0);
        const times: number[] = [];
        const index: number[] = [];
        let horizon = t0 - 0.2;
        for (const s of steps) {
          horizon += s;
          m.scheduleResonanceUntil(horizon, (time, i) => {
            times.push(time);
            index.push(i);
          });
        }
        const gap = cycleSec / count;
        for (let k = 0; k < times.length; k++) {
          expect(index[k]).toBe(k % count);
          expect(Math.abs(times[k] - (t0 + k * gap))).toBeLessThanOrEqual(1e-9 * Math.max(1, times[k]));
        }
        const due = (eps: number): number => (horizon + eps < t0 ? 0 : Math.floor((horizon - t0 + eps) / gap) + 1);
        expect(times.length).toBeGreaterThanOrEqual(due(-1e-7));
        expect(times.length).toBeLessThanOrEqual(due(1e-7));
      }),
    );
  });

  it('changing the node count (1 → 2 → 3, in any order) never repeats a crossing or steps back', () => {
    const opArb = fc.record({
      dt: fc.double({ min: 0, max: 0.35, noNaN: true }),
      count: fc.option(fc.integer({ min: 1, max: 3 }), { freq: 4, nil: null }),
    });
    fc.assert(
      fc.property(startArb, cycleArb, voicesArb, fc.array(opArb, { minLength: 4, maxLength: 80 }), (t0, cycleSec, voices, ops) => {
        const m = new PhaseModel({ cycleSec, voices });
        m.start(t0);
        let count = m.getResonance();
        let now = t0;
        let last = -Infinity;
        let changedAt = -Infinity;
        const onCross = (time: number, index: number): void => {
          // Never the same instant twice, never backwards.
          expect(time).toBeGreaterThan(last + 1e-7);
          last = time;
          expect(index).toBeGreaterThanOrEqual(0);
          expect(index).toBeLessThan(count);
          // It lies on the grid of the count in force, at the node it names.
          const x = ((time - t0) / cycleSec) * count;
          expect(Math.abs(x - Math.round(x))).toBeLessThanOrEqual(1e-6);
          expect(Math.round(x) % count).toBe(index);
          // And a new layout only speaks for the future.
          if (changedAt > -Infinity) expect(time).toBeGreaterThan(changedAt);
        };
        m.scheduleResonanceUntil(now + LOOKAHEAD, onCross);
        for (const op of ops) {
          now += op.dt;
          if (op.count !== null && op.count !== count) {
            m.setResonance(op.count, now);
            count = op.count;
            changedAt = now;
          }
          m.scheduleResonanceUntil(now + LOOKAHEAD, onCross);
        }
        // From here on the crossings are evenly spaced: none was lost at the last change.
        const tail: number[] = [];
        m.scheduleResonanceUntil(now + LOOKAHEAD + 2 * cycleSec, (time, index) => {
          onCross(time, index);
          tail.push(time);
        });
        expect(tail.length).toBeGreaterThanOrEqual(2 * count - 1);
        for (let k = 1; k < tail.length; k++) expect(Math.abs(tail[k] - tail[k - 1] - cycleSec / count)).toBeLessThanOrEqual(1e-7);
      }),
    );
  });
});
