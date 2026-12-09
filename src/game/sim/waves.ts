import { BOSS, ENCORE, ENEMY_SPECS, KIND, SECTORS, STAGES, TWO_PI, type EnemyKind } from '../config';

export interface SpawnEntry {
  /** Seconds after the wave begins. */
  t: number;
  kind: EnemyKind;
  /** Direction on the arena rim (radians, 0 = -Z). */
  theta: number;
  /** Extra distance beyond the spawn radius, so a pack arrives as a column. */
  depth: number;
}

/** A stretch of the wave during which the noise pours in from one to three sectors of the rim. */
export interface SectorPhase {
  /** First and last spawn of the phase (seconds after the wave begins). */
  t0: number;
  t1: number;
  /** Centre directions of the open sectors (radians, 0 = -Z). */
  dirs: number[];
}

export interface WavePlan {
  index: number;
  /** 1-based stage and position inside it. */
  stage: number;
  waveInStage: number;
  sectors: SectorPhase[];
  spawns: SpawnEntry[];
  hpMult: number;
  speedMult: number;
  /** Time of the last spawn. */
  duration: number;
  /** The boss that closes this wave, or null. */
  boss: EnemyKind | null;
  /** Multiplies the boss's own HP (1 through the three stages; an Encore boss comes back tougher). */
  bossHpMult: number;
  /** Past the last stage: the run goes on. */
  encore: boolean;
  /** Name of the enemy kind this wave introduces, if any. */
  intro: string | null;
}

type PackKind = 'drifter' | 'swarm' | 'splitter' | 'bastion' | 'strider' | 'siphon' | 'spire' | 'jammer';

/** First wave each kind may appear in. The Spire shows itself once in Stage 1 and joins the roster from Stage 2. */
export const INTRO_WAVE = { swarm: 1, splitter: 2, bastion: 3, spire: 4, strider: 6, siphon: 7, jammer: 8 } as const;

/** The kind a wave introduces, by wave number. */
const INTRO_KIND: Readonly<Record<number, EnemyKind>> = {
  [INTRO_WAVE.splitter]: KIND.splitter,
  [INTRO_WAVE.bastion]: KIND.bastion,
  [INTRO_WAVE.spire]: KIND.spire,
  [INTRO_WAVE.strider]: KIND.strider,
  [INTRO_WAVE.siphon]: KIND.siphon,
  [INTRO_WAVE.jammer]: KIND.jammer,
};

/** How long the rim warns before a sector opens: shorter stage by stage (the Encore keeps the last stage's). */
export function telegraphSecAt(stage: number): number {
  const T = SECTORS.telegraphByStage;
  return T[Math.min(T.length, Math.max(1, Math.round(stage))) - 1];
}

export function stageOf(wave: number): number {
  return Math.min(STAGES.count, Math.max(1, Math.ceil(wave / STAGES.wavesPerStage)));
}

export function waveInStage(wave: number): number {
  return ((Math.max(1, wave) - 1) % STAGES.wavesPerStage) + 1;
}

export const LAST_WAVE = STAGES.count * STAGES.wavesPerStage;

/** Waves past the last stage are the Encore: the same roster, the bosses in turn, no end. */
export function isEncore(wave: number): boolean {
  return wave > LAST_WAVE;
}

/** The boss that closes a wave (every fifth), or null. Past the last stage the three return in turn. */
export function bossOf(wave: number): EnemyKind | null {
  if (waveInStage(wave) !== BOSS.everyWaves) return null;
  const turn = Math.floor((Math.max(1, wave) - 1) / STAGES.wavesPerStage) % STAGES.bosses.length;
  return STAGES.bosses[turn];
}

/**
 * Enemy HP factor of a wave. Slightly super-linear inside a run (one upgrade per wave must
 * not be enough on its own), stepped up by each stage; the Encore simply keeps climbing the
 * same curve.
 */
export function hpMultAt(wave: number): number {
  const i = Math.max(1, wave) - 1;
  return (1 + 0.24 * i + 0.02 * i * i) * STAGES.hpFactor[stageOf(wave) - 1];
}

export function speedMultAt(wave: number): number {
  return Math.min(1.45, 1 + 0.03 * (Math.max(1, wave) - 1)) * STAGES.speedFactor[stageOf(wave) - 1];
}

/** HP factor of a wave's boss: its own fixed HP through the three stages, scaled with the wave in the Encore. */
export function bossHpMultAt(wave: number): number {
  const boss = bossOf(wave);
  if (boss === null || !isEncore(wave)) return 1;
  return (hpMultAt(wave) / hpMultAt(LAST_WAVE)) * ENCORE.bossScale[STAGES.bosses.indexOf(boss as (typeof STAGES.bosses)[number])];
}

function angularGap(a: number, b: number): number {
  const d = Math.abs(a - b) % TWO_PI;
  return d > Math.PI ? TWO_PI - d : d;
}

function pickWeighted(weights: readonly (readonly [PackKind, number])[], rand: () => number): PackKind {
  let total = 0;
  for (const [, w] of weights) total += w;
  let roll = rand() * total;
  for (const [kind, w] of weights) {
    roll -= w;
    if (roll <= 0) return kind;
  }
  return weights[0][0];
}

/** A direction at least `minGap` away from every one in `avoid` (best effort). */
function pickDirection(avoid: readonly number[], minGap: number, rand: () => number): number {
  let best = rand() * TWO_PI;
  let bestGap = -1;
  for (let i = 0; i < 24; i++) {
    const a = rand() * TWO_PI;
    let gap = Math.PI;
    for (const o of avoid) gap = Math.min(gap, angularGap(a, o));
    if (gap >= minGap) return a;
    if (gap > bestGap) {
      bestGap = gap;
      best = a;
    }
  }
  return best;
}

/**
 * Procedural wave. The noise never surrounds the arena evenly: it pours in
 * from one to three sectors of the rim, pack after pack, and then the attack
 * moves somewhere else. Each move is announced (see `telegraphSecAt`), so
 * turning the orbits to meet it and backing the heart away is a decision the
 * player has time to make.
 *
 * The roster opens up wave by wave: Drifters and a few Swarmers first,
 * Splitters from wave 2, Bastions from wave 3, one Spire in wave 4 (and Spires
 * in the roster from Stage 2), Striders from wave 6, Siphons from wave 7,
 * Jammers from wave 8. Every fifth wave ends a stage with its boss; past the last stage
 * (the Encore) the three bosses return in turn, tougher each time.
 */
export function buildWave(index: number, rand: () => number = Math.random): WavePlan {
  const stage = stageOf(index);
  const inStage = waveInStage(index);
  const boss = bossOf(index);

  const basePacks = Math.min(15, 4 + Math.round(index * 0.8));
  const packCount = boss !== null ? Math.max(4, Math.round(basePacks * 0.6)) : basePacks;
  const packGap = Math.max(1.05, 2.5 - index * 0.1) * (boss !== null ? 1.35 : 1);

  // What this wave is made of: the kind it introduces is guaranteed, the rest is drawn by weight.
  const packs: PackKind[] = [];
  if (index === 1) {
    packs.push('swarm');
    if (rand() < 0.5) packs.push('swarm');
  } else {
    if (index === INTRO_WAVE.splitter) packs.push('splitter', 'splitter');
    if (index === INTRO_WAVE.bastion) packs.push('bastion');
    if (index === INTRO_WAVE.spire) packs.push('spire');
    const weights: (readonly [PackKind, number])[] = [
      ['drifter', 3],
      ['swarm', 1.5 + Math.min(1.2, index * 0.1)],
      ['splitter', 1.3],
    ];
    if (index >= INTRO_WAVE.bastion) weights.push(['bastion', Math.min(1.2, 0.45 + 0.08 * (index - INTRO_WAVE.bastion))]);
    if (index === INTRO_WAVE.strider) packs.push('strider', 'strider');
    if (index === INTRO_WAVE.siphon) packs.push('siphon');
    if (index === INTRO_WAVE.jammer) packs.push('jammer');
    if (index >= INTRO_WAVE.strider) weights.push(['strider', 1.1]);
    if (index >= INTRO_WAVE.siphon) weights.push(['siphon', 0.6]);
    // Spires join the roster with Stage 2 (Stage 1 only ever shows the one of wave 4).
    if (stage >= 2) weights.push(['spire', 0.7]);
    if (index >= INTRO_WAVE.jammer) weights.push(['jammer', 0.55]);
    while (packs.length < packCount) packs.push(pickWeighted(weights, rand));
  }
  while (packs.length < packCount) packs.push('drifter');
  // Shuffle, but always open on plain Drifters so the first seconds are readable.
  for (let i = packs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = packs[i];
    packs[i] = packs[j];
    packs[j] = tmp;
  }
  const firstDrifter = packs.indexOf('drifter');
  if (firstDrifter > 0) {
    packs[firstDrifter] = packs[0];
    packs[0] = 'drifter';
  }

  const spawns: SpawnEntry[] = [];
  const column = (t0: number, lane: number, kind: EnemyKind, count: number, spread: number): void => {
    for (let i = 0; i < count; i++) {
      spawns.push({ t: t0 + i * 0.16, kind, theta: lane + (rand() - 0.5) * spread, depth: rand() * 0.8 });
    }
  };

  // Later stages open two sectors at once more often: a pincer the orbits cannot face all of.
  const pincerChance = stage === 1 ? (inStage >= 4 ? 0.25 : 0) : stage === 2 ? 0.5 : 0.7;
  // Late in Stage 2 and after: sometimes three at once, and sometimes a sweep that walks round the rim.
  const triangleChance = index >= SECTORS.triangleFromWave ? SECTORS.triangleChance[stage - 1] : 0;
  const sweepChance = index >= SECTORS.sweepFromWave ? SECTORS.sweepChance[stage - 1] : 0;
  const telegraph = telegraphSecAt(stage);
  const spread = SECTORS.halfWidth * 1.5;
  const sectors: SectorPhase[] = [];
  let previous: number[] = [];
  let cursor = 0;
  let sweepLeft = 0;
  let sweepSign = 1;
  let t = telegraph + 0.3;
  while (cursor < packs.length) {
    const [lo, hi] = SECTORS.packsPerPhase;
    let size = Math.min(packs.length - cursor, lo + Math.floor(rand() * (hi - lo + 1)));
    let dirs: number[];
    if (boss === KIND.prism && sectors.length === 0) {
      // The twins close from opposite sides and their escort comes with them.
      const a = rand() * TWO_PI;
      dirs = [a, a + Math.PI];
    } else {
      if (sweepLeft === 0 && sectors.length > 0 && rand() < sweepChance) {
        // A sweep begins: a run of short phases, each one sector further round the rim.
        const [slo, shi] = SECTORS.sweepPhases;
        sweepLeft = slo + Math.floor(rand() * (shi - slo + 1));
        sweepSign = rand() < 0.5 ? -1 : 1;
      }
      if (sweepLeft > 0) {
        sweepLeft--;
        const [plo, phi] = SECTORS.sweepPacks;
        size = Math.min(packs.length - cursor, plo + Math.floor(rand() * (phi - plo + 1)));
        dirs = [(previous[0] ?? rand() * TWO_PI) + sweepSign * SECTORS.sweepStep];
      } else {
        const first = pickDirection(previous, SECTORS.minShift, rand);
        if (rand() < triangleChance) {
          // Three sides at once, a third of the rim apart (give or take), so no turn of the orbits faces them all.
          const third = TWO_PI / 3;
          const slack = third - SECTORS.triangleMinGap;
          dirs = [first, first + third + (rand() - 0.5) * slack * 0.6, first - third + (rand() - 0.5) * slack * 0.6];
        } else {
          dirs = [first];
          if (rand() < pincerChance) dirs.push(pickDirection([...previous, first], 1.7, rand));
        }
      }
    }

    const t0 = t;
    const firstSpawn = spawns.length;
    for (let p = 0; p < size; p++) {
      const pack = packs[cursor + p];
      const lane = dirs[Math.floor(rand() * dirs.length)] + (rand() - 0.5) * SECTORS.halfWidth * 0.5;
      switch (pack) {
        case 'drifter':
          column(t, lane, KIND.drifter, 2 + Math.floor(rand() * Math.min(4, 1.6 + index * 0.25)), spread);
          break;
        case 'swarm': {
          // A V formation: the leader first, wingmen fanning out behind it.
          const count = index === 1 ? 3 : 4 + Math.floor(rand() * 3);
          for (let i = 0; i < count; i++) {
            const row = Math.ceil(i / 2);
            const side = i % 2 === 0 ? -1 : 1;
            spawns.push({ t: t + row * 0.1, kind: KIND.swarmer, theta: lane + side * row * 0.055, depth: row * 0.1 });
          }
          break;
        }
        case 'splitter':
          spawns.push({ t, kind: KIND.splitter, theta: lane + (rand() - 0.5) * 0.2, depth: 0 });
          column(t + 0.3, lane, KIND.drifter, index >= 3 ? 1 + Math.floor(rand() * 2) : 1, spread);
          break;
        case 'bastion':
          // The armoured cube leads; its escort hides behind it.
          spawns.push({ t, kind: KIND.bastion, theta: lane + (rand() - 0.5) * 0.16, depth: 0 });
          column(t + 0.5, lane, KIND.drifter, 2, spread * 0.8);
          break;
        case 'strider': {
          // A rank abreast: they step together on the downbeat.
          const count = 3 + Math.floor(rand() * 2);
          for (let i = 0; i < count; i++) {
            spawns.push({ t, kind: KIND.strider, theta: lane + (i - (count - 1) / 2) * 0.1, depth: 0 });
          }
          break;
        }
        case 'siphon':
          // Its escort goes in first; the Siphon follows and stops behind them.
          column(t, lane, KIND.drifter, 3, spread * 0.8);
          spawns.push({ t: t + 0.5, kind: KIND.siphon, theta: lane + (rand() - 0.5) * 0.12, depth: 0.5 });
          break;
        case 'spire':
          // It comes alone and stops near the rim: something to turn an orbit onto.
          spawns.push({ t, kind: KIND.spire, theta: lane + (rand() - 0.5) * 0.2, depth: 0 });
          break;
        case 'jammer':
          // Its escort goes in first; the Jammer stops behind them and mutes the nodes facing it.
          column(t, lane, KIND.drifter, 2, spread * 0.8);
          spawns.push({ t: t + 0.4, kind: KIND.jammer, theta: lane + (rand() - 0.5) * 0.12, depth: 0.4 });
          break;
      }
      if (p < size - 1) t += packGap * (0.8 + rand() * 0.4);
    }
    // The sector stays lit until the last enemy of its last pack is in (a column trails in behind its leader).
    let t1 = t + 0.6;
    for (let i = firstSpawn; i < spawns.length; i++) t1 = Math.max(t1, spawns[i].t + 0.2);
    sectors.push({ t0, t1, dirs });
    previous = dirs;
    cursor += size;
    // Room for the warning before the attack moves on.
    t += Math.max(packGap, telegraph + 0.5);
  }

  if (boss !== null) {
    const dirs = sectors[0].dirs;
    spawns.push({ t: sectors[0].t0 + 0.8, kind: boss, theta: dirs[0], depth: 0.4 });
    if (boss === KIND.prism) spawns.push({ t: sectors[0].t0 + 0.8, kind: boss, theta: dirs[1] ?? dirs[0] + Math.PI, depth: 0.4 });
  }

  spawns.sort((a, b) => a.t - b.t);
  return {
    index,
    stage,
    waveInStage: inStage,
    sectors,
    spawns,
    hpMult: hpMultAt(index),
    speedMult: speedMultAt(index),
    duration: spawns.length > 0 ? spawns[spawns.length - 1].t : 0,
    boss,
    bossHpMult: bossHpMultAt(index),
    encore: isEncore(index),
    intro: INTRO_KIND[index] !== undefined ? ENEMY_SPECS[INTRO_KIND[index]].name : null,
  };
}
