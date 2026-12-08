import { ARENA, BALANCE, BOSS, KIND, SIPHON, SPLITTER, TIMING_GUIDE } from '../config';

/**
 * The rules of the manual pulse, the Coincidence Burst and the small numeric decisions
 * around them, as pure functions: no clock, no scene, no store. `Game` calls these, and
 * the property tests in `tests/` check them directly (see docs/INVARIANTS.md).
 */

/** The pulse is ready this long before the next node's window opens, when there is that much time. */
export const PULSE_READY_MARGIN_SEC = 0.02;

/** Timing verdict of a manual pulse. `super` is the dead centre of the JUST window. */
export type Judgement = 'super' | 'just' | 'good' | 'miss';

/** @param offset signed seconds between the press and the nearest resonance crossing */
export function judgePulse(offset: number): Judgement {
  const P = BALANCE.pulse;
  const off = Math.abs(offset);
  return off <= P.superJustWindowSec ? 'super' : off <= P.justWindowSec ? 'just' : off <= P.goodWindowSec ? 'good' : 'miss';
}

export function isJust(judge: Judgement): boolean {
  return judge === 'super' || judge === 'just';
}

/** Steps of the pulse multiplier after a pulse: JUST climbs one, GOOD holds, MISS slips `missDrop`. */
export function nextCombo(combo: number, judge: Judgement): number {
  const C = BALANCE.combo;
  if (isJust(judge)) return Math.min(C.steps, combo + 1);
  if (judge === 'miss') return Math.max(0, combo - C.missDrop);
  return combo;
}

/** The pulse multiplier for a number of steps: ×1.0, ×1.1 … ×2.0. Kept as whole steps so it never drifts. */
export function comboMult(steps: number): number {
  return Math.round((1 + BALANCE.combo.step * steps) * 10) / 10;
}

/** JUSTs in a row: GOOD keeps the count, only a MISS clears it. */
export function nextStreak(streak: number, judge: Judgement): number {
  if (isJust(judge)) return streak + 1;
  return judge === 'miss' ? 0 : streak;
}

/**
 * Seconds until the pulse may be fired again: the plain recharge, cut short so that it never
 * keeps the player out of a resonance node still to come.
 *
 * The node the press was judged against is spent, unless the press was a MISS ahead of it —
 * then that same node is still to come. For every node still to come the pulse is ready
 * before its GOOD window opens, or at once when the pulse fires inside a window already open
 * (a tap is judged at pointer-down and fired at pointer-up, up to 0.4 s later).
 *
 * @param now       the audio clock when the pulse fires
 * @param judgeTime the audio clock of the press it was judged at
 * @param judge     its verdict
 * @param delta     signed seconds from `judgeTime` to the nearest resonance crossing (positive = still ahead), or null with no clock
 * @param interval  seconds between two crossings
 */
export function pulseCooldown(now: number, judgeTime: number, judge: Judgement, delta: number | null, interval: number): number {
  const P = BALANCE.pulse;
  const base = P.cooldownSec * (isJust(judge) ? P.justCooldownFactor : 1);
  if (delta === null || !(interval > 0)) return base;
  const first = judge === 'miss' && delta > 0 ? 0 : 1;
  // The first node whose window has not closed yet when the pulse fires.
  const nearest = judgeTime + delta;
  const j = Math.max(first, Math.floor((now - P.goodWindowSec - nearest) / interval) + 1);
  const opens = nearest + j * interval - P.goodWindowSec;
  return Math.max(0, Math.min(base, opens - PULSE_READY_MARGIN_SEC - now));
}

/**
 * How charged a Coincidence Burst is: full only when a whole recharge has passed since the
 * last one, weaker (by the square root of the wait) when it follows sooner.
 * @param sinceLast seconds since the previous burst
 */
export function burstCharge(sinceLast: number, cycleSec: number): number {
  const wait = sinceLast / (cycleSec * BALANCE.burst.rechargeCycles);
  return Math.sqrt(Math.min(1, Math.max(0, wait)));
}

/**
 * Whether a Coincidence Burst is a grand one (its lightning forks, a gold flourish): one that
 * had its whole recharge, or a triple unison that had at least `grandTripleCharge`. A rhythm
 * that strikes together on every beat never gets there: at most two bursts a cycle are grand.
 * @param voices how many orbits struck together (2 or 3)
 */
export function isGrandBurst(voices: number, charge: number): boolean {
  const B = BALANCE.burst;
  return charge >= B.grandCharge || (voices >= 3 && charge >= B.grandTripleCharge);
}

/** A freshly split Mite cannot be touched yet: not by damage, not by an orb. */
export function miteShielded(kind: number, age: number): boolean {
  return kind === KIND.mite && age < SPLITTER.graceSec;
}

/** Damage that gets through armour (a piercing hit ignores it). */
export function armorDamage(amount: number, armor: number, pierce: boolean): number {
  return armor > 0 && !pierce ? amount * (1 - armor) : amount;
}

/** The armour an enemy has right now: its own or a Siphon's loan, whichever is thicker, cut by Cadence Break while that lasts. */
export function effectiveArmor(own: number, lentSec: number, breakSec: number, breakFactor: number): number {
  const armor = Math.max(own, lentSec > 0 ? SIPHON.armor : 0);
  return breakSec > 0 ? armor * breakFactor : armor;
}

// ---------------------------------------------------------------------------
// The heart's movement
// ---------------------------------------------------------------------------

/** Where the heart is on the floor and how fast it is going. */
export interface CoreMotion {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

/**
 * One frame of the heart's movement: it eases toward travel speed along the input (ix, iz
 * each -1, 0 or 1), and slides along the limit of its room instead of leaving it.
 */
export function moveStep(m: CoreMotion, ix: number, iz: number, dt: number): void {
  if (!(dt > 0)) {
    m.vx = 0;
    m.vz = 0;
    return;
  }
  const len = Math.hypot(ix, iz);
  const k = 1 - Math.exp(-dt * ARENA.moveResponse);
  m.vx += ((len > 0 ? (ix / len) * ARENA.moveSpeed : 0) - m.vx) * k;
  m.vz += ((len > 0 ? (iz / len) * ARENA.moveSpeed : 0) - m.vz) * k;
  m.x += m.vx * dt;
  m.z += m.vz * dt;
  const r = Math.hypot(m.x, m.z);
  if (r > ARENA.moveRadius) {
    const nx = m.x / r;
    const nz = m.z / r;
    m.x = nx * ARENA.moveRadius;
    m.z = nz * ARENA.moveRadius;
    const out = m.vx * nx + m.vz * nz;
    if (out > 0) {
      m.vx -= out * nx;
      m.vz -= out * nz;
    }
  }
}

/**
 * Beat step: a JUST with a move key held throws the heart along its heading for an instant.
 * The speed along the heading rises by `stepBoost`, never past `stepMaxSpeed`; sideways drift is dropped.
 * Returns false (and changes nothing) when no direction is held.
 */
export function beatStep(m: CoreMotion, ix: number, iz: number): boolean {
  const len = Math.hypot(ix, iz);
  if (!(len > 0)) return false;
  const dx = ix / len;
  const dz = iz / len;
  const along = Math.max(0, m.vx * dx + m.vz * dz);
  const speed = Math.min(ARENA.stepMaxSpeed, along + ARENA.stepBoost);
  m.vx = dx * speed;
  m.vz = dz * speed;
  return true;
}

// ---------------------------------------------------------------------------
// The timing guide
// ---------------------------------------------------------------------------

/** Index of the first crossing whose ring is still on show (it lingers `trailSec` past its crossing). `x` = cycle position × nodes. */
export function guideFirst(x: number, gapSec: number): number {
  return Math.ceil(x - TIMING_GUIDE.trailSec / gapSec - 1e-9);
}

/** How many rings the guide needs at this instant: every crossing from `trailSec` ago to `leadSec` ahead. */
export function guideRingsNeeded(cyclePos: number, cycleSec: number, nodes: number): number {
  const n = Math.max(1, nodes);
  const gapSec = cycleSec / n;
  const x = cyclePos * n;
  let count = 0;
  for (let k = guideFirst(x, gapSec); (k - x) * gapSec <= TIMING_GUIDE.leadSec; k++) count++;
  return count;
}

// ---------------------------------------------------------------------------
// Bosses: actions counted in cycles of the song
// ---------------------------------------------------------------------------

/** Cycles between two actions of a boss. `lone` = the last Twin Prism standing, `phase2` = the armoured Poly-Overlord. */
export function bossPeriod(kind: number, lone: boolean, phase2: boolean): number {
  if (kind === KIND.prism) return lone ? BOSS.prismLoneCycles : BOSS.prismEveryCycles;
  if (kind === KIND.overlord) return phase2 ? BOSS.overlordPhase2Cycles : BOSS.overlordEveryCycles;
  return BOSS.coreEveryCycles;
}

/** Downbeats until a boss's first action. The second twin starts one behind the first, so their rows alternate. */
export function bossFirstWait(kind: number, first: boolean): number {
  return kind === KIND.prism && !first ? BOSS.prismEveryCycles + 1 : bossPeriod(kind, false, false);
}

/** One downbeat passes. The boss acts when this returns 0; the caller then starts the next wait with `bossPeriod`. */
export function bossCountdown(left: number): number {
  return Math.max(0, Math.round(left) - 1);
}

/**
 * One downbeat for a boss in range: how many are left afterwards (0 = it acts on this one).
 * A boss that has not warned yet never acts: it stays one downbeat away until it has.
 */
export function bossDownbeat(left: number, told: boolean): number {
  const next = bossCountdown(left);
  return next === 0 && !told ? 1 : next;
}

/** The boss warns when its next downbeat is the one it acts on. */
export function bossTells(left: number): boolean {
  return left === 1;
}

/**
 * Whether a SUPER JUST wave reaching a boss counters it: while it charges, or while it is
 * about to strike the heart (within `parryRange` of touching it and not still recoiling).
 * @param r    its distance from the heart
 * @param size its drawn size (a boss touches the heart at coreRadius + size / 2)
 */
export function canParry(charging: boolean, r: number, size: number, knock: number): boolean {
  if (charging) return true;
  return knock <= 1 && r <= BALANCE.coreRadius + size * 0.5 + BOSS.parryRange;
}
