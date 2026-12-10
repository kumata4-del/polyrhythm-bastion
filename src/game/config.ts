export const TWO_PI = Math.PI * 2;

export type VoiceIndex = 0 | 1 | 2;

export interface VoiceCfg {
  n: number;
  enabled: boolean;
}

export interface RingSpec {
  index: VoiceIndex;
  name: 'A' | 'B' | 'C';
  r: number;
  y: number;
  rx: number;
  rz: number;
  primary: number;
  bright: number;
  deep: number;
  emissive: number;
}

// Deep jewel-toned emissives keep ACES + bloom from whiting out while holding
// the amber (A) / cyan (B) / rose (C) identity. Values are from the reference.
export const RING_SPECS: readonly RingSpec[] = [
  { index: 0, name: 'A', r: 2.6, y: 0.35, rx: 0.09, rz: -0.06, primary: 0xffa630, bright: 0xffe29a, deep: 0xe66200, emissive: 0xc25808 },
  { index: 1, name: 'B', r: 3.85, y: -0.15, rx: -0.1, rz: 0.08, primary: 0x1ae0ff, bright: 0xb8f8ff, deep: 0x007ec4, emissive: 0x067da8 },
  { index: 2, name: 'C', r: 5.15, y: -0.65, rx: 0.13, rz: 0.1, primary: 0xff459c, bright: 0xffc2e2, deep: 0xb81878, emissive: 0xa61666 },
];

export const COLORS = {
  coincidence: 0xfff2cc,
  goldWarm: 0xffd580,
  /** The body of a downbeat crystal: deep enough to stay gold under the scene lights (goldWarm burns to white there). */
  goldDeep: 0xb47c1e,
  whiteWarm: 0xfffaf0,
  pulse: 0x9ce2ff,
  noise: 0xff3048,
  noiseHot: 0xff9a8a,
  /** Platinum: the resonance nodes and the ring that converges for them. Only ever means "press now". */
  resonance: 0xe4ecff,
  /** Armour and the boss cage: the one violet in the game, always meaning "this resists". */
  armor: 0x9a5cff,
} as const;

export const INITIAL_VOICES: readonly VoiceCfg[] = [
  { n: 3, enabled: true },
  { n: 4, enabled: true },
  { n: 5, enabled: false },
];

export const MAX_BEATS = 9;

/** The cycle never gets shorter than this, whatever is taken (Accelerando stops above it). */
export const MIN_CYCLE_SEC = 2.0;

/** Opening rhythms offered on the title screen: beats of orbit A / B, and of C once it is awakened. */
export const PRESETS = [
  { name: 'Standard', beats: [3, 4, 5] },
  { name: 'Syncopated', beats: [3, 5, 7] },
  { name: 'Dense', beats: [4, 5, 6] },
] as const;

/**
 * The choice after the presets, open once the game has been cleared: Free. Every orbit's beats
 * are set by hand and orbits B and C can be left silent (sim/rules.ts `freeVoices`).
 */
export const FREE_PRESET = PRESETS.length;

export const BALANCE = {
  cycleSec: 3.2,
  coreMaxHp: 10,
  /** Enemies closer than this to the centre strike the core. */
  coreRadius: 0.95,
  /** Just outside the arena's boundary ring (see ARENA). */
  spawnRadius: 10.9,
  node: {
    damage: 1,
    /** The gold downbeat node of each orbit hits this much harder. */
    downbeatMult: 2,
    knockback: 0.3,
  },
  /** How hard the slow of orbit C's splash holds an enemy back (speed factor), before cards. */
  slowFactor: 0.6,
  /** Being struck throws the heart's own shockwave out: it pushes the noise back but does no damage until a card arms it. */
  guard: {
    radius: 2.7,
    knockback: 1.6,
    durationSec: 0.4,
  },
  /**
   * The manual pulse. How well it is timed decides how far the wave reaches — that is the
   * difference to read at a glance. What it does to an enemy it reaches is the same for
   * JUST and GOOD. The ring that is drawn ends exactly at the radius that is struck.
   */
  pulse: {
    /** Damage of a JUST or a GOOD at multiplier ×1.0. */
    damage: 2.4,
    /** Reach of a JUST at multiplier ×1.0: well past the outermost orbit, half way to the rim. */
    radius: 6.6,
    /** GOOD reaches this share of a JUST (about the outermost orbit). */
    goodReach: 0.6,
    /** MISS only washes round the heart ... */
    missReach: 0.25,
    /** ... and does this share of the damage: mashing the button is not a plan. */
    missDamage: 0.5,
    /** Outward push by timing (one push moves an enemy of mass 1 about knockback / 4.2 units). */
    knockback: { just: 2.3, good: 1.4, miss: 0.6 },
    /**
     * Recharge after a pulse. It never outlasts the run-up to the next
     * resonance node, so a spent pulse cannot lock the player out of a JUST.
     */
    cooldownSec: 0.8,
    justCooldownFactor: 0.8,
    /** Measured from the instant a comet crosses a resonance node. */
    justWindowSec: 0.1,
    /** Wider band around JUST: a pulse that holds the multiplier and the streak. */
    goodWindowSec: 0.22,
    /** Dead centre of the JUST window: a SUPER JUST. */
    superJustWindowSec: 0.045,
    /** Extra damage factor of a SUPER JUST on top of JUST. */
    superJustMult: 1.3,
    /**
     * A SUPER JUST is answered by the orbits: the downbeat node (12 o'clock) of every sounding
     * orbit throws one more orb along its spoke at once, this much stronger than an ordinary
     * orb of that orbit (not the doubled downbeat orb). Only ever the reward for a manual
     * SUPER JUST — nothing fires it by itself. Three nodes a cycle in Stage 3 means three
     * volleys a cycle for a perfect player, so it stays close to one plain orb per orbit.
     */
    superVolleyMult: 1.2,
    /** The wave takes durationSec + durationPerUnit × radius to reach its full size: a wide one is seen crossing the field. */
    durationSec: 0.3,
    durationPerUnit: 0.05,
  },
  /**
   * The pulse multiplier, ×1.0 to ×2.0 in steps of 0.1. A JUST climbs one step (the pulse
   * that earned it already has it), a GOOD holds, a MISS slips back a few steps — never
   * straight to the floor. It multiplies pulse damage as it reads, and widens the reach a little.
   */
  combo: {
    step: 0.1,
    /** Steps to the cap: 10 JUSTs in a row reach ×2.0. */
    steps: 10,
    /** Steps a MISS costs (0.3). */
    missDrop: 3,
    /** Reach gained at the cap (+25%), growing evenly on the way up. */
    radiusBonus: 0.25,
  },
  burst: {
    /** Every cycle opens with one (all orbits share the downbeat), so it must not clear the field by itself. */
    damage: 1.0,
    /** Extra damage factor per voice beyond the second that joins the unison. */
    extraVoiceBonus: 0.5,
    radius: 4.4,
    knockback: 2.4,
    durationSec: 0.88,
    /**
     * A burst is at full strength only when this many cycles have passed since the last one.
     * Sooner than that it is weaker (by the square root of the wait): a rhythm with many
     * coincidences a cycle hits more often, but not in proportion.
     */
    rechargeCycles: 1,
    strikeDamage: 1.0,
    strikeKnockback: 0.8,
    /** Each aligned node forks a bolt into the nearest enemy within this distance. */
    strikeRange: 3.4,
    /**
     * A burst that had its whole recharge (a rhythm whose orbits meet once a cycle), or one in
     * which all three orbits meet, forks: each aligned node strikes this many enemies instead of
     * one, with a gold flourish. Damage and knockback of the wave itself do not change.
     */
    grandCharge: 0.99,
    /**
     * A triple unison counts as grand only with at least this charge (0.7 ≈ half a cycle's
     * wait). Without it an equal rhythm such as 5 : 5 : 5 — a triple unison on every beat —
     * would fork on every beat: twice the lightning for no aim and no timing.
     */
    grandTripleCharge: 0.7,
    grandForks: 2,
  },
  /** Per-pick effect of each upgrade card. Every card is meant to be worth about the same. */
  cards: {
    /** +1 Beat: the orbit also hits this much harder, so a late beat is not a token gain. */
    beatPowerMult: 1.15,
    /** Fortissimo: every orb. */
    powerMult: 1.35,
    speedMult: 1.2,
    /** Past this the orbs would fly too fast to read as orbs. */
    powerMaxLevel: 4,
    /** Orbit A — Lance: passes through this many more enemies, and the orb grows. */
    pierceAdd: 2,
    sizeMult: 1.3,
    /** Orbit B — Twin: one more orb per beat; the volley as a whole hits this much harder per pick. */
    twinTotalMult: 1.4,
    /** Orbit C — Bloom: wider splash, deeper and longer slow. */
    splashMult: 1.4,
    slowFactorMult: 0.8,
    slowSecMult: 1.3,
    /** How many times each orbit's orb card can be taken (A / B / C). */
    orbMaxLevel: [3, 3, 2],
    /** Heartbeat: a JUST pulse's damage multiplies, and its radius grows by this share of the base radius. GOOD and MISS stay as they are. */
    pulseDamageMult: 1.5,
    pulseRadiusAdd: 0.15,
    pulseMaxLevel: 2,
    /** Grand Unison. */
    burstDamageMult: 1.6,
    burstRadiusMult: 1.12,
    /**
     * Knockback is what walls the heart off: an enemy is pushed about knockback / 4.2 units per
     * burst, and the burst needs no aim and no timing. At ×1.5 and three picks an idle player on a
     * 4:4 rhythm reached Wave 13. Keep both of these low.
     */
    burstKnockMult: 1.3,
    burstMaxLevel: 2,
    /** Aegis: mends this share of the (raised) maximum, raises the maximum, arms the shockwave thrown when struck. */
    guardHealShare: 0.5,
    guardMaxHp: 3,
    guardRadiusAdd: 0.9,
    guardKnockAdd: 1.6,
    guardDamage: 2.5,
    guardMaxLevel: 3,
    /** The third orbit is a milestone, not a wave-1 pick. */
    unlockFromWave: 3,
    /** Accelerando: the whole cycle shortens by this factor per pick (3.20 → 2.75 → 2.37 s), never below MIN_CYCLE_SEC. */
    accelMult: 0.86,
    accelMaxLevel: 2,
    /** Resonant Shatter: a slowed enemy takes this much more per pick from orbit A's orb and from a JUST pulse. */
    shatterAdd: 0.45,
    shatterMaxLevel: 2,
    /** Cadence Break: a SUPER JUST pulse or a Coincidence Burst cuts armour to this share, for this long (by pick). */
    cadenceSec: [4, 7],
    cadenceArmorFactor: [0.5, 0],
    cadenceMaxLevel: 2,
    cadenceFromWave: 3,
    /** Crescendo: while the streak holds at `crescendoStreak` or more, orbs and burst bolts gain this per pick; more again at the peak. */
    crescendoAdd: 0.2,
    crescendoPeakAdd: 0.15,
    crescendoStreak: 5,
    crescendoPeakStreak: 10,
    crescendoMaxLevel: 2,
  },
} as const;

/**
 * The timing guide: one platinum ring per upcoming resonance node shrinks onto
 * the core rim and touches it exactly when a comet crosses that node.
 */
export const TIMING_GUIDE = {
  /** Seconds before its beat that a ring appears. */
  leadSec: 1.0,
  /** Where the ring starts (just inside orbit A) and where it lands (the heart's outer gyro ring). */
  startRadius: 2.5,
  targetRadius: 1.2,
  /** A ring keeps shrinking this long after its beat, so a late-but-JUST press still sees it on the rim. */
  trailSec: 0.1,
  maxRings: 4,
} as const;

export interface OrbSpec {
  /** Multiplier on BALANCE.node.damage. */
  damage: number;
  /** World units per second. */
  speed: number;
  /**
   * How far it looks for something to hit. With a cone: from the node, to lean its aim onto an
   * enemy inside the cone. A homing orb: around itself as it flies. 0 = it never aims.
   */
  acquire: number;
  /**
   * Half-angle (rad) around the node's spoke inside which the orb leans onto an enemy as it
   * leaves. 0 = it leaves straight along the spoke.
   */
  cone: number;
  /** Drawn radius of the orb, and how close it must pass to an enemy to hit it. */
  radius: number;
  /** Furthest it flies. It fades out over the end of it — or, if it bursts, bursts there. */
  travel: number;
  /** Enemies it passes through before it is spent. */
  pierce: number;
  /** Ignores armour. */
  armorPierce: boolean;
  /** Homing: how fast it turns onto an enemy it has found (rad/s). 0 flies straight. */
  turn: number;
  /** Bursts on impact or at the end of its flight: everything within this radius is hit. 0 = single target. */
  splash: number;
  /** Seconds of slow the splash leaves (bosses shrug most of it off). */
  slowSec: number;
}

/**
 * Every orbit attacks the same way: when its comet strikes a beat node, that node throws an
 * orb of energy — on every beat, whether or not anything is there. The orb leaves outward along
 * the node's own spoke (core → node), so turning the orbits is how the fire is aimed.
 * A — big, fast and straight; it leans onto an enemy within a narrow cone of its spoke, passes
 *     through the first enemy it meets, and through armour.
 * B — homing: it flies out and curves onto the first enemy that comes within its sight.
 * C — bursts on the first enemy it meets, or at the end of its short flight: a small area of
 *     damage and a short slow.
 */
export const ORBS: readonly OrbSpec[] = [
  { damage: 1.4, speed: 15, acquire: 5.0, cone: 0.35, radius: 0.24, travel: 7.5, pierce: 1, armorPierce: true, turn: 0, splash: 0, slowSec: 0 },
  { damage: 1.0, speed: 9.5, acquire: 2.8, cone: 0, radius: 0.17, travel: 6.5, pierce: 0, armorPierce: false, turn: 7, splash: 0, slowSec: 0 },
  { damage: 0.85, speed: 7.5, acquire: 0, cone: 0, radius: 0.2, travel: 3.0, pierce: 0, armorPierce: false, turn: 0, splash: 1.15, slowSec: 1.2 },
];

/** Orbs in flight at once. Every beat throws one (orbit B up to four), and none flies longer than a second: nine-beat orbits never come close. */
export const MAX_ORBS = 72;

/**
 * The resonance nodes: the only nodes the manual pulse is judged against.
 * A ring closes on each one as the comet approaches it.
 */
export const RESONANCE_NODE = {
  /** Size against an ordinary beat crystal. */
  scale: 1.6,
  /** The closing ring appears this long before the comet arrives. */
  convergeSec: 0.45,
  /** Where the closing ring starts and where it lands (the node's outer halo). */
  convergeFrom: 1.7,
  convergeTo: 0.62,
} as const;

/** The arena: a fixed ring the noise crosses, and the room the heart has to move inside it. */
export const ARENA = {
  /** Radius of the boundary ring. */
  radius: 10.4,
  /** How far the heart may travel from the centre (the outer orbit stays inside the ring). */
  moveRadius: 3.8,
  /** Faster than anything that chases it, but not by much: getting clear of a zone or a pincer in time is what the beat step is for. */
  moveSpeed: 3.0,
  /**
   * A kind that holds its distance (Spire, Siphon, Jammer) only stops once it is this far inside the
   * boundary ring. The heart can stand close to the rim: without this, one that spawns already within
   * its holding distance would stop outside the arena, where no orb or pulse reaches it.
   */
  holdInset: 0.9,
  /** How quickly the heart reaches travel speed and stops (1/s). */
  moveResponse: 9,
  /**
   * Beat step: a JUST while a move key is held kicks the heart this much faster along its
   * heading, for an instant (it eases back to travel speed at `moveResponse`). Never past `stepMaxSpeed`.
   */
  stepBoost: 6.5,
  stepMaxSpeed: 10.5,
  /** The camera trails this share of the heart's offset, at this rate (1/s). */
  cameraFollow: 0.5,
  cameraRate: 2.4,
} as const;

/**
 * Touch play. A thumb that lands on the left of the screen becomes a stick, drawn under it for as long as
 * it stays down; anywhere else a drag turns the orbits. A tap, on either side, is the pulse.
 */
export const TOUCH = {
  /** Touches that start left of this share of the width steer the heart. */
  stickZone: 0.5,
  /** A thumb this many px from where it landed has not moved yet (so a tap on the stick side is still a tap). */
  stickDead: 10,
  /** Full speed at this many px from the centre of the stick. Past it, the centre is dragged along behind the thumb. */
  stickRadius: 54,
} as const;

/** Where the noise comes from: one to three sectors of the rim at a time, announced before they open. */
export const SECTORS = {
  /** Half-width (rad) of a sector on the rim. */
  halfWidth: 0.34,
  /** The warning arc lights this long before the first enemy of a new sector appears, by stage (see `telegraphSecAt`). */
  telegraphByStage: [1.5, 1.3, 1.1],
  /** A new sector is at least this far (rad) from the ones it replaces. */
  minShift: 1.2,
  /** Packs sent from a sector before the attack moves on. */
  packsPerPhase: [3, 5],
  /** Sectors open at once, and the arcs the rim can show: two consecutive phases of that many. */
  maxDirsPerPhase: 3,
  maxArcs: 6,
  /**
   * Triangle pincer: three sectors at once, at least `triangleMinGap` apart, from this wave on —
   * by stage, the chance that a phase is one (the Encore counts as the last stage).
   */
  triangleFromWave: 9,
  triangleChance: [0, 0.2, 0.35],
  triangleMinGap: 1.4,
  /**
   * Sweep: a run of short single-sector phases that walks round the rim, `sweepStep` rad at a
   * time, each announced like any other. From this wave on; by stage, the chance a phase starts one.
   */
  sweepFromWave: 9,
  sweepChance: [0, 0.22, 0.28],
  sweepStep: 0.75,
  sweepPhases: [3, 4],
  sweepPacks: [1, 2],
} as const;

/**
 * 0 Drifter / 1 Swarmer / 2 Bastion / 3 Splitter / 4 Mite (a Splitter fragment) /
 * 5 Dissonance Core / 6 Twin Prism / 7 Poly-Overlord (the three stage bosses) /
 * 8 Strider / 9 Siphon (from Stage 2) / 10 Spire (shoots from the rim) / 11 Jammer (mutes beat nodes).
 */
export type EnemyKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;

export const KIND = { drifter: 0, swarmer: 1, bastion: 2, splitter: 3, mite: 4, boss: 5, prism: 6, overlord: 7, strider: 8, siphon: 9, spire: 10, jammer: 11 } as const;

/** `shard` is a tall thin octahedron (a needle), `gem` a wide flat one, `spire` a four-sided tower, `hourglass` two cones tip to tip. */
export type EnemyShape = 'octa' | 'tetra' | 'cube' | 'dodeca' | 'icosa' | 'prism' | 'shard' | 'gem' | 'spire' | 'hourglass';

export interface EnemySpec {
  kind: EnemyKind;
  name: string;
  shape: EnemyShape;
  hp: number;
  speed: number;
  /** Spread of individual speeds (fraction). Low = the pack holds its formation. */
  speedJitter: number;
  coreDamage: number;
  score: number;
  size: number;
  spin: number;
  /** Resistance to knockback. */
  mass: number;
  /** Fraction of non-piercing damage shrugged off (an enemy can change its own at run time). */
  armor: number;
  /** Kill sound weight: 0 light, 1 normal, 2 heavy. */
  weight: 0 | 1 | 2;
  /** A stage boss: own HP bar, HP ignores the wave multiplier, strikes the core and recoils instead of dying on it. */
  boss: boolean;
  /** Wears the violet counter-rotating cage. */
  cage: boolean;
  /** Steps toward the heart on every downbeat with this much thrust (0 = it does not). Slowed, it steps shorter. */
  stride: number;
  /** Stops at its holding distance (holdMin…holdMax from the heart) for this many seconds before it comes on (0 = never stops). */
  hold: number;
  holdMin: number;
  holdMax: number;
  /** Fires a noise bolt at the heart on the downbeat, every this-many cycles, once it is in place (0 = never). */
  shoot: number;
  /** Mutes the beat node nearest its direction on every orbit while it is within JAMMER.range (0 = it does not). */
  jam: number;
  /** While it lives, enemies within this radius of it wear SIPHON.armor (0 = none). */
  aura: number;
  /** Wire edge, hot edge and the two body tones (facing / grazing), all linear RGB hex. */
  edge: number;
  hot: number;
  bodyA: number;
  bodyB: number;
}

export const ENEMY_SPECS: readonly EnemySpec[] = [
  // Drifter — the standard noise: a red octahedron.
  { kind: 0, name: 'Drifter', shape: 'octa', hp: 3, speed: 0.76, speedJitter: 0.08, coreDamage: 1, score: 10, size: 0.42, spin: 2.0, mass: 1, armor: 0, weight: 1, boss: false, cage: false, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xff3048, hot: 0xff9a8a, bodyA: 0x4d091c, bodyB: 0x1c051a },
  // Swarmer — small, fast, fragile, flies in formation: a sharp yellow-orange tetrahedron.
  { kind: 1, name: 'Swarmer', shape: 'tetra', hp: 1, speed: 1.26, speedJitter: 0.02, coreDamage: 1, score: 6, size: 0.3, spin: 4.2, mass: 0.7, armor: 0, weight: 0, boss: false, cage: false, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xffc818, hot: 0xfff3a8, bodyA: 0x5a2c00, bodyB: 0x261000 },
  // Bastion — slow armoured cube. Orbit A's beam and Coincidence Bursts cut through the armour.
  { kind: 2, name: 'Bastion', shape: 'cube', hp: 12, speed: 0.32, speedJitter: 0.04, coreDamage: 2, score: 80, size: 0.62, spin: 0.55, mass: 2.6, armor: 0.5, weight: 2, boss: false, cage: false, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xf01830, hot: 0xff8a8a, bodyA: 0x2a0a5a, bodyB: 0x0c0326 },
  // Splitter — bursts into Mites when destroyed: a lime / emerald dodecahedron.
  { kind: 3, name: 'Splitter', shape: 'dodeca', hp: 5, speed: 0.55, speedJitter: 0.06, coreDamage: 1, score: 30, size: 0.5, spin: 1.2, mass: 1.3, armor: 0, weight: 1, boss: false, cage: false, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0x8dff4a, hot: 0xe2ffc0, bodyA: 0x064a2c, bodyB: 0x021c16 },
  // Mite — what a Splitter leaves behind.
  { kind: 4, name: 'Mite', shape: 'dodeca', hp: 1, speed: 1.0, speedJitter: 0.1, coreDamage: 1, score: 5, size: 0.22, spin: 3.4, mass: 0.6, armor: 0, weight: 0, boss: false, cage: false, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0x8dff4a, hot: 0xe2ffc0, bodyA: 0x064a2c, bodyB: 0x021c16 },
  // Dissonance Core — Stage 1 boss: a caged icosahedron that calls Swarmers.
  { kind: 5, name: 'Dissonance Core', shape: 'icosa', hp: 84, speed: 0.17, speedJitter: 0, coreDamage: 2, score: 600, size: 1.05, spin: 0.42, mass: 9, armor: 0, weight: 2, boss: true, cage: true, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xff2848, hot: 0xffd0c8, bodyA: 0x2a0630, bodyB: 0x0a0214 },
  // Twin Prism — Stage 2 boss: two armoured prisms closing from opposite sides, sending rows of Drifters in turn.
  { kind: 6, name: 'Twin Prism', shape: 'prism', hp: 62, speed: 0.19, speedJitter: 0, coreDamage: 2, score: 500, size: 0.82, spin: 0.6, mass: 7, armor: 0.5, weight: 2, boss: true, cage: false, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xff2848, hot: 0xffd0c8, bodyA: 0x2a0a5a, bodyB: 0x0c0326 },
  // Poly-Overlord — the final boss: cycles through several attacks and armours up when half broken.
  { kind: 7, name: 'Poly-Overlord', shape: 'icosa', hp: 230, speed: 0.15, speedJitter: 0, coreDamage: 3, score: 2000, size: 1.3, spin: 0.3, mass: 12, armor: 0, weight: 2, boss: true, cage: true, stride: 0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xff2848, hot: 0xffe0d8, bodyA: 0x3a0420, bodyB: 0x0a0214 },
  // Strider — a tall magenta-crimson needle that barely drifts, then steps sharply at the heart on every downbeat.
  { kind: 8, name: 'Strider', shape: 'shard', hp: 4, speed: 0.2, speedJitter: 0.02, coreDamage: 1, score: 18, size: 0.42, spin: 1.1, mass: 1.1, armor: 0, weight: 1, boss: false, cage: false, stride: 5.0, hold: 0, aura: 0, holdMin: 0, holdMax: 0, shoot: 0, jam: 0, edge: 0xff2060, hot: 0xffa8c0, bodyA: 0x3a0624, bodyB: 0x12040e },
  // Siphon — a flat crimson-and-violet gem that stops short of the orbits and lends armour to everything near it.
  { kind: 9, name: 'Siphon', shape: 'gem', hp: 8, speed: 0.62, speedJitter: 0.04, coreDamage: 1, score: 60, size: 0.5, spin: 1.0, mass: 1.6, armor: 0.25, weight: 1, boss: false, cage: false, stride: 0, hold: 12, aura: 2.6, holdMin: 5.8, holdMax: 6.8, shoot: 0, jam: 0, edge: 0xff3048, hot: 0xd8b8ff, bodyA: 0x3a1070, bodyB: 0x10052a },
  // Spire — a crimson tower that stops near the rim and fires a noise bolt at the heart every other downbeat.
  { kind: 10, name: 'Spire', shape: 'spire', hp: 4, speed: 0.6, speedJitter: 0.04, coreDamage: 1, score: 50, size: 0.5, spin: 0.8, mass: 1.4, armor: 0, weight: 1, boss: false, cage: false, stride: 0, hold: 14, aura: 0, holdMin: 7.2, holdMax: 8.4, shoot: 2, jam: 0, edge: 0xff3048, hot: 0xffb0a0, bodyA: 0x5a0a16, bodyB: 0x1e0408 },
  // Jammer — a near-black hourglass with crimson edges that stops short of the orbits and mutes the beat nodes facing it.
  { kind: 11, name: 'Jammer', shape: 'hourglass', hp: 7, speed: 0.66, speedJitter: 0.04, coreDamage: 1, score: 70, size: 0.52, spin: 1.6, mass: 1.5, armor: 0, weight: 1, boss: false, cage: false, stride: 0, hold: 11, aura: 0, holdMin: 5.4, holdMax: 6.6, shoot: 0, jam: 1, edge: 0xff3048, hot: 0xff9a8a, bodyA: 0x14040a, bodyB: 0x040104 },
];

/** The Siphon's lent armour (it stops just outside orbit C to lend it: its `holdMin` / `holdMax`). */
export const SIPHON = {
  /** Fraction of non-piercing damage an enemy inside the aura shrugs off. */
  armor: 0.4,
  /** The lent armour outlasts the aura by this long (so it does not flicker at the edge). */
  lingerSec: 0.3,
} as const;

export const SPLITTER = {
  minMites: 2,
  maxMites: 3,
  /** Mites are flung outward and sideways before they turn back on the core. */
  scatterKnock: 1.6,
  scatterSpin: 0.9,
  /** A fresh Mite ignores damage this long, so the blast that broke the Splitter does not erase the split. */
  graceSec: 0.3,
} as const;

/**
 * Noise bolts: what a Spire (and a boss) throws at the heart. Slow enough to read and walk out
 * of; a JUST or SUPER JUST pulse wave erases the ones its front reaches, nothing else does.
 */
export const NOISE_SHOT = {
  /** World units per second: an aimed bolt, and the slower ones of a boss's fan. */
  speed: 3.7,
  fanSpeed: 3.0,
  /** Angle between neighbours of a three-way fan (rad). */
  fanSpread: 0.3,
  radius: 0.2,
  damage: 1,
  /** Score for erasing one with a JUST. */
  cancelScore: 15,
  /** A bolt is gone once it is this far past the arena's boundary. */
  exitMargin: 1.0,
  /** A shooter starts counting once it is within this much of its holding distance. */
  readySlack: 0.9,
} as const;

export const MAX_NOISE_SHOTS = 48;

/**
 * Dissonance zones: a crimson circle on the floor, fixed in the world, that fills for exactly
 * one cycle from the downbeat it appears on and goes off on the next. A heart still inside is struck.
 */
export const HAZARD = {
  radiusMin: 1.65,
  radiusMax: 2.1,
  damage: 1,
  /** The afterglow of one that went off. */
  fadeSec: 0.25,
  /** A second or third zone lands this far from the heart, on the side it is heading for. */
  nearMin: 2.3,
  nearMax: 3.1,
  /** How many at once: Twin Prism (in turn with its rows), Poly-Overlord (with its sidestep and its charge), an ordinary wave. */
  prismZones: [1, 2],
  overlordZones: [2, 3],
  waveZones: [1, 2],
  /** Ordinary waves of the last stage and the Encore: zones every this-many cycles. */
  waveFromStage: 3,
  waveEveryCycles: [3, 4],
} as const;

export const MAX_HAZARDS = 8;

/** The Jammer mutes beat nodes only while it is this close to the heart. */
export const JAMMER = {
  range: 7.5,
  /** Seconds between two flickers of the thread that ties it to the nodes it mutes. */
  threadEverySec: 0.38,
} as const;

/**
 * Bracing: every wave from the heart that pushes an enemy (manual pulse, Coincidence Burst,
 * the recoil when struck) makes the next push weaker — factor 1 / (1 + stress × gain), never
 * below `minFactor`. Stress fades with `decaySec`. A counter and a boss's own recoil ignore it.
 */
export const KNOCK = {
  /** Each wave that pushes an enemy adds 1 to its stress; the next push is worth 1 / (1 + stress × gain) … */
  gain: 0.65,
  /** … but never less than this. */
  minFactor: 0.25,
  /**
   * Stress drains with this time constant. Measured: at 3.5 s the three JUSTs a cycle of Stage 3 pin every
   * enemy at the floor for good (a pulse pushes nothing, and perfect timing loses to a pack that walks in);
   * at 2.0 s they settle near ×0.45, and only rhythms that burst on every beat (4:4, 5:5:5) reach the floor.
   */
  decaySec: 2.0,
  maxStress: 6,
} as const;

/** Three stages of five waves; the fifth wave of each is its boss. */
export const STAGES = {
  count: 3,
  wavesPerStage: 5,
  /** Resonance nodes on orbit A (= manual JUST chances per cycle), by stage. */
  resonance: [1, 2, 3],
  /**
   * Each stage hands the player another resonance node (one more pulse per cycle), so the
   * noise steps up with it: enemy HP and speed are multiplied by these on top of the per-wave
   * curve. Stage 1 stays at 1 — it is where the controls are learned.
   */
  hpFactor: [1, 2.1, 2.3],
  speedFactor: [1, 1.1, 1.15],
  /** The boss that closes each stage. */
  bosses: [KIND.boss, KIND.prism, KIND.overlord],
} as const;

export const BOSS = {
  /** A boss closes every this-many waves (= STAGES.wavesPerStage). */
  everyWaves: 5,
  /** A boss that touches the heart strikes it and is thrown back this hard instead of being spent. */
  recoilKnock: 15,
  /** Summons begin once it is within this distance of the heart. */
  summonInsideRadius: 9.5,
  /**
   * Bosses act on the downbeat, counted in cycles of the song — never on a timer. One node
   * crossing (Stage 1: one cycle) before each action the boss flashes and a low note warns.
   */
  /** Dissonance Core: a flight of Swarmers every this-many cycles. */
  coreEveryCycles: 2,
  summonCount: 4,
  /** Twin Prism: each sends a row of Drifters every two cycles, in turn; the survivor of the pair sends one every cycle. */
  prismEveryCycles: 2,
  prismLoneCycles: 1,
  prismRow: 4,
  /** Poly-Overlord: one pattern per interval (swarm → sidestep → splitters → charge), every cycle once armoured. */
  overlordEveryCycles: 2,
  overlordPhase2Cycles: 1,
  overlordPhase2At: 0.5,
  overlordPhase2Armor: 0.5,
  /** Swarmers of its first pattern (before / after it armours up) and Splitters of its third. */
  overlordSwarm: [5, 5],
  overlordSplitters: 2,
  overlordSidestep: 2.3,
  overlordCharge: 6,
  overlordChargeSec: 1.3,
  /**
   * Counter: a SUPER JUST whose wave reaches a boss while it charges, or while it is this close
   * to striking the heart, breaks the attack — it is thrown back, slowed and hurt.
   */
  parryRange: 0.6,
  parryKnock: 17,
  parryStunSec: 1.5,
  parryDamage: 10,
  /** Killing a stage boss lets the player take this many of the three offered cards. */
  rewardPicks: 2,
} as const;

/** After the last stage: the run goes on for as long as the heart holds. */
export const ENCORE = {
  /**
   * Bosses return in turn every five waves. Their HP follows the wave's own curve from the
   * last stage on, times this per boss — which makes each about as long a fight as the
   * Poly-Overlord was (Twin Prism's is per twin).
   */
  bossScale: [2.7, 2.2, 1],
} as const;

/**
 * The song. Every pitch is a semitone count above D4. The three orbits play a small phrase
 * through the chord of the moment: beat 0 always lands on the chord's `home` note for that
 * orbit (root / upper anchor / top), the other beats walk its tones by the orbit's motif —
 * so one more beat on an orbit is one more note in its phrase.
 *
 * Upper tones are all inside D major pentatonic (D E F# A B), the scale every manual-action
 * sound uses; only the bass roots leave it (G), and they stay inside D major.
 */
export const MUSIC = {
  rootHz: 293.66,
  chords: {
    D: { root: 0, home: [0, 7, 16], tones: [0, 4, 7, 2, 9] },
    G: { root: -7, home: [-7, 9, 16], tones: [9, 0, 4, 7] },
    Bm: { root: -3, home: [-3, 7, 12], tones: [9, 0, 4, 7, 2] },
    A: { root: -5, home: [-5, 9, 14], tones: [7, 9, 2, 4] },
    Em: { root: -10, home: [-10, 9, 14], tones: [2, 7, 9, 0] },
  },
  /** Four cycles, round and round, by stage: an open major loop, then one that starts in the minor, then one that never quite comes home. */
  progressions: [
    ['D', 'G', 'Bm', 'A'],
    ['Bm', 'G', 'D', 'A'],
    ['Bm', 'G', 'Em', 'A'],
  ],
  /** Lowest and highest semitone each orbit may play. */
  registers: [
    [-8, 7],
    [4, 17],
    [12, 26],
  ],
  /** Steps through the orbit's tones on beats 1, 2, 3 … (beat 0 is always `home`). */
  motifs: [
    [2, 1, 3, 1, 2, 4, 1, 3],
    [1, 3, 2, 4, 1, 2, 3, 5],
    [2, 4, 1, 3, 2, 5, 3, 1],
  ],
  /** A low octave under orbit A's downbeat, by stage (Stage 1 has none), and a pedal D under a boss. */
  subGain: [0, 0.07, 0.11],
  bossPedalGain: 0.1,
  /** Pulse multiplier (0..1 of its range) from which the fine ticks, and then the octave sparkle, join the beats. */
  tickFrom: 0.5,
  sparkleFrom: 1,
} as const;

export const MAX_ENEMIES = 180;
