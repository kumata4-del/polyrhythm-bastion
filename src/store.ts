import { create } from 'zustand';
import { BALANCE, INITIAL_VOICES, type VoiceCfg } from './game/config';
import type { CardDef } from './game/sim/cards';

/** `victory` = every stage cleared. */
export type Phase = 'title' | 'playing' | 'cards' | 'gameover' | 'victory';

export interface Banner {
  id: number;
  text: string;
  sub?: string;
}

/** Timing verdict of a manual pulse. `super` is a JUST that landed on a Coincidence. */
export type Judgement = 'super' | 'just' | 'good' | 'miss';

export interface Callout {
  id: number;
  kind: Judgement;
  text: string;
  /** What it did to the run, set in the numeric face: "×5", "(KEEP)", "(-1 Lv)". */
  tail?: string;
}

/**
 * Everything the HUD reads. Only values that change on discrete game events
 * live here; anything per-frame stays inside the game loop.
 */
export interface GameStore {
  phase: Phase;
  paused: boolean;
  muted: boolean;
  /** Wave number across the whole run (1..15). The stage and the wave inside it are derived from it. */
  wave: number;
  hp: number;
  maxHp: number;
  score: number;
  best: number;
  voices: VoiceCfg[];
  offers: CardDef[];
  banner: Banner | null;
  callout: Callout | null;
  /** The pulse multiplier, 1.0 … 2.0 in tenths: JUST +0.1, GOOD holds, MISS -0.3. */
  pulseMult: number;
  /** Consecutive JUST pulses (GOOD holds it, MISS clears it) and the best ever reached. */
  streak: number;
  bestStreak: number;
  /** Name of the boss on the field, or null. */
  boss: string | null;
  /** Its remaining HP in whole percent. */
  bossHp: number;
  /** Cards still to take this intermission, and how many the intermission started with. */
  picksLeft: number;
  picksTotal: number;
  /** Bumped once, on the first run, to show the one-line how-to. 0 = never shown. */
  hintId: number;
  /** Card preview: how many core HP pips the hovered card would restore. */
  healPreview: number;
  /** Card preview: pips the hovered card would add to the maximum. */
  maxHpPreview: number;
  /** Increments each time the core is struck, to retrigger the hurt flash. */
  hurtId: number;
  audioOk: boolean;
}

const BEST_KEY = 'polyrhythm-bastion.best';
const BEST_STREAK_KEY = 'polyrhythm-bastion.best-streak';

function loadNumber(key: string): number {
  try {
    const raw = window.localStorage.getItem(key);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function saveNumber(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(Math.floor(value)));
  } catch {
    /* storage unavailable: the record just will not persist */
  }
}

export function saveBest(score: number): void {
  saveNumber(BEST_KEY, score);
}

export function saveBestStreak(streak: number): void {
  saveNumber(BEST_STREAK_KEY, streak);
}

export const useGameStore = create<GameStore>(() => ({
  phase: 'title',
  paused: false,
  muted: false,
  wave: 0,
  hp: BALANCE.coreMaxHp,
  maxHp: BALANCE.coreMaxHp,
  score: 0,
  best: loadNumber(BEST_KEY),
  voices: INITIAL_VOICES.map((v) => ({ ...v })),
  offers: [],
  banner: null,
  callout: null,
  pulseMult: 1,
  streak: 0,
  bestStreak: loadNumber(BEST_STREAK_KEY),
  boss: null,
  bossHp: 0,
  picksLeft: 0,
  picksTotal: 0,
  hintId: 0,
  healPreview: 0,
  maxHpPreview: 0,
  hurtId: 0,
  audioOk: true,
}));
