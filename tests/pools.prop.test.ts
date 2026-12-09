import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { COLORS, ENEMY_SPECS, MAX_ENEMIES, type EnemyKind } from '../src/game/config';
import { Effects } from '../src/game/render/effects';
import { EnemyField } from '../src/game/render/enemies';

const kindArb = fc.integer({ min: 0, max: ENEMY_SPECS.length - 1 }) as fc.Arbitrary<EnemyKind>;

type EnemyOp =
  | { type: 'spawn'; kind: EnemyKind; x: number; z: number }
  | { type: 'release'; pick: number }
  | { type: 'doubleRelease'; pick: number }
  | { type: 'step'; dt: number; clearOnReach: boolean }
  | { type: 'clear' };

const enemyOpArb: fc.Arbitrary<EnemyOp> = fc.oneof(
  fc.record({
    type: fc.constant('spawn' as const),
    kind: kindArb,
    x: fc.double({ min: -10, max: 10, noNaN: true }),
    z: fc.double({ min: -10, max: 10, noNaN: true }),
  }),
  fc.record({ type: fc.constant('release' as const), pick: fc.nat(MAX_ENEMIES) }),
  fc.record({ type: fc.constant('doubleRelease' as const), pick: fc.nat(MAX_ENEMIES) }),
  fc.record({
    type: fc.constant('step' as const),
    dt: fc.double({ min: 0.001, max: 0.05, noNaN: true }),
    clearOnReach: fc.boolean(),
  }),
  fc.constant({ type: 'clear' as const }),
);

function assertEnemyPoolInvariants(field: EnemyField): void {
  expect(field.activeCount).toBe(field.active.length);
  expect(field.active.length).toBeLessThanOrEqual(MAX_ENEMIES);

  const seen = new Set<number>();
  let siphons = 0;
  let jammers = 0;
  let shooters = 0;
  let striders = 0;
  for (let i = 0; i < field.active.length; i++) {
    const e = field.active[i];
    expect(e.active).toBe(true);
    expect(e.activeIdx).toBe(i);
    expect(seen.has(e.uid)).toBe(false);
    seen.add(e.uid);
    const spec = ENEMY_SPECS[e.kind];
    if (spec.aura > 0) siphons++;
    if (spec.jam > 0) jammers++;
    if (spec.shoot > 0) shooters++;
    if (spec.stride > 0) striders++;
  }
  expect(field.siphonCount).toBe(siphons);
  expect(field.jammerCount).toBe(jammers);
  expect(field.shooterCount).toBe(shooters);
  expect(field.striderCount).toBe(striders);
}

describe('dense pool invariants: EnemyField', () => {
  it('maintains dense active indices, unique uids, role counts and lossless slot recycling under arbitrary operations', () => {
    fc.assert(
      fc.property(fc.array(enemyOpArb, { minLength: 1, maxLength: 80 }), (ops) => {
        const field = new EnemyField();
        try {
          for (const op of ops) {
            switch (op.type) {
              case 'spawn':
                field.spawn(op.kind, op.x, op.z, 1, 1);
                break;
              case 'release':
                if (field.active.length > 0) {
                  field.release(field.active[op.pick % field.active.length]);
                }
                break;
              case 'doubleRelease':
                if (field.active.length > 0) {
                  const target = field.active[op.pick % field.active.length];
                  field.release(target);
                  // Releasing an already-inactive enemy must be a strict no-op.
                  field.release(target);
                }
                break;
              case 'step':
                field.step(op.dt, (e) => {
                  if (op.clearOnReach) field.clear();
                  else field.release(e);
                });
                break;
              case 'clear':
                field.clear();
                break;
            }
            assertEnemyPoolInvariants(field);
          }

          // After clearing, every single slot in MAX_ENEMIES must still be recoverable (zero leaked pool slots).
          field.clear();
          assertEnemyPoolInvariants(field);
          let spawned = 0;
          for (let i = 0; i < MAX_ENEMIES; i++) {
            if (field.spawn(0, 5, 0, 1, 1)) spawned++;
          }
          expect(spawned).toBe(MAX_ENEMIES);
          expect(field.spawn(0, 5, 0, 1, 1)).toBeNull();
          assertEnemyPoolInvariants(field);
          field.sync(0.016, 1.0);
        } finally {
          field.dispose();
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('dense pool invariants: Effects', () => {
  it('packs live particles densely, expires cleanly to zero draw range, and disposes safely', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            burstCount: fc.integer({ min: 0, max: 120 }),
            ring: fc.boolean(),
            arc: fc.boolean(),
            dome: fc.boolean(),
            dt: fc.double({ min: 0.005, max: 0.05, noNaN: true }),
          }),
          { minLength: 1, maxLength: 40 },
        ),
        (steps) => {
          const fx = new Effects();
          const p0 = { x: 1, y: 0.5, z: -2 };
          const p1 = { x: -2, y: 0.2, z: 3 };
          try {
            for (const s of steps) {
              if (s.burstCount > 0) fx.burst(p0, s.burstCount, COLORS.goldWarm, 0.5, 3.0);
              if (s.ring) fx.spawnShockwave(COLORS.goldWarm, 0.4, 3.0, 0.05, 0.4, 0.6, p0);
              if (s.arc) fx.spawnArc(p0, p1, COLORS.resonance, 0.4, 0.5, 0.03, 0.4, 0.1);
              if (s.dome) fx.spawnDome(p0, 1.5, COLORS.pulse, 0.35, 0.4);
              fx.update(s.dt, 1);
            }
            // Advance past maximum particle/effect lifetimes: everything must retire cleanly.
            for (let k = 0; k < 60; k++) fx.update(0.05, 1);
            const points = fx.group.children[fx.group.children.length - 1];
            expect(points.visible).toBe(false);
            fx.clear();
          } finally {
            fx.dispose();
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});
