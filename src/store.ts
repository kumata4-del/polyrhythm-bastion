import { create } from 'zustand';
import { BALANCE, INITIAL_VOICES, PRESETS, type VoiceCfg } from './game/config';
import type { CardDef } from './game/sim/cards';
import type { Judgement } from './game/sim/rules';

export type { Judgement };

/** `victory` = every stage cleared. */
export type Phase = 'title' | 'playing' | 'cards' | 'gameover' | 'victory';

export interface Banner {
  id: number;
  text: string;
  sub?: string;
}

export interface Callout {
  id: number;
  kind: Judgement;
  text: string;
  /** What it did to the run, set in the numeric face: "×5", "(KEEP)", "(-1 Lv)". */
  tail?: string;
  /** Which side of the node a GOOD or a MISS fell on. */
  timing?: 'EARLY' | 'LATE';
}

/** How a run went: its pulses by verdict and the cards taken, in order. Written when the run ends. */
export interface RunSummary {
  super: number;
  just: number;
  good: number;
  miss: number;
  cards: CardDef[];
}

/**
 * Everything the HUD reads. Only values that change on discrete game events
 * live here; anything per-frame stays inside the game loop.
 */
export interface GameStore {
  phase: Phase;
  paused: boolean;
  muted: boolean;
  /** Wave number across the whole run (1..15, and on past it in the Encore). The stage and the wave inside it are derived from it. */
  wave: number;
  /** The run has gone on past the last stage. */
  encore: boolean;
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
  /** Redraws of the cards left (one per stage). */
  rerolls: number;
  /** The opening rhythm chosen on the title screen: an index into PRESETS. */
  preset: number;
  /** Milliseconds taken off every press before it is judged (audio latency), -100 … 100. */
  audioOffsetMs: number;
  /** The finished run, for the result screen. Null while one is in progress. */
  summary: RunSummary | null;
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
const PRESET_KEY = 'polyrhythm-bastion.preset';
const AUDIO_OFFSET_KEY = 'polyrhythm-bastion.audio-offset-ms';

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

/** A whole number from storage that may be zero or negative, held inside [min, max]. */
function loadInt(key: string, min: number, max: number, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    const n = raw === null || raw === '' ? Number.NaN : Number(raw);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  } catch {
    return fallback;
  }
}

function saveInt(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(Math.round(value)));
  } catch {
    /* storage unavailable: the setting just will not persist */
  }
}

export function savePreset(index: number): void {
  saveInt(PRESET_KEY, index);
}

export function saveAudioOffset(ms: number): void {
  saveInt(AUDIO_OFFSET_KEY, ms);
}

export const useGameStore = create<GameStore>(() => ({
  phase: 'title',
  paused: false,
  muted: false,
  wave: 0,
  encore: false,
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
  rerolls: 0,
  preset: loadInt(PRESET_KEY, 0, PRESETS.length - 1, 0),
  audioOffsetMs: loadInt(AUDIO_OFFSET_KEY, -100, 100, 0),
  summary: null,
  hintId: 0,
  healPreview: 0,
  maxHpPreview: 0,
  hurtId: 0,
  audioOk: true,
}));
