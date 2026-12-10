import { ARENA, BALANCE, BOSS, HAZARD, INITIAL_VOICES, KIND, KNOCK, MAX_BEATS, SECTORS, SIPHON, SPLITTER, TIMING_GUIDE, TOUCH, TWO_PI, type VoiceCfg } from '../config';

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
 * One frame of the heart's movement: it eases toward travel speed along the input, and slides along
 * the limit of its room instead of leaving it. Keys give ix, iz of -1, 0 or 1 and always travel at
 * full speed; the touch stick gives anything in between, and a half-pushed stick walks at half speed.
 * No input, however long, asks for more than `moveSpeed`.
 */
export function moveStep(m: CoreMotion, ix: number, iz: number, dt: number): void {
  if (!(dt > 0)) {
    m.vx = 0;
    m.vz = 0;
    return;
  }
  const len = Math.hypot(ix, iz);
  const k = 1 - Math.exp(-dt * ARENA.moveResponse);
  const speed = len > 0 ? (ARENA.moveSpeed * Math.min(1, len)) / len : 0;
  m.vx += (ix * speed - m.vx) * k;
  m.vz += (iz * speed - m.vz) * k;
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

/** What the touch stick asks of the heart: a heading whose length is how hard it is pushed, 0 … 1. */
export interface StickInput {
  x: number;
  y: number;
}

/**
 * The touch stick: the thumb's offset from the stick's centre (px) as a move input. Nothing inside
 * the dead zone, full push at `stickRadius` and beyond, a straight ramp between — so the heart never
 * starts with a jolt, and the heading is always the thumb's.
 */
export function stickInput(dx: number, dy: number, out: StickInput): StickInput {
  const len = Math.hypot(dx, dy);
  if (!(len > TOUCH.stickDead)) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  const push = Math.min(1, (len - TOUCH.stickDead) / (TOUCH.stickRadius - TOUCH.stickDead));
  out.x = (dx / len) * push;
  out.y = (dy / len) * push;
  return out;
}

/**
 * Where the stick's centre goes when the thumb runs past its rim: dragged straight along behind it,
 * so the thumb is never more than `stickRadius` from the centre and turning back answers at once.
 * Returns the new centre coordinate for one axis pair via `out` (x, y).
 */
export function stickFollow(ox: number, oy: number, x: number, y: number, out: StickInput): StickInput {
  const dx = x - ox;
  const dy = y - oy;
  const len = Math.hypot(dx, dy);
  if (len > TOUCH.stickRadius) {
    const k = (len - TOUCH.stickRadius) / len;
    out.x = ox + dx * k;
    out.y = oy + dy * k;
  } else {
    out.x = ox;
    out.y = oy;
  }
  return out;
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

// ---------------------------------------------------------------------------
// Bracing against the heart's waves
// ---------------------------------------------------------------------------

/** How much of a wave's push gets through to an enemy that has been pushed `stress` times lately. */
export function knockbackFactor(stress: number): number {
  return Math.max(KNOCK.minFactor, 1 / (1 + Math.max(0, stress) * KNOCK.gain));
}

/** Stress fades by itself: after `dt` seconds this much is left. */
export function decayKnockStress(stress: number, dt: number): number {
  return Math.max(0, stress) * Math.exp(-Math.max(0, dt) / KNOCK.decaySec);
}

/** One more push taken. */
export function addKnockStress(stress: number): number {
  return Math.min(KNOCK.maxStress, Math.max(0, stress) + 1);
}

// ---------------------------------------------------------------------------
// Noise bolts and dissonance zones
// ---------------------------------------------------------------------------

/** Only a pulse on the beat erases a noise bolt: timing is the defence. */
export function canCancelNoiseShot(judge: Judgement): boolean {
  return isJust(judge);
}

/** Where a dissonance zone aimed at (x, z) actually lands: never outside the room the heart can move in. */
export function placeHazard(x: number, z: number, out: { x: number; z: number }): void {
  const r = Math.hypot(x, z);
  if (!Number.isFinite(r)) {
    out.x = 0;
    out.z = 0;
    return;
  }
  const k = r > ARENA.moveRadius ? ARENA.moveRadius / r : 1;
  out.x = x * k;
  out.z = z * k;
}

/**
 * How far a zone has filled: 0 on the downbeat it appeared on, 1 one cycle later (when it goes off).
 * Read off the song's own phase (cycles), so it follows the tempo and never drifts.
 */
export function hazardProgress(bornPhase: number, phaseNow: number): number {
  const p = phaseNow - bornPhase;
  return p > 0 ? Math.min(1, p) : 0;
}

/** A zone that goes off strikes the heart when the heart's centre is inside it. */
export function hazardHits(coreX: number, coreZ: number, x: number, z: number, radius: number): boolean {
  return Math.hypot(coreX - x, coreZ - z) <= radius;
}

/** One zone on the floor. */
export interface HazardSpot {
  x: number;
  z: number;
  radius: number;
}

/** How far past the first zone's outline the way out lies, and how clear of every other zone it is kept. */
const HAZARD_EXIT_PAST = 0.25;
const HAZARD_EXIT_CLEAR = 0.3;

/**
 * The way out that is always left open when zones are laid on a heart at (cx, cz): the point
 * just past the first zone's outline on the side of the arena's centre (a heart at the centre
 * leaves against its heading). It is inside the heart's room, and no zone covers it.
 */
export function hazardExit(cx: number, cz: number, vx: number, vz: number, radius: number, out: { x: number; z: number }): void {
  const c = Math.hypot(cx, cz);
  const v = Math.hypot(vx, vz);
  let ux = 1;
  let uz = 0;
  if (c > 0.2) {
    ux = -cx / c;
    uz = -cz / c;
  } else if (v > 1e-3) {
    ux = -vx / v;
    uz = -vz / v;
  }
  const far = radius + HAZARD_EXIT_PAST;
  out.x = cx + ux * far;
  out.z = cz + uz * far;
}

const exitScratch = { x: 0, z: 0 };
const spotScratch = { x: 0, z: 0 };

/**
 * Lay up to `count` zones for a heart at (cx, cz) moving at (vx, vz). The first lies under the
 * heart; the others land ahead of it and to its side, where it would run to. Every centre is
 * inside the heart's room, and the way out of `hazardExit` is never covered: a zone that would
 * cover it is turned aside, or left out.
 *
 * @returns how many were written to `out` (at least one)
 */
export function layHazards(cx: number, cz: number, vx: number, vz: number, count: number, rand: () => number, out: HazardSpot[]): number {
  const want = Math.min(out.length, Math.max(1, Math.round(count)));
  const size = (): number => HAZARD.radiusMin + rand() * (HAZARD.radiusMax - HAZARD.radiusMin);
  placeHazard(cx, cz, spotScratch);
  const first = out[0];
  first.x = spotScratch.x;
  first.z = spotScratch.z;
  first.radius = size();
  hazardExit(first.x, first.z, vx, vz, first.radius, exitScratch);

  const speed = Math.hypot(vx, vz);
  const heading = speed > 0.5 ? Math.atan2(vx, -vz) : rand() * TWO_PI;
  let n = 1;
  for (let j = 1; j < want; j++) {
    const radius = size();
    const dist = HAZARD.nearMin + rand() * (HAZARD.nearMax - HAZARD.nearMin);
    // The second lands ahead, the third to one side.
    let angle = heading + (j === 1 ? (rand() - 0.5) * 0.6 : (rand() < 0.5 ? -1 : 1) * (1.3 + rand() * 0.7));
    for (let attempt = 0; attempt < 9; attempt++) {
      placeHazard(first.x + Math.sin(angle) * dist, first.z - Math.cos(angle) * dist, spotScratch);
      if (Math.hypot(spotScratch.x - exitScratch.x, spotScratch.z - exitScratch.z) > radius + HAZARD_EXIT_CLEAR) {
        const spot = out[n++];
        spot.x = spotScratch.x;
        spot.z = spotScratch.z;
        spot.radius = radius;
        break;
      }
      angle += 0.7;
    }
  }
  return n;
}

/**
 * Whether a kind that holds its distance stands still here: within its holding distance of the
 * heart, and inside the arena (`worldR` is its distance from the arena's centre). One that is close
 * enough but still out past the rim keeps walking in, to where it can be hit.
 */
export function holdsHere(r: number, holdR: number, worldR: number): boolean {
  return r <= holdR && worldR <= ARENA.radius - ARENA.holdInset;
}

// ---------------------------------------------------------------------------
// The Jammer
// ---------------------------------------------------------------------------

/** A beat node that shares its spot with a resonance node (orbit A only): `gates` nodes spaced evenly from the downbeat. */
export function isGateNode(k: number, n: number, gates: number): boolean {
  return gates > 0 && (k * gates) % n === 0;
}

/**
 * The beat node a Jammer mutes on an orbit of `n` beats: the one whose spoke points nearest to
 * the Jammer. A node that stands where a resonance node does is never muted — the next nearest
 * is taken instead, or none (-1) when every node is one.
 *
 * @param theta the Jammer's direction from the heart (rad, 0 = -Z)
 * @param yaw   how far the orbits are turned (the rings' rotation about Y)
 * @param gates resonance nodes on this orbit (orbit A), 0 on the others
 */
export function jamTarget(theta: number, yaw: number, n: number, gates: number): number {
  if (!(n >= 1) || !Number.isFinite(theta) || !Number.isFinite(yaw)) return -1;
  // A node at angle a on its orbit points at a - yaw in the world.
  const local = theta + yaw;
  let best = -1;
  let bestGap = Infinity;
  for (let k = 0; k < n; k++) {
    if (isGateNode(k, n, gates)) continue;
    let gap = Math.abs((k / n) * TWO_PI - local) % TWO_PI;
    if (gap > Math.PI) gap = TWO_PI - gap;
    if (gap < bestGap) {
      bestGap = gap;
      best = k;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// The rim's warning arcs
// ---------------------------------------------------------------------------

/** The arc a sector uses on the rim: phase p owns (p % 2) × maxDirsPerPhase + {0, 1, 2}, so two phases running never share one. */
export function telegraphSlot(phase: number, dir: number): number {
  return (phase % 2) * SECTORS.maxDirsPerPhase + dir;
}

// ---------------------------------------------------------------------------
// Free mode (open once the game has been cleared)
// ---------------------------------------------------------------------------

/**
 * The beats one orbit may be given in Free mode: 1 … MAX_BEATS, and 0 (silent) for orbits B and C.
 * Orbit A always sounds — the resonance nodes stand on it. Anything unreadable falls back to the
 * orbit's usual count.
 */
export function clampFreeBeats(voice: number, n: number): number {
  const min = voice === 0 ? 1 : 0;
  if (!Number.isFinite(n)) return INITIAL_VOICES[voice]?.n ?? 1;
  return Math.min(MAX_BEATS, Math.max(min, Math.round(n)));
}

/**
 * The orbits a Free run opens with. A silent orbit keeps its usual beat count, so that the card
 * that awakens it later has something to offer.
 */
export function freeVoices(beats: readonly number[]): VoiceCfg[] {
  return INITIAL_VOICES.map((v, i) => {
    const n = clampFreeBeats(i, beats[i] ?? v.n);
    return n > 0 ? { n, enabled: true } : { n: v.n, enabled: false };
  });
}
