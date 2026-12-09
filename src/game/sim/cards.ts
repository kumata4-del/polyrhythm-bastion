import { BALANCE, MAX_BEATS, MIN_CYCLE_SEC, ORBS, type VoiceCfg, type VoiceIndex } from '../config';

export type CardKind = 'beat' | 'unlock' | 'power' | 'orb' | 'pulse' | 'burst' | 'guard' | 'tempo' | 'shatter' | 'cadence' | 'crescendo';

export interface CardDef {
  id: string;
  kind: CardKind;
  voice?: VoiceIndex;
  title: string;
  /** What changes, in a few characters (e.g. "軌道B の拍数"). */
  stat: string;
  /** Before → after, the headline of the card. */
  from: string;
  to: string;
  /** The size of the change at a glance (e.g. "威力 +35% · 弾速 +20%"). */
  gain: string;
  /** Full sentence, for assistive tech and tooltips. */
  desc: string;
  /** Voice ratio after taking this card (beat / unlock cards), for the glyph. */
  preview?: VoiceCfg[];
}

/** What the cards taken so far add up to. Everything the weapons do is derived from this. */
export interface RunStats {
  /** Picks of Fortissimo: every orb's damage and speed. */
  powerLevel: number;
  /** Per-orbit orb damage (each +1 Beat on an orbit raises its own). */
  orbitPower: [number, number, number];
  /** Picks of the three orb cards: A Marcato / B Divisi / C Fermata. */
  orbLevel: [number, number, number];
  pulseLevel: number;
  burstLevel: number;
  guardLevel: number;
  /** Picks of Accelerando, and the cycle length they leave (always `cycleSecAt(tempoLevel)`). */
  tempoLevel: number;
  cycleSec: number;
  /** Picks of Resonant Shatter / Cadence Break / Crescendo. */
  shatterLevel: number;
  cadenceLevel: number;
  crescendoLevel: number;
}

export function initialStats(): RunStats {
  return {
    powerLevel: 0,
    orbitPower: [1, 1, 1],
    orbLevel: [0, 0, 0],
    pulseLevel: 0,
    burstLevel: 0,
    guardLevel: 0,
    tempoLevel: 0,
    cycleSec: BALANCE.cycleSec,
    shatterLevel: 0,
    cadenceLevel: 0,
    crescendoLevel: 0,
  };
}

export function copyStats(from: RunStats, into: RunStats): RunStats {
  into.powerLevel = from.powerLevel;
  for (let v = 0; v < 3; v++) {
    into.orbitPower[v] = from.orbitPower[v];
    into.orbLevel[v] = from.orbLevel[v];
  }
  into.pulseLevel = from.pulseLevel;
  into.burstLevel = from.burstLevel;
  into.guardLevel = from.guardLevel;
  into.tempoLevel = from.tempoLevel;
  into.cycleSec = from.cycleSec;
  into.shatterLevel = from.shatterLevel;
  into.cadenceLevel = from.cadenceLevel;
  into.crescendoLevel = from.crescendoLevel;
  return into;
}

const VOICE_NAMES = ['A', 'B', 'C'] as const;
const C = BALANCE.cards;
const pct = (mult: number): string => `${mult >= 1 ? '+' : '−'}${Math.round(Math.abs(mult - 1) * 100)}%`;
const times = (mult: number): string => `×${mult.toFixed(2)}`;

// ---------------------------------------------------------------------------
// What the stats mean in play. The game and the card previews both read these,
// so a preview can never show something the card would not do.
// ---------------------------------------------------------------------------

/** Fortissimo's factor on every orb's damage. */
export function powerMult(s: RunStats): number {
  return Math.pow(C.powerMult, s.powerLevel);
}

/** Orbs a node of this orbit throws per beat (orbit B's Divisi adds one per pick). */
export function orbCount(s: RunStats, voice: number): number {
  return voice === 1 ? 1 + s.orbLevel[1] : 1;
}

/** Damage of one orb. A Divisi volley is worth `twinTotalMult` per pick in total, shared between its orbs. */
export function orbDamage(s: RunStats, voice: number, downbeatNode: boolean): number {
  const volley = voice === 1 ? Math.pow(C.twinTotalMult, s.orbLevel[1]) / (1 + s.orbLevel[1]) : 1;
  return BALANCE.node.damage * ORBS[voice].damage * powerMult(s) * s.orbitPower[voice] * volley * (downbeatNode ? BALANCE.node.downbeatMult : 1);
}

export function orbSpeed(s: RunStats, voice: number): number {
  return ORBS[voice].speed * Math.pow(C.speedMult, s.powerLevel);
}

/** Drawn radius and hit radius of an orb (orbit A's Marcato enlarges it). */
export function orbRadius(s: RunStats, voice: number): number {
  return ORBS[voice].radius * (voice === 0 ? Math.pow(C.sizeMult, s.orbLevel[0]) : 1);
}

/** Enemies an orb passes through before it is spent. */
export function orbPierce(s: RunStats, voice: number): number {
  return ORBS[voice].pierce + (voice === 0 ? C.pierceAdd * s.orbLevel[0] : 0);
}

/** Radius of orbit C's burst on impact. */
export function splashRadius(s: RunStats): number {
  return ORBS[2].splash * Math.pow(C.splashMult, s.orbLevel[2]);
}

/** Speed factor of a slowed enemy, and how long the slow lasts. */
export function slowFactor(s: RunStats): number {
  return BALANCE.slowFactor * Math.pow(C.slowFactorMult, s.orbLevel[2]);
}

export function slowSec(s: RunStats): number {
  return ORBS[2].slowSec * Math.pow(C.slowSecMult, s.orbLevel[2]);
}

/** Heartbeat's bonus on a JUST (or SUPER JUST) pulse. Looser pulses do not get it. */
export function pulseDamageMult(s: RunStats): number {
  return Math.pow(C.pulseDamageMult, s.pulseLevel);
}

export function pulseRadiusMult(s: RunStats): number {
  return 1 + C.pulseRadiusAdd * s.pulseLevel;
}

export function burstDamageMult(s: RunStats): number {
  return Math.pow(C.burstDamageMult, s.burstLevel);
}

export function burstRadius(s: RunStats): number {
  return BALANCE.burst.radius * Math.pow(C.burstRadiusMult, s.burstLevel);
}

export function burstKnockback(s: RunStats): number {
  return BALANCE.burst.knockback * Math.pow(C.burstKnockMult, s.burstLevel);
}

/** The shockwave the heart throws when it is struck: reach, push and (once armed by Sostenuto) damage. */
export function guardRadius(s: RunStats): number {
  return BALANCE.guard.radius + C.guardRadiusAdd * s.guardLevel;
}

export function guardKnockback(s: RunStats): number {
  return BALANCE.guard.knockback + C.guardKnockAdd * s.guardLevel;
}

export function guardDamage(s: RunStats): number {
  return C.guardDamage * s.guardLevel;
}

/** Core HP after taking Sostenuto with `hp` of `maxHp`. */
export function guardHeal(hp: number, maxHp: number): { hp: number; maxHp: number } {
  const max = maxHp + C.guardMaxHp;
  return { hp: Math.min(max, hp + Math.ceil(max * C.guardHealShare)), maxHp: max };
}

/** Length of the cycle after `level` picks of Accelerando. Never below MIN_CYCLE_SEC. */
export function cycleSecAt(level: number): number {
  return Math.max(MIN_CYCLE_SEC, BALANCE.cycleSec * Math.pow(C.accelMult, Math.max(0, level)));
}

/** Resonant Shatter: what a slowed enemy takes from orbit A's orb or a JUST pulse (×1 without the card). */
export function shatterMult(s: RunStats): number {
  return 1 + C.shatterAdd * s.shatterLevel;
}

/** Cadence Break: how long a SUPER JUST pulse or a Coincidence Burst cuts armour for (0 without the card) … */
export function cadenceSec(s: RunStats): number {
  return s.cadenceLevel > 0 ? C.cadenceSec[Math.min(s.cadenceLevel, C.cadenceSec.length) - 1] : 0;
}

/** … and the share of its armour an enemy keeps meanwhile (1 without the card, 0 = none left). */
export function cadenceFactor(s: RunStats): number {
  return s.cadenceLevel > 0 ? C.cadenceArmorFactor[Math.min(s.cadenceLevel, C.cadenceArmorFactor.length) - 1] : 1;
}

/** Crescendo: the factor on every orb and every burst bolt while the streak of JUSTs is at `streak`. */
export function crescendoMult(s: RunStats, streak: number): number {
  if (s.crescendoLevel <= 0 || streak < C.crescendoStreak) return 1;
  return 1 + C.crescendoAdd * s.crescendoLevel + (streak >= C.crescendoPeakStreak ? C.crescendoPeakAdd : 0);
}

/** Apply the stat side of a card (beats, unlocks and HP are the game's to change). */
export function applyCardStats(s: RunStats, card: CardDef): void {
  const v = card.voice;
  switch (card.kind) {
    case 'beat':
      if (v !== undefined) s.orbitPower[v] *= C.beatPowerMult;
      break;
    case 'unlock':
      // A late orbit arrives as strong as the ones that have been playing all along.
      if (v !== undefined) s.orbitPower[v] = Math.max(s.orbitPower[0], s.orbitPower[1], s.orbitPower[2]);
      break;
    case 'power':
      s.powerLevel += 1;
      break;
    case 'orb':
      if (v !== undefined) s.orbLevel[v] += 1;
      break;
    case 'pulse':
      s.pulseLevel += 1;
      break;
    case 'burst':
      s.burstLevel += 1;
      break;
    case 'guard':
      s.guardLevel += 1;
      break;
    case 'tempo':
      s.tempoLevel += 1;
      s.cycleSec = cycleSecAt(s.tempoLevel);
      break;
    case 'shatter':
      s.shatterLevel += 1;
      break;
    case 'cadence':
      s.cadenceLevel += 1;
      break;
    case 'crescendo':
      s.crescendoLevel += 1;
      break;
  }
}

/** Everything a card can change about a run. */
export interface RunBuild {
  voices: VoiceCfg[];
  stats: RunStats;
  hp: number;
  maxHp: number;
}

/**
 * Take a card: stats, beats, unlocks and core HP, all in one place. The game applies cards
 * through this and nothing else. Returns true when the rhythm (beats, orbits or tempo) changed.
 */
export function applyCardToRun(run: RunBuild, card: CardDef): boolean {
  let rhythmChanged = false;
  applyCardStats(run.stats, card);
  const v = card.voice;
  switch (card.kind) {
    case 'beat':
      if (v !== undefined && run.voices[v].n < MAX_BEATS) {
        run.voices[v].n += 1;
        rhythmChanged = true;
      }
      break;
    case 'unlock':
      if (v !== undefined && !run.voices[v].enabled) {
        run.voices[v].enabled = true;
        rhythmChanged = true;
      }
      break;
    case 'guard': {
      const after = guardHeal(run.hp, run.maxHp);
      run.hp = after.hp;
      run.maxHp = after.maxHp;
      break;
    }
    case 'tempo':
      rhythmChanged = true;
      break;
    default:
      break;
  }
  return rhythmChanged;
}

export function ratioText(voices: readonly VoiceCfg[]): string {
  return voices.map((v) => (v.enabled ? String(v.n) : '–')).join(' : ');
}

/** How many instants per cycle have two or more voices striking together. */
export function coincidencesPerCycle(voices: readonly VoiceCfg[]): number {
  const hits = new Map<number, number>();
  for (const v of voices) {
    if (!v.enabled) continue;
    for (let k = 0; k < v.n; k++) {
      const key = Math.round((k / v.n) * 360360);
      hits.set(key, (hits.get(key) ?? 0) + 1);
    }
  }
  let count = 0;
  hits.forEach((n) => {
    if (n >= 2) count++;
  });
  return count;
}

function withVoice(voices: readonly VoiceCfg[], idx: number, patch: Partial<VoiceCfg>): VoiceCfg[] {
  return voices.map((v, i) => (i === idx ? { ...v, ...patch } : { ...v }));
}

export interface Weighted {
  card: CardDef;
  weight: number;
}

export interface OfferContext {
  voices: readonly VoiceCfg[];
  stats: RunStats;
  hp: number;
  maxHp: number;
  wave: number;
}

/** Every card the current build could be offered, with its draw weight. */
export function cardPool(ctx: OfferContext): Weighted[] {
  const pool: Weighted[] = [];
  const s = ctx.stats;
  const before = coincidencesPerCycle(ctx.voices);

  ctx.voices.forEach((v, i) => {
    if (!v.enabled || v.n >= MAX_BEATS) return;
    const next = withVoice(ctx.voices, i, { n: v.n + 1 });
    const after = coincidencesPerCycle(next);
    pool.push({
      weight: 1.8,
      card: {
        id: `beat-${i}`,
        kind: 'beat',
        voice: i as VoiceIndex,
        title: `Voice ${VOICE_NAMES[i]}  +1 Beat`,
        stat: `軌道${VOICE_NAMES[i]} の拍数`,
        from: String(v.n),
        to: String(v.n + 1),
        gain: `${ratioText(next)} · 威力 ${pct(C.beatPowerMult)}`,
        desc: `軌道${VOICE_NAMES[i]}の拍を ${v.n} から ${v.n + 1} に増やす。発射するノードが1つ増え、この軌道の球の威力も ${pct(C.beatPowerMult)}。同時着弾は1周 ${before} 回から ${after} 回になる。`,
        preview: next,
      },
    });
  });

  const locked = ctx.voices.findIndex((v) => !v.enabled);
  if (locked >= 0 && ctx.wave >= C.unlockFromWave) {
    const next = withVoice(ctx.voices, locked, { enabled: true });
    const after = coincidencesPerCycle(next);
    pool.push({
      weight: 5,
      card: {
        id: `unlock-${locked}`,
        kind: 'unlock',
        voice: locked as VoiceIndex,
        title: `Awaken Voice ${VOICE_NAMES[locked]}`,
        stat: `軌道${VOICE_NAMES[locked]} を解放`,
        from: '–',
        to: `${ctx.voices[locked].n}拍`,
        gain: `${ratioText(next)} · ${locked === 2 ? 'スプラッシュ球' : locked === 1 ? 'ホーミング球' : '貫通球'}`,
        // Orbit C in an ordinary run; a Free run may have left B silent instead.
        desc: `${locked === 2 ? '第3の軌道' : `軌道${VOICE_NAMES[locked]}`}（${ctx.voices[locked].n}拍）を解放する。${
          locked === 2 ? '着弾で弾けて周囲を巻き込み、減速させるスプラッシュ球を撃つ。' : locked === 1 ? '飛びながら近くの敵を追うホーミング球を撃つ。' : '敵を貫いて飛ぶ貫通球を撃つ。'
        }威力は他の軌道の強化に合わせて始まる。同時着弾は1周 ${before} 回から ${after} 回になる。`,
        preview: next,
      },
    });
  }

  if (s.powerLevel < C.powerMaxLevel) {
    pool.push({
      weight: 2.2,
      card: {
        id: 'power',
        kind: 'power',
        title: 'Fortissimo',
        stat: '全軌道の球の威力',
        from: times(powerMult(s)),
        to: times(powerMult(s) * C.powerMult),
        gain: `威力 ${pct(C.powerMult)} · 弾速 ${pct(C.speedMult)}`,
        desc: `全ての軌道の球の威力を ${pct(C.powerMult)}、弾速を ${pct(C.speedMult)}。`,
      },
    });
  }

  if (ctx.voices[0].enabled && s.orbLevel[0] < C.orbMaxLevel[0]) {
    const pierce = orbPierce(s, 0);
    pool.push({
      weight: 2.2,
      card: {
        id: 'orb-0',
        kind: 'orb',
        voice: 0,
        title: 'Marcato',
        stat: '軌道A 貫通数',
        from: String(pierce),
        to: String(pierce + C.pierceAdd),
        gain: `貫通 +${C.pierceAdd} · 弾サイズ ${pct(C.sizeMult)}`,
        desc: `軌道Aの貫通球が、さらに ${C.pierceAdd} 体多く敵を貫く（${pierce} → ${pierce + C.pierceAdd}）。球も ${pct(C.sizeMult)} 大きくなり当たりやすくなる。`,
      },
    });
  }
  if (ctx.voices[1].enabled && s.orbLevel[1] < C.orbMaxLevel[1]) {
    const n = orbCount(s, 1);
    pool.push({
      weight: 2.2,
      card: {
        id: 'orb-1',
        kind: 'orb',
        voice: 1,
        title: 'Divisi',
        stat: '軌道B 同時発射',
        from: `${n}発`,
        to: `${n + 1}発`,
        gain: `総火力 ${pct(C.twinTotalMult)} · 別々の敵を追う`,
        desc: `軌道Bが1拍でホーミング球を ${n + 1} 発同時に撃つ。別々の敵を追い、1拍あたりの総火力は ${pct(C.twinTotalMult)}。`,
      },
    });
  }
  if (ctx.voices[2].enabled && s.orbLevel[2] < C.orbMaxLevel[2]) {
    const r = splashRadius(s);
    pool.push({
      weight: 2.2,
      card: {
        id: 'orb-2',
        kind: 'orb',
        voice: 2,
        title: 'Fermata',
        stat: '軌道C 爆発半径',
        from: r.toFixed(2),
        to: (r * C.splashMult).toFixed(2),
        gain: `範囲 ${pct(C.splashMult)} · スロウ強化`,
        desc: `軌道Cのスプラッシュ球の爆発範囲を ${pct(C.splashMult)}。スロウはより深く（速度 ×${slowFactor(s).toFixed(2)} → ×${(slowFactor(s) * C.slowFactorMult).toFixed(2)}）、より長くなる。`,
      },
    });
  }

  if (s.pulseLevel < C.pulseMaxLevel) {
    const dmg = pulseDamageMult(s);
    pool.push({
      weight: 2.2,
      card: {
        id: 'pulse',
        kind: 'pulse',
        title: 'Heartbeat',
        stat: 'JUST パルスの威力',
        from: times(dmg),
        to: times(dmg * C.pulseDamageMult),
        gain: `JUST 威力 ${pct(C.pulseDamageMult)} · 範囲 +${Math.round(C.pulseRadiusAdd * 100)}%`,
        desc: `JUST / SUPER JUST で撃った手動パルスの威力を ${pct(C.pulseDamageMult)}、衝撃波の範囲を +${Math.round(C.pulseRadiusAdd * 100)}%。共鳴ノードに合わせた見返りが大きく伸びる。`,
      },
    });
  }
  if (s.burstLevel < C.burstMaxLevel) {
    const dmg = burstDamageMult(s);
    pool.push({
      weight: 2.2,
      card: {
        id: 'burst',
        kind: 'burst',
        title: 'Grand Unison',
        stat: '同時着弾の威力',
        from: times(dmg),
        to: times(dmg * C.burstDamageMult),
        gain: `威力 ${pct(C.burstDamageMult)} · 吹き飛ばし ${pct(C.burstKnockMult)}`,
        desc: `Coincidence Burst の威力を ${pct(C.burstDamageMult)}、ノックバックを ${pct(C.burstKnockMult)}、衝撃波の範囲を ${pct(C.burstRadiusMult)}。`,
      },
    });
  }
  if (s.guardLevel < C.guardMaxLevel) {
    const after = guardHeal(ctx.hp, ctx.maxHp);
    const missing = (ctx.maxHp - ctx.hp) / ctx.maxHp;
    pool.push({
      weight: 1.4 + missing * 3,
      card: {
        id: 'guard',
        kind: 'guard',
        title: 'Sostenuto',
        stat: 'コアHP / 最大HP',
        from: `${ctx.hp}/${ctx.maxHp}`,
        to: `${after.hp}/${after.maxHp}`,
        gain: `回復 ${Math.round(C.guardHealShare * 100)}% · 最大 +${C.guardMaxHp} · 反撃波`,
        desc: `コアHPを最大値の ${Math.round(C.guardHealShare * 100)}% 回復し、最大HPを +${C.guardMaxHp}。被弾したときコアが放つ衝撃波が広がり、周囲の敵を強く吹き飛ばしてダメージも与える。`,
      },
    });
  }

  // Accelerando is only on the table while the next step still stays above the floor.
  if (s.tempoLevel < C.accelMaxLevel && BALANCE.cycleSec * Math.pow(C.accelMult, s.tempoLevel + 1) >= MIN_CYCLE_SEC) {
    const next = cycleSecAt(s.tempoLevel + 1);
    const faster = Math.round((s.cycleSec / next - 1) * 100);
    pool.push({
      weight: 2,
      card: {
        id: 'tempo',
        kind: 'tempo',
        title: 'Accelerando',
        stat: '1周の長さ',
        from: `${s.cycleSec.toFixed(2)}s`,
        to: `${next.toFixed(2)}s`,
        gain: `全ての拍 +${faster}% · 共鳴ノードも速く`,
        desc: `曲のテンポを上げ、1周を ${s.cycleSec.toFixed(2)} 秒から ${next.toFixed(2)} 秒に縮める。全軌道の発射、同時着弾、共鳴ノードの通過がすべて +${faster}% 速くなる。`,
      },
    });
  }
  if (ctx.voices[2].enabled && s.shatterLevel < C.shatterMaxLevel) {
    const now = shatterMult(s);
    pool.push({
      weight: 2,
      card: {
        id: 'shatter',
        kind: 'shatter',
        voice: 2,
        title: 'Resonant Shatter',
        stat: 'スロウ中の敵への威力',
        from: times(now),
        to: times(now + C.shatterAdd),
        gain: `軌道A の球 · JUST パルス +${Math.round(C.shatterAdd * 100)}%`,
        desc: `軌道Cのスプラッシュでスロウ中の敵に、軌道Aの貫通球か JUST / SUPER JUST のパルスが当たると、ダメージが +${Math.round(C.shatterAdd * 100)}% 増える。`,
      },
    });
  }
  if (ctx.wave >= C.cadenceFromWave && s.cadenceLevel < C.cadenceMaxLevel) {
    const sec = C.cadenceSec[s.cadenceLevel];
    const left = Math.round(C.cadenceArmorFactor[s.cadenceLevel] * 100);
    pool.push({
      weight: 2,
      card: {
        id: 'cadence',
        kind: 'cadence',
        title: 'Cadence Break',
        stat: '装甲を崩す時間',
        from: `${cadenceSec(s)}s`,
        to: `${sec}s`,
        gain: left > 0 ? `装甲 ${left}% に · SUPER JUST / 同時着弾` : '装甲 無効 · SUPER JUST / 同時着弾',
        desc: `SUPER JUST のパルスか Coincidence Burst が当たった装甲持ちの敵は、${sec} 秒のあいだ装甲が${left > 0 ? ` ${left}% に落ちる` : '無くなる'}。その間は全ての攻撃が通る。`,
      },
    });
  }
  if (s.crescendoLevel < C.crescendoMaxLevel) {
    const after = C.crescendoAdd * (s.crescendoLevel + 1);
    pool.push({
      weight: 2,
      card: {
        id: 'crescendo',
        kind: 'crescendo',
        title: 'Crescendo',
        stat: `STREAK ${C.crescendoStreak} 以上の球の威力`,
        from: `+${Math.round(C.crescendoAdd * s.crescendoLevel * 100)}%`,
        to: `+${Math.round(after * 100)}%`,
        gain: `STREAK ${C.crescendoPeakStreak} で さらに +${Math.round(C.crescendoPeakAdd * 100)}% · 雷撃にも`,
        desc: `連続 JUST が ${C.crescendoStreak} 以上続いている間、全軌道の球と同時着弾の雷撃の威力が +${Math.round(after * 100)}%。${C.crescendoPeakStreak} 以上ならさらに +${Math.round(C.crescendoPeakAdd * 100)}%。MISS で途切れる。`,
      },
    });
  }
  return pool;
}

/** Draw up to `count` distinct cards from a weighted pool (the pool is consumed). */
function draw(pool: Weighted[], count: number, rand: () => number, into: CardDef[]): CardDef[] {
  while (into.length < count && pool.length > 0) {
    let total = 0;
    for (const w of pool) total += w.weight;
    let roll = rand() * total;
    let idx = 0;
    for (; idx < pool.length - 1; idx++) {
      roll -= pool[idx].weight;
      if (roll <= 0) break;
    }
    into.push(pool[idx].card);
    pool.splice(idx, 1);
  }
  return into;
}

/** How many cards an intermission lays out. */
export const OFFER_COUNT = 3;

/**
 * Reroll: as many cards as are on the table now (three, normally), drawn first from what is
 * not on it. Only when the rest of the pool cannot fill the table do current cards come back.
 */
export function rerollOffers(ctx: OfferContext, current: readonly CardDef[], rand: () => number = Math.random): CardDef[] {
  const pool = cardPool(ctx);
  const count = Math.min(pool.length, Math.max(1, Math.min(OFFER_COUNT, current.length)));
  const fresh = pool.filter((w) => !current.some((c) => c.id === w.card.id));
  const kept = pool.filter((w) => current.some((c) => c.id === w.card.id));
  return draw(kept, count, rand, draw(fresh, count, rand, []));
}

/** Three distinct upgrade cards, weighted by what the current build can use. */
export function rollOffers(ctx: OfferContext, rand: () => number = Math.random): CardDef[] {
  return draw(cardPool(ctx), OFFER_COUNT, rand, []);
}
