import * as THREE from 'three';
import { saveBest, saveBestStreak, useGameStore, type Judgement, type Phase } from '../store';
import { AudioEngine } from './audio/engine';
import type { BeatEvent } from './audio/phaseModel';
import { beatBus } from './bus';
import { ARENA, BALANCE, BOSS, COLORS, ENEMY_SPECS, INITIAL_VOICES, KIND, MAX_BEATS, MAX_ORBS, ORBS, RESONANCE_NODE, RING_SPECS, SECTORS, SPLITTER, STAGES, type EnemyKind, type VoiceCfg } from './config';
import { Effects, shockwaveEase } from './render/effects';
import { EnemyField, type Enemy } from './render/enemies';
import { Environment } from './render/environment';
import { PreviewGhosts } from './render/ghosts';
import { Heart } from './render/heart';
import { OrbField } from './render/orbs';
import { createGlowTexture } from './render/ribbon';
import { ResonanceNodes } from './render/resonanceNodes';
import { CARD_VIEW_LIFT, GAME_POSE, Stage } from './render/stage';
import { Telegraph } from './render/telegraph';
import { TimingGuide } from './render/timingGuide';
import { VoiceRings } from './render/voices';
import {
  applyCardStats,
  burstDamageMult,
  burstKnockback,
  burstRadius,
  cardPool,
  copyStats,
  guardDamage,
  guardHeal,
  guardKnockback,
  guardRadius,
  initialStats,
  orbCount,
  orbDamage,
  orbPierce,
  orbRadius,
  orbSpeed,
  pulseDamageMult,
  pulseRadiusMult,
  rollOffers,
  slowFactor,
  slowSec,
  splashRadius,
  type CardDef,
  type OfferContext,
  type RunStats,
} from './sim/cards';
import { buildWave, type WavePlan } from './sim/waves';

const DRAG_THRESHOLD_PX = 7;
const CLICK_MAX_MS = 400;
const DRAG_SENSITIVITY = 0.0065;
const KEY_TURN_SPEED = 2.6;
/** Radians per wheel pixel, and the most one wheel event may turn. */
const WHEEL_SENSITIVITY = 0.0022;
const WHEEL_MAX_STEP = 0.42;
/**
 * Dragging right / E / wheel down turns the orbits clockwise seen from above
 * (the far side of the rings follows the pointer).
 */
const TURN_SIGN = -1;
const DAMAGE_WAVE_POOL = 10;
/**
 * Every wave the heart throws starts here, just clear of the heart itself — the ring that
 * is drawn and the front that strikes alike.
 */
const WAVE_START = 0.9;
/** A Divisi volley leaves fanned this far (rad) to either side of the node's spoke. */
const VOLLEY_FAN = 0.38;
/** A homing orb turns harder the further it has flown (per unit of distance), so it closes instead of circling. */
const HOMING_RAMP = 0.53;
/** Orbs settle to this height when they have no target to dive at. */
const ORB_FLOOR_Y = 0.25;
/** An orb that met nothing fades over the last stretch of its flight, and over this distance past the arena's edge. */
const ORB_FADE_DIST = 1.2;
/** Card preview of orbit A's Marcato: the ghost orb sparks once per enemy it would pass through, this far apart. */
const GHOST_POP_GAP = 1.0;

/** One orb in flight. Its picture lives in OrbField under the same index. */
interface Orb {
  active: boolean;
  voice: number;
  /** An orb on the card screen: it flies and bursts but touches nothing. */
  ghost: boolean;
  /** A card preview's orb: it shows in full what it would do (sparks where it would pierce, the whole burst). */
  demo: boolean;
  x: number;
  y: number;
  z: number;
  /** Unit heading on the floor. */
  dx: number;
  dz: number;
  speed: number;
  damage: number;
  radius: number;
  /** Distance flown and the most it may fly. */
  flown: number;
  travel: number;
  /** Enemies it may still pass through. */
  pierce: number;
  turn: number;
  splash: number;
  slowSec: number;
  age: number;
  target: Enemy | null;
  targetUid: number;
  /** The height it settles to: its target's, or just above the floor. */
  aimY: number;
  /** Preview only: sparks still to show along the way, and where the next one is. */
  pops: number;
  nextPop: number;
  /** uids it has already passed through. */
  hit: number[];
}

/** A wave from the heart: what its front does to an enemy it reaches, and how far it goes. */
interface WaveSpec {
  duration: number;
  endRadius: number;
  damage: number;
  knockback: number;
  color: number;
  scoreMult: number;
  /** Cuts through armour (Coincidence Bursts do, manual pulses do not). */
  pierce: boolean;
  /** Each enemy the front reaches answers with a light tick (the manual pulse). */
  tick: boolean;
}

interface DamageWave extends WaveSpec {
  active: boolean;
  age: number;
  /** uids already struck, so the expanding front hits each enemy once. */
  hit: Set<number>;
}

/** The pulse multiplier for a number of steps: ×1.0, ×1.1 … ×2.0. Kept as whole steps so it never drifts. */
function comboMult(steps: number): number {
  return Math.round((1 + BALANCE.combo.step * steps) * 10) / 10;
}

interface DragState {
  id: number;
  lastX: number;
  moved: number;
  dragging: boolean;
  /** Right button: turns from the first pixel and never fires a pulse. */
  rotateOnly: boolean;
  downMs: number;
  downAudio: number;
}

interface BossSlot {
  enemy: Enemy | null;
  uid: number;
  /** Seconds to its next action. */
  timer: number;
  /** Which action comes next (Poly-Overlord cycles through four). */
  step: number;
  /** Poly-Overlord: armoured second half. */
  phase2: boolean;
  /** Poly-Overlord: seconds left of its charge, and the speed to return to. */
  charge: number;
  baseSpeed: number;
}

function cloneVoices(voices: readonly VoiceCfg[]): VoiceCfg[] {
  return voices.map((v) => ({ ...v }));
}

/**
 * The orchestrator: owns the rAF loop, input, rules and phase transitions, and
 * drives audio + rendering. React never reaches in here except through the
 * public methods below; the HUD reads the Zustand store this class writes.
 */
export class Game {
  private readonly stage: Stage;
  private readonly env = new Environment();
  private readonly glow = createGlowTexture();
  private readonly heart: Heart;
  private readonly rings: VoiceRings;
  private readonly fx = new Effects();
  private readonly enemies = new EnemyField();
  private readonly orbField = new OrbField();
  private readonly ghosts: PreviewGhosts;
  private readonly guide = new TimingGuide();
  private readonly telegraph = new Telegraph();
  private readonly resNodes: ResonanceNodes;
  private readonly audio: AudioEngine;

  /** The heart's position on the floor. Everything it owns (orbits, guide, reach) rides with it. */
  private readonly core: THREE.Vector3;
  private readonly coreVel = new THREE.Vector2();
  private moveUp = false;
  private moveDown = false;
  private moveLeft = false;
  private moveRight = false;

  /** Scheduled resonance-node crossings, consumed when the audio clock reaches them. */
  private readonly resTimes: number[] = [];
  private readonly resIndex: number[] = [];
  private resonanceCount = 1;

  private beatQueue: BeatEvent[] = [];
  private readonly dueBeats: BeatEvent[] = [];
  private readonly damageWaves: DamageWave[] = [];

  private raf = 0;
  private lastMs = 0;
  private animTime = 0;
  private disposed = false;
  private readonly reducedMotion: boolean;
  private readonly frameSamples = new Float32Array(240);
  private frameCursor = 0;

  // Aim
  private yaw = 0;
  private yawTarget = 0;
  private turnLeft = false;
  private turnRight = false;
  private drag: DragState | null = null;
  private inputLockUntilMs = 0;

  // Run state (authoritative; the store mirrors the discrete parts)
  private phase: Phase = 'title';
  private paused = false;
  private voices: VoiceCfg[] = cloneVoices(INITIAL_VOICES);
  private stats: RunStats = initialStats();
  private hp: number = BALANCE.coreMaxHp;
  private maxHp: number = BALANCE.coreMaxHp;
  private score = 0;
  private scoreDirty = false;
  /** Steps of the pulse multiplier (0..BALANCE.combo.steps): JUST +1, GOOD holds, MISS -missDrop. */
  private combo = 0;
  private streak = 0;
  private bestStreak = useGameStore.getState().bestStreak;
  /** The one-line how-to is shown on the first run only. */
  private hintShown = false;
  private pulseReadyAt = 0;
  private pulseCooldown = 1;

  // Card preview (hover / focus)
  private preview: CardDef | null = null;
  private previewTick = 0;
  /** The preview spawned pooled effects that must be cleared when it ends. */
  private previewFx = false;
  /** The run's stats as they would be with the previewed card taken. */
  private readonly previewStats: RunStats = initialStats();
  /** Unlock preview: the last ghost node the ghost comet struck. */
  private previewBeat = -1;

  // Orbs in flight
  private readonly orbs: Orb[] = [];
  private orbCursor = 0;
  /** Scratch: the nearest enemies a node found, and their squared distances. */
  private readonly targets: (Enemy | null)[] = [null, null, null, null];
  private readonly targetDist = [0, 0, 0, 0];

  private waveIndex = 0;
  private wave: WavePlan | null = null;
  private waveTime = 0;
  private spawnCursor = 0;
  private waveActive = false;
  private clearTimer = 0;
  private nextWaveTimer = 0;

  /** Which sector phase of the wave has already sounded its warning. */
  private warnedPhase = -1;

  // Bosses (Twin Prism brings two)
  private readonly bosses: BossSlot[] = [
    { enemy: null, uid: 0, timer: 0, step: 0, phase2: false, charge: 0, baseSpeed: 0 },
    { enemy: null, uid: 0, timer: 0, step: 0, phase2: false, charge: 0, baseSpeed: 0 },
  ];
  private bossHpTotal = 0;
  private bossPct = 0;
  private bossKilled = false;
  /** The final boss fell: the clear timer ends the run instead of opening the cards. */
  private finalClear = false;
  /** Cards still to take in the current intermission. */
  private picksLeft = 0;

  private lastCoincidenceTime = -999;
  private lastDownbeatTime = -999;
  private uiId = 0;

  private readonly vA = new THREE.Vector3();
  private readonly vB = new THREE.Vector3();
  private readonly vC = new THREE.Vector3();
  private readonly qA = new THREE.Quaternion();
  private readonly aligned = [
    { pos: new THREE.Vector3(), voice: 0 },
    { pos: new THREE.Vector3(), voice: 0 },
    { pos: new THREE.Vector3(), voice: 0 },
  ];

  constructor(container: HTMLElement) {
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.stage = new Stage(container);
    this.heart = new Heart(this.glow, this.env.heartLight);
    this.rings = new VoiceRings(this.glow);
    this.ghosts = new PreviewGhosts(this.glow);
    this.rings.group.add(this.ghosts.group);
    this.resNodes = new ResonanceNodes(this.glow);
    this.rings.group.add(this.resNodes.group);
    // Effects with no position of their own appear at the heart.
    this.core = this.fx.origin;
    for (let i = 0; i < MAX_ORBS; i++) {
      this.orbs.push({
        active: false,
        voice: 0,
        ghost: false,
        demo: false,
        x: 0,
        y: 0,
        z: 0,
        dx: 1,
        dz: 0,
        speed: 0,
        damage: 0,
        radius: 0.1,
        flown: 0,
        travel: 0,
        pierce: 0,
        turn: 0,
        splash: 0,
        slowSec: 0,
        age: 0,
        target: null,
        targetUid: 0,
        aimY: 0,
        pops: 0,
        nextPop: 0,
        hit: [],
      });
    }
    this.audio = new AudioEngine({ cycleSec: this.stats.cycleSec, voices: this.voices });
    this.audio.onBeat = (ev) => {
      this.beatQueue.push(ev);
    };
    this.audio.onResonance = (time, index) => {
      this.resTimes.push(time);
      this.resIndex.push(index);
    };
    for (let i = 0; i < DAMAGE_WAVE_POOL; i++) {
      this.damageWaves.push({
        active: false,
        age: 0,
        duration: 1,
        endRadius: 1,
        damage: 0,
        knockback: 0,
        color: COLORS.goldWarm,
        scoreMult: 1,
        pierce: false,
        tick: false,
        hit: new Set<number>(),
      });
    }

    const scene = this.stage.scene;
    scene.add(
      this.env.group,
      this.telegraph.mesh,
      this.guide.mesh,
      this.rings.group,
      this.heart.group,
      this.enemies.group,
      this.orbField.mesh,
      this.fx.group,
    );
    this.rings.setVoices(this.voices, 0);

    const canvas = this.stage.canvas;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('contextmenu', this.onContextMenu);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onVisibility);

    this.raf = requestAnimationFrame(this.frame);
  }

  // ---------------------------------------------------------------------------
  // Public API (called by the UI)
  // ---------------------------------------------------------------------------

  /** Begin (or restart) a run. Must be called from a user gesture: it unlocks audio. */
  startRun(): void {
    const audioOk = this.audio.init();
    if (!audioOk) {
      useGameStore.setState({ audioOk: false });
      return;
    }

    this.voices = cloneVoices(INITIAL_VOICES);
    this.stats = initialStats();
    this.maxHp = BALANCE.coreMaxHp;
    this.hp = this.maxHp;
    this.score = 0;
    this.scoreDirty = false;
    this.combo = 0;
    this.streak = 0;
    this.pulseReadyAt = 0;
    this.endPreview();
    this.clearOrbs();
    this.enemies.slowFactor = slowFactor(this.stats);
    this.guide.reset();
    this.telegraph.reset();
    this.clearBosses();
    this.bossKilled = false;
    this.finalClear = false;
    this.picksLeft = 0;
    this.core.set(0, 0, 0);
    this.coreVel.set(0, 0);
    this.clearKeys();
    this.resTimes.length = 0;
    this.resIndex.length = 0;
    this.resonanceCount = STAGES.resonance[0];
    this.resNodes.setCount(this.resonanceCount, true);
    this.audio.setResonance(this.resonanceCount);
    this.stage.setFocus(0, 0, ARENA.cameraRate, true);
    this.stage.setLift(0, true);
    this.waveIndex = 0;
    this.wave = null;
    this.waveActive = false;
    this.clearTimer = 0;
    this.nextWaveTimer = 1.7;
    this.paused = false;
    this.beatQueue.length = 0;
    this.lastCoincidenceTime = -999;
    this.lastDownbeatTime = -999;
    for (const w of this.damageWaves) {
      w.active = false;
      w.hit.clear();
    }
    this.enemies.clear();
    this.fx.clear();
    this.heart.reset();

    this.rings.setVoices(this.voices, 0);
    this.rings.setResonance(this.resonanceCount);
    this.audio.setMuted(useGameStore.getState().muted);
    this.audio.start({ cycleSec: this.stats.cycleSec, voices: this.voices });
    this.audio.sfxStart();
    this.stage.setPose(GAME_POSE, this.reducedMotion ? 0 : 1.8);
    this.heart.surge = 0.8;

    this.phase = 'playing';
    this.inputLockUntilMs = performance.now() + 300;
    const firstRun = !this.hintShown;
    this.hintShown = true;
    useGameStore.setState({
      phase: 'playing',
      paused: false,
      wave: 0,
      streak: 0,
      boss: null,
      bossHp: 0,
      picksLeft: 0,
      picksTotal: 0,
      ...(firstRun ? { hintId: ++this.uiId } : null),
      hp: this.hp,
      maxHp: this.maxHp,
      score: 0,
      voices: cloneVoices(this.voices),
      offers: [],
      banner: null,
      callout: null,
      pulseMult: 1,
      healPreview: 0,
      maxHpPreview: 0,
      audioOk: true,
    });
  }

  /** Take one of the offered upgrade cards. Resumes once every pick of this intermission is spent. */
  pickCard(index: number): void {
    if (this.phase !== 'cards' || this.paused) return;
    const offers = useGameStore.getState().offers;
    const card = offers[index];
    if (!card) return;
    this.endPreview();
    this.applyCard(card);

    this.audio.sfxCard();
    this.heart.surge = Math.max(this.heart.surge, 0.85);
    this.heart.pulse = 1;
    this.fx.burst(this.core, 20, COLORS.goldWarm, 1.4, 4.0, 1.1);

    this.picksLeft -= 1;
    if (this.picksLeft > 0) {
      // Boss reward: the cards not taken stay on the table, re-read against the build as it now stands.
      const pool = cardPool(this.offerContext());
      const rest: CardDef[] = [];
      for (const other of offers) {
        if (other.id === card.id) continue;
        const fresh = pool.find((w) => w.card.id === other.id);
        if (fresh) rest.push(fresh.card);
      }
      if (rest.length > 0) {
        useGameStore.setState({ voices: cloneVoices(this.voices), hp: this.hp, maxHp: this.maxHp, offers: rest, picksLeft: this.picksLeft });
        return;
      }
    }

    this.picksLeft = 0;
    this.stage.setLift(0, this.reducedMotion);
    this.audio.setMusicFocus(true);
    this.phase = 'playing';
    this.nextWaveTimer = 1.5;
    this.inputLockUntilMs = performance.now() + 250;
    useGameStore.setState({
      phase: 'playing',
      voices: cloneVoices(this.voices),
      hp: this.hp,
      maxHp: this.maxHp,
      offers: [],
      picksLeft: 0,
      picksTotal: 0,
    });
  }

  private offerContext(): OfferContext {
    return { voices: this.voices, stats: this.stats, hp: this.hp, maxHp: this.maxHp, wave: this.waveIndex };
  }

  /**
   * Live 3D preview of an offered card while it is hovered or focused.
   * `null` removes the preview at once.
   */
  previewCard(index: number | null): void {
    const card = index !== null && this.phase === 'cards' ? (useGameStore.getState().offers[index] ?? null) : null;
    if ((card?.id ?? null) === (this.preview?.id ?? null)) return;
    this.endPreview();
    if (card) this.beginPreview(card);
  }

  togglePause(): void {
    if (this.phase !== 'playing' && this.phase !== 'cards') return;
    this.paused = !this.paused;
    if (this.paused) {
      this.audio.suspend();
      this.clearKeys();
    } else {
      this.audio.resume();
      this.lastMs = 0;
    }
    useGameStore.setState({ paused: this.paused });
  }

  toggleMute(): void {
    const muted = !useGameStore.getState().muted;
    this.audio.setMuted(muted);
    useGameStore.setState({ muted });
  }

  /** Frame timing over the last few seconds (used to verify the 60fps target). */
  perf(): { fps: number; worstMs: number; enemies: number; pixelRatio: number } {
    let sum = 0;
    let worst = 0;
    let n = 0;
    for (const ms of this.frameSamples) {
      if (ms <= 0) continue;
      sum += ms;
      n++;
      if (ms > worst) worst = ms;
    }
    return {
      fps: n > 0 ? 1000 / (sum / n) : 0,
      worstMs: worst,
      enemies: this.enemies.activeCount,
      pixelRatio: this.stage.pixelRatio,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    const canvas = this.stage.canvas;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerCancel);
    canvas.removeEventListener('contextmenu', this.onContextMenu);
    canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.audio.dispose();
    this.ghosts.dispose();
    this.guide.dispose();
    this.telegraph.dispose();
    this.resNodes.dispose();
    this.orbField.dispose();
    this.rings.dispose();
    this.enemies.dispose();
    this.glow.dispose();
    this.stage.dispose();
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------

  private readonly onPointerDown = (e: PointerEvent): void => {
    const right = e.pointerType === 'mouse' && e.button === 2;
    if (e.pointerType === 'mouse' && e.button !== 0 && !right) return;
    if (this.drag) return;
    this.drag = {
      id: e.pointerId,
      lastX: e.clientX,
      moved: 0,
      dragging: right,
      rotateOnly: right,
      downMs: performance.now(),
      // Judge the pulse against the moment of the press, not the release.
      downAudio: this.audio.now(),
    };
    this.stage.canvas.setPointerCapture(e.pointerId);
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.lastX;
    d.lastX = e.clientX;
    d.moved += Math.abs(dx);
    if (!d.dragging && d.moved > DRAG_THRESHOLD_PX) d.dragging = true;
    if (d.dragging && !this.paused && this.phase !== 'title') this.yawTarget += TURN_SIGN * dx * DRAG_SENSITIVITY;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.drag = null;
    if (this.stage.canvas.hasPointerCapture(e.pointerId)) this.stage.canvas.releasePointerCapture(e.pointerId);
    // Only a short left tap that never became a drag is a pulse.
    if (!d.rotateOnly && !d.dragging && performance.now() - d.downMs < CLICK_MAX_MS) this.pulse(d.downAudio);
  };

  private readonly onPointerCancel = (e: PointerEvent): void => {
    if (this.drag && this.drag.id === e.pointerId) this.drag = null;
  };

  private readonly onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (this.paused || this.phase === 'title') return;
    const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    this.yawTarget += TURN_SIGN * Math.max(-WHEEL_MAX_STEP, Math.min(WHEEL_MAX_STEP, px * WHEEL_SENSITIVITY));
  };

  /** Movement and turning keys share one handler for down and up. */
  private setHeldKey(code: string, held: boolean): boolean {
    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        this.moveUp = held;
        return true;
      case 'KeyS':
      case 'ArrowDown':
        this.moveDown = held;
        return true;
      case 'KeyA':
      case 'ArrowLeft':
        this.moveLeft = held;
        return true;
      case 'KeyD':
      case 'ArrowRight':
        this.moveRight = held;
        return true;
      case 'KeyQ':
        this.turnLeft = held;
        return true;
      case 'KeyE':
        this.turnRight = held;
        return true;
      default:
        return false;
    }
  }

  private clearKeys(): void {
    this.moveUp = false;
    this.moveDown = false;
    this.moveLeft = false;
    this.moveRight = false;
    this.turnLeft = false;
    this.turnRight = false;
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (this.setHeldKey(e.code, true)) {
      // Arrow keys must not scroll the page while they steer the heart.
      if (this.phase === 'playing') e.preventDefault();
      return;
    }
    switch (e.code) {
      case 'Space':
        if (this.phase === 'playing') {
          e.preventDefault();
          if (!e.repeat) this.pulse(this.audio.now());
        }
        break;
      case 'KeyP':
      case 'Escape':
        if (!e.repeat) this.togglePause();
        break;
      case 'KeyM':
        if (!e.repeat) this.toggleMute();
        break;
      default:
        break;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.setHeldKey(e.code, false);
  };

  private readonly onBlur = (): void => {
    this.clearKeys();
  };

  private readonly onVisibility = (): void => {
    // Background tabs throttle timers; the 25ms scheduler cannot survive that.
    if (document.hidden && !this.paused) this.togglePause();
  };

  // ---------------------------------------------------------------------------
  // Frame loop
  // ---------------------------------------------------------------------------

  private readonly frame = (ms: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);

    const rawMs = this.lastMs > 0 ? ms - this.lastMs : 16.7;
    this.lastMs = ms;
    this.frameSamples[this.frameCursor] = rawMs;
    this.frameCursor = (this.frameCursor + 1) % this.frameSamples.length;

    const dt = Math.min(0.05, Math.max(0, rawMs / 1000));
    const simDt = this.paused ? 0 : dt;
    this.animTime += this.paused ? dt * 0.15 : dt;

    // Aim: keys turn at a fixed rate, drag and wheel set the target directly.
    if (!this.paused && this.phase !== 'title') {
      const turn = (this.turnRight ? 1 : 0) - (this.turnLeft ? 1 : 0);
      if (turn !== 0) this.yawTarget += TURN_SIGN * turn * KEY_TURN_SPEED * dt;
    } else if (this.phase === 'title' && !this.reducedMotion) {
      this.yawTarget += dt * 0.09;
    }
    this.yaw += (this.yawTarget - this.yaw) * (1 - Math.exp(-dt * 16));
    this.rings.group.rotation.y = this.yaw;
    this.env.setYaw(this.yaw);
    this.env.setCameraPitch(this.stage.pitch);
    this.moveCore(this.phase === 'playing' ? simDt : 0);

    if (!this.paused) {
      this.processBeats();
      this.processResonance();
    }
    if (this.phase === 'playing' && simDt > 0) this.simulate(simDt);

    const pr = this.stage.pixelRatio;
    this.rings.update(simDt, this.audio.cyclePos(), this.audio.isRunning(), this.stats.cycleSec);
    // The gyroscope rings dim while the pulse recharges and snap back when it is ready.
    this.heart.charge =
      this.phase === 'playing' ? Math.min(1, Math.max(0, 1 - (this.pulseReadyAt - this.audio.now()) / this.pulseCooldown)) : 1;
    this.heart.resonance = this.phase === 'gameover' ? 0 : this.combo / BALANCE.combo.steps;
    if (this.phase === 'cards' && simDt > 0) {
      this.updatePreview(simDt);
      this.stepOrbs(simDt);
    }
    this.orbField.update(simDt);
    this.guide.update(simDt, this.phase === 'playing', this.audio.cyclePos(), this.stats.cycleSec, this.resonanceCount);
    this.resNodes.update(simDt, this.animTime, this.audio.cyclePos(), this.stats.cycleSec, this.phase === 'playing');
    this.updateTelegraph(simDt);
    this.telegraph.update(dt, this.phase === 'playing' || this.phase === 'cards', this.animTime);
    this.heart.update(simDt, this.animTime);
    this.fx.update(simDt, pr);
    this.enemies.sync(simDt, this.animTime);
    this.env.update(this.animTime, this.heart.skyEnergy, this.heart.hurt, this.telegraph.threat(), pr);
    this.stage.render(dt, rawMs, this.reducedMotion);

    if (this.scoreDirty) {
      this.scoreDirty = false;
      useGameStore.setState({ score: this.score });
    }
  };

  /**
   * Move the heart (WASD / arrows) and carry everything it owns along. Motion
   * is plain rAF-dt simulation: nothing rhythmic depends on where the heart is.
   */
  private moveCore(dt: number): void {
    const core = this.core;
    const vel = this.coreVel;
    if (dt > 0) {
      const ix = (this.moveRight ? 1 : 0) - (this.moveLeft ? 1 : 0);
      const iz = (this.moveDown ? 1 : 0) - (this.moveUp ? 1 : 0);
      const len = Math.hypot(ix, iz);
      const k = 1 - Math.exp(-dt * ARENA.moveResponse);
      vel.x += ((len > 0 ? (ix / len) * ARENA.moveSpeed : 0) - vel.x) * k;
      vel.y += ((len > 0 ? (iz / len) * ARENA.moveSpeed : 0) - vel.y) * k;
      core.x += vel.x * dt;
      core.z += vel.y * dt;
      const r = Math.hypot(core.x, core.z);
      if (r > ARENA.moveRadius) {
        // Slide along the limit instead of sticking to it.
        const nx = core.x / r;
        const nz = core.z / r;
        core.x = nx * ARENA.moveRadius;
        core.z = nz * ARENA.moveRadius;
        const out = vel.x * nx + vel.y * nz;
        if (out > 0) {
          vel.x -= out * nx;
          vel.y -= out * nz;
        }
      }
    } else {
      vel.set(0, 0);
    }

    this.rings.group.position.set(core.x, 0, core.z);
    this.heart.group.position.set(core.x, 0, core.z);
    this.guide.mesh.position.set(core.x, 0.02, core.z);
    this.env.setCenter(core.x, core.z);
    this.enemies.setCenter(core.x, core.z);
    this.stage.setAnchor(core.x, core.z);
    this.stage.setFocus(core.x * ARENA.cameraFollow, core.z * ARENA.cameraFollow, ARENA.cameraRate);
  }

  /** A comet reaches a resonance node: the gate rings. This is the instant a pulse is judged against. */
  private processResonance(): void {
    const now = this.audio.now();
    while (this.resTimes.length > 0 && this.resTimes[0] <= now) {
      const time = this.resTimes.shift() as number;
      const index = this.resIndex.shift() as number;
      if (now - time > 0.5) continue;
      this.resNodes.flash(index, 0.8);
      if (this.phase === 'playing' && this.resNodes.nodeWorld(index, this.vA)) {
        // The ripple leaves from the halo outward: it never fills the crystal in.
        this.fx.spawnShockwave({ position: this.vA, color: COLORS.resonance, startRadius: RESONANCE_NODE.convergeTo, endRadius: 1.15, worldWidth: 0.03, duration: 0.42, opacity: 0.34 });
      }
    }
  }

  /** Consume every scheduled beat whose audio time has arrived. */
  private processBeats(): void {
    const q = this.beatQueue;
    if (q.length === 0) return;
    const now = this.audio.now();
    const due = this.dueBeats;
    due.length = 0;
    let keep = 0;
    for (let i = 0; i < q.length; i++) {
      const ev = q[i];
      if (ev.time <= now) due.push(ev);
      else q[keep++] = ev;
    }
    q.length = keep;
    if (due.length === 0) return;
    if (due.length > 1) {
      due.sort((a, b) => (a.time !== b.time ? a.time - b.time : a.voice - b.voice));
    }
    for (let d = 0; d < due.length; d++) {
      // After a long stall, drop stale beats instead of replaying a burst of them.
      if (now - due[d].time > 0.5 && d < due.length - 1) continue;
      this.handleBeat(due[d]);
    }
  }

  // ---------------------------------------------------------------------------
  // Beats → visuals and attacks
  // ---------------------------------------------------------------------------

  private handleBeat(ev: BeatEvent): void {
    const layer = this.rings.layers[ev.voice];
    if (!layer || ev.beatIndex >= layer.n) return;
    const k = ev.beatIndex;
    const coincident = ev.coincidence > 0;
    const primary = layer.spec.primary;

    this.rings.flashBeat(ev.voice, k, coincident);

    const wp = this.rings.nodeWorld(ev.voice, k, this.vA);
    if (wp) {
      this.rings.layerWorldQuaternion(ev.voice, this.qA);
      this.rings.nodeTangentWorld(ev.voice, k, this.vB);
      // A beat that lands where a resonance node stands leaves the spot to it: the node rings
      // by itself (processResonance), and a second ripple and spark burst on top would bury its halo in light.
      const gate = ev.voice === 0 && (k * this.resonanceCount) % layer.n === 0;
      if (!gate) {
        this.fx.spawnShockwave({
          position: wp,
          quaternion: this.qA,
          color: coincident ? COLORS.goldWarm : primary,
          startRadius: 0.1,
          endRadius: coincident ? 0.7 : 0.48,
          worldWidth: 0.03,
          duration: coincident ? 0.45 : 0.32,
          opacity: coincident ? 0.5 : 0.36,
        });
        this.fx.burst(wp, coincident ? 10 : 5, coincident ? COLORS.goldWarm : primary, 0.7, coincident ? 2.4 : 1.8, coincident ? 1.0 : 0.8, this.vB);
      }
      // Every beat throws its orb: there is no beat without one.
      if (this.phase === 'playing') {
        this.fireNode(ev.voice, wp, k === 0, this.stats, false);
      } else if (this.phase === 'cards') {
        // The song goes on while a card is chosen, and so do the orbs (silent, and there is nothing to hit).
        // Under a hovered card the real nodes throw what that card would give them.
        const card = this.preview;
        const shown = card !== null && (card.kind === 'power' || (card.kind === 'orb' && card.voice === ev.voice));
        if (shown) this.previewFx = true;
        this.fireNode(ev.voice, wp, k === 0, shown ? this.previewStats : this.stats, true, shown);
      }
    }

    this.heart.targetAccent.setHex(coincident ? COLORS.goldWarm : primary);
    this.heart.pulse = Math.max(this.heart.pulse, ev.isDownbeat ? 0.85 : 0.28);
    this.heart.skyEnergy = Math.min(1, this.heart.skyEnergy + (ev.isDownbeat ? 0.32 : 0.09));

    if (ev.isDownbeat) {
      this.rings.meridianGlow = 1;
      if (Math.abs(ev.time - this.lastDownbeatTime) >= 0.015) {
        this.lastDownbeatTime = ev.time;
        if (!coincident) {
          this.fx.spawnShockwave({ color: primary, startRadius: 0.52, endRadius: 4.1, worldWidth: 0.06, duration: 0.74, opacity: 0.3 });
        }
      }
    }

    beatBus.emit(ev.voice, coincident);
    if (coincident) this.triggerCoincidence(ev);
  }

  /**
   * The nearest enemies to `from` on the floor, at most `count` of them and no
   * further than `range`, into `this.targets` (nearest first). Returns how many.
   * With a `cone`, only enemies within that angle of the direction (ox, oz) count.
   */
  private acquire(from: THREE.Vector3, range: number, count: number, cone = 0, ox = 0, oz = 0): number {
    const t = this.targets;
    const d = this.targetDist;
    const max = Math.min(count, t.length);
    const cosCone = cone > 0 ? Math.cos(cone) : -2;
    let n = 0;
    for (const e of this.enemies.list) {
      if (!e.active) continue;
      const reach = range + ENEMY_SPECS[e.kind].size * 0.5;
      const ex = e.pos.x - from.x;
      const ez = e.pos.z - from.z;
      const d2 = ex * ex + ez * ez;
      if (d2 > reach * reach) continue;
      // Outside the cone.
      if (cone > 0 && ex * ox + ez * oz < cosCone * Math.sqrt(d2)) continue;
      if (n === max && d2 >= d[n - 1]) continue;
      let i = n < max ? n++ : n - 1;
      while (i > 0 && d[i - 1] > d2) {
        d[i] = d[i - 1];
        t[i] = t[i - 1];
        i--;
      }
      d[i] = d2;
      t[i] = e;
    }
    return n;
  }

  /**
   * The struck node throws its orbit's orb — on every beat, whether or not there
   * is anything to hit. It leaves outward along the node's own spoke (core → node),
   * so turning the orbits turns the fire. Orbit A leans onto an enemy inside its
   * narrow cone; orbit B's Divisi throws a fanned volley. The orb leaves on the
   * frame the beat sounds and flies from there on plain frame time.
   *
   * @param stats the run's stats, or the previewed ones for a card preview
   * @param ghost it flies and bursts but touches nothing and makes no sound (the card screen)
   * @param demo a card preview's orb: a piercing one sparks where it would pass through enemies
   */
  private fireNode(voice: number, from: THREE.Vector3, downbeatNode: boolean, stats: RunStats, ghost: boolean, demo = false): void {
    const spec = ORBS[voice];
    const ring = RING_SPECS[voice];
    const count = orbCount(stats, voice);
    // Outward along the node's spoke.
    let ox = from.x - this.core.x;
    let oz = from.z - this.core.z;
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol;
    oz /= ol;
    // Heading: the spoke itself, or — for an orbit with a cone — the enemy nearest the node inside it.
    let hx = ox;
    let hz = oz;
    let aimY = ORB_FLOOR_Y;
    if (!ghost && spec.cone > 0 && this.acquire(from, spec.acquire, 1, spec.cone, ox, oz) > 0) {
      const t = this.targets[0];
      if (t) {
        const tx = t.pos.x - from.x;
        const tz = t.pos.z - from.z;
        const tl = Math.hypot(tx, tz);
        if (tl > 1e-3) {
          hx = tx / tl;
          hz = tz / tl;
          aimY = t.pos.y;
        }
      }
    }

    const damage = orbDamage(stats, voice, downbeatNode);
    // The gold node's orb is the same orb, a little larger.
    const radius = orbRadius(stats, voice) * (downbeatNode ? 1.2 : 1);
    const speed = orbSpeed(stats, voice);
    const pierce = orbPierce(stats, voice);
    const splash = spec.splash > 0 ? splashRadius(stats) : 0;
    const slow = slowSec(stats);

    for (let j = 0; j < count; j++) {
      const slot = this.freeOrb();
      if (slot < 0) break;
      const o = this.orbs[slot];
      let dx = hx;
      let dz = hz;
      if (count > 1) {
        // A volley fans out to both sides of the spoke.
        const a = ((j / (count - 1)) * 2 - 1) * VOLLEY_FAN;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        dx = hx * c - hz * sn;
        dz = hx * sn + hz * c;
      }
      o.active = true;
      o.voice = voice;
      o.ghost = ghost;
      o.demo = demo;
      o.x = from.x;
      o.y = from.y;
      o.z = from.z;
      o.dx = dx;
      o.dz = dz;
      o.speed = speed;
      o.damage = damage;
      o.radius = radius;
      o.flown = 0;
      o.travel = spec.travel;
      o.pierce = pierce;
      // Turn rate follows speed, so a faster orb flies the same curve instead of overshooting.
      o.turn = spec.turn * (speed / spec.speed);
      o.splash = splash;
      o.slowSec = slow;
      o.age = 0;
      // A homing orb finds its own target once it is flying.
      o.target = null;
      o.targetUid = 0;
      o.aimY = aimY;
      // A preview of a piercing orb sparks once for every enemy it would pass through.
      o.pops = demo && spec.turn === 0 && splash === 0 ? pierce + 1 : 0;
      o.nextPop = 1.3;
      o.hit.length = 0;
      // The body is the orbit's own colour; a gold heart marks the downbeat node's orb.
      this.orbField.spawn(slot, from.x, from.y, from.z, radius, ring.primary, downbeatNode ? COLORS.goldWarm : ring.bright);
    }

    // Muzzle: a few sparks thrown the way the orb left.
    this.vB.set(hx * 2.4, 0.3, hz * 2.4);
    this.fx.burst(from, downbeatNode ? 6 : 4, ring.primary, 0.5, 1.7, 0.75, this.vB);
    if (!ghost) this.audio.sfxOrb(voice, downbeatNode);
  }

  /**
   * What a homing orb finds around itself as it flies: the nearest enemy within
   * its sight that no other orb is already chasing, else simply the nearest.
   */
  private seek(o: Orb): Enemy | null {
    this.vC.set(o.x, o.y, o.z);
    const n = this.acquire(this.vC, ORBS[o.voice].acquire, this.targets.length);
    for (let j = 0; j < n; j++) {
      const e = this.targets[j];
      if (e && !this.chased(e.uid)) return e;
    }
    return n > 0 ? this.targets[0] : null;
  }

  private chased(uid: number): boolean {
    for (const o of this.orbs) {
      if (o.active && o.target && o.targetUid === uid) return true;
    }
    return false;
  }

  private freeOrb(): number {
    for (let n = 0; n < MAX_ORBS; n++) {
      const i = (this.orbCursor + n) % MAX_ORBS;
      if (this.orbs[i].active) continue;
      this.orbCursor = (i + 1) % MAX_ORBS;
      return i;
    }
    return -1;
  }

  private releaseOrb(i: number): void {
    const o = this.orbs[i];
    o.active = false;
    o.target = null;
    this.orbField.release(i);
  }

  private clearOrbs(): void {
    for (const o of this.orbs) {
      o.active = false;
      o.target = null;
    }
    this.orbField.clear();
  }

  /**
   * Fly every orb. Flight is not rhythm: it advances on frame time like the
   * enemies do. Hits are tested along the whole step, so a fast orb cannot skip
   * over a small enemy on a slow frame.
   */
  private stepOrbs(dt: number): void {
    const list = this.enemies.list;
    for (let i = 0; i < MAX_ORBS; i++) {
      const o = this.orbs[i];
      if (!o.active) continue;
      o.age += dt;

      if (o.turn > 0 && !o.ghost) {
        let t = o.target;
        if (!t || !t.active || t.uid !== o.targetUid) {
          // Nothing to chase (not yet, or not any more): it looks around itself as it flies.
          t = this.seek(o);
          o.target = t;
          o.targetUid = t ? t.uid : 0;
        }
        if (t) {
          const wx = t.pos.x - o.x;
          const wz = t.pos.z - o.z;
          const ang = Math.atan2(o.dx * wz - o.dz * wx, o.dx * wx + o.dz * wz);
          const most = o.turn * (1 + o.flown * HOMING_RAMP) * dt;
          const rot = Math.max(-most, Math.min(most, ang));
          const c = Math.cos(rot);
          const sn = Math.sin(rot);
          const rx = o.dx * c - o.dz * sn;
          o.dz = o.dx * sn + o.dz * c;
          o.dx = rx;
          o.aimY = t.pos.y;
        }
      }

      const step = Math.min(o.speed * dt, o.travel - o.flown);
      const x0 = o.x;
      const z0 = o.z;
      let stop = step;
      let spent = false;

      if (!o.ghost) {
        for (const e of list) {
          if (!e.active) continue;
          const reach = o.radius + ENEMY_SPECS[e.kind].size * 0.5;
          const px = e.pos.x - x0;
          const pz = e.pos.z - z0;
          const along = px * o.dx + pz * o.dz;
          if (along < -reach || along > step + reach) continue;
          const at = Math.max(0, Math.min(step, along));
          const qx = px - o.dx * at;
          const qz = pz - o.dz * at;
          if (qx * qx + qz * qz > reach * reach) continue;
          if (o.hit.indexOf(e.uid) >= 0) continue;
          // Fresh shards of a Splitter cannot be hit yet: fly on through them.
          if (e.kind === KIND.mite && e.age < SPLITTER.graceSec) continue;
          if (o.splash === 0) {
            this.fx.burst(e.pos, 4, RING_SPECS[o.voice].primary, 0.6, 2.2, 0.8);
            this.damageEnemy(e, o.damage, RING_SPECS[o.voice].primary, BALANCE.node.knockback, 1, ORBS[o.voice].armorPierce);
            if (o.pierce > 0) {
              o.pierce--;
              o.hit.push(e.uid);
              continue;
            }
          }
          stop = at;
          spent = true;
          break;
        }
      } else if (o.pops > 0) {
        if (o.flown + step >= o.nextPop) {
          this.vC.set(x0 + o.dx * (o.nextPop - o.flown), o.y, z0 + o.dz * (o.nextPop - o.flown));
          this.fx.burst(this.vC, 5, RING_SPECS[o.voice].primary, 0.6, 2.2, 0.85);
          if (--o.pops === 0) {
            stop = Math.max(0, o.nextPop - o.flown);
            spent = true;
          }
          o.nextPop += GHOST_POP_GAP;
        }
      }
      // A splash orb that met nothing bursts at the end of its flight all the same.
      if (!spent && o.splash > 0 && o.flown + step >= o.travel - 1e-4) spent = true;

      o.x = x0 + o.dx * stop;
      o.z = z0 + o.dz * stop;
      o.flown += stop;
      o.y += (o.aimY - o.y) * (1 - Math.exp(-dt * 7));
      // One that met nothing goes out gently: over the end of its flight, and once it is past the arena's edge.
      let fade = o.splash > 0 ? 1 : (o.travel - o.flown) / ORB_FADE_DIST;
      const beyond = Math.hypot(o.x, o.z) - ARENA.radius;
      if (beyond > 0) fade = Math.min(fade, 1 - beyond / ORB_FADE_DIST);
      fade = Math.max(0, Math.min(1, fade));
      this.orbField.setHead(i, o.x, o.y, o.z, fade);

      if (spent) {
        if (o.splash > 0) this.orbSplash(o);
        this.releaseOrb(i);
      } else if (fade <= 0) {
        this.releaseOrb(i);
      }
    }
  }

  /** Orbit C's orb bursts: everything inside the splash is hit and slowed. Drawn at the radius it is measured at. */
  private orbSplash(o: Orb): void {
    const primary = RING_SPECS[o.voice].primary;
    let caught = 0;
    if (!o.ghost) {
      for (const e of this.enemies.list) {
        if (!e.active) continue;
        const reach = o.splash + ENEMY_SPECS[e.kind].size * 0.5;
        const ex = e.pos.x - o.x;
        const ez = e.pos.z - o.z;
        if (ex * ex + ez * ez > reach * reach) continue;
        // Bosses shrug most of the slow off.
        e.slow = Math.max(e.slow, ENEMY_SPECS[e.kind].boss ? o.slowSec * 0.4 : o.slowSec);
        this.damageEnemy(e, o.damage, primary, 0, 1, ORBS[o.voice].armorPierce);
        caught++;
      }
      // An empty burst is silent: every beat throws one, and only a hit should be heard.
      if (caught > 0) this.audio.sfxSplash();
    }
    // Something caught in it (or a card preview): the whole burst. Empty air: just a faint ring at the same radius.
    const full = caught > 0 || o.demo;
    this.vC.set(o.x, 0.04, o.z);
    if (full) this.fx.spawnDome({ position: this.vC, radius: o.splash, color: primary, duration: 0.42, opacity: 0.42 });
    this.fx.spawnShockwave({ position: this.vC, color: primary, startRadius: o.splash * 0.3, endRadius: o.splash, worldWidth: full ? 0.045 : 0.03, duration: 0.3, opacity: full ? 0.5 : 0.22 });
    this.vC.y = o.y;
    this.fx.burst(this.vC, full ? 6 : 3, primary, 0.8, full ? 2.6 : 1.8, 0.85);
  }

  /** Two or more orbits strike together: chord, lightning, and a field-wide shockwave. */
  private triggerCoincidence(ev: BeatEvent): void {
    if (Math.abs(ev.time - this.lastCoincidenceTime) < 0.015) return;
    // A burst right on the heels of the last one is weaker: it has not had a cycle to recharge.
    const wait = (ev.time - this.lastCoincidenceTime) / (this.stats.cycleSec * BALANCE.burst.rechargeCycles);
    const charge = Math.sqrt(Math.min(1, Math.max(0, wait)));
    this.lastCoincidenceTime = ev.time;
    const voices = ev.coincidence + 1;
    const live = this.phase === 'playing';
    const radius = burstRadius(this.stats);

    this.heart.pulse = Math.max(this.heart.pulse, 0.7);
    this.heart.coincidence = Math.max(this.heart.coincidence, 0.6);
    this.heart.skyEnergy = Math.min(1.0, this.heart.skyEnergy + 0.4);
    this.heart.targetAccent.setHex(COLORS.goldWarm);

    // On the card screen it is only light; in play the same ring is the front that strikes (below).
    if (!live) this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: WAVE_START, endRadius: 6.1, worldWidth: 0.06, duration: BALANCE.burst.durationSec, opacity: 0.42 * (0.4 + 0.6 * charge), follow: true });

    const n = this.rings.alignedNodes(ev.cyclePos, this.aligned);
    for (let a = 0; a < n; a++) {
      const node = this.aligned[a];
      // The orbits that met show their figure for a moment: the only time the polygons are drawn.
      this.rings.flashPolygon(node.voice, 0.5 + 0.5 * charge);
      this.fx.spawnArc({ from: node.pos, to: this.core, arch: 0.5, color: COLORS.goldWarm, duration: 0.6, opacity: 0.4, halfWidth: 0.028 });
      if (a + 1 < n) {
        // Lightning between the coinciding orbits.
        this.fx.spawnArc({
          from: node.pos,
          to: this.aligned[a + 1].pos,
          arch: 0.64,
          color: COLORS.goldWarm,
          duration: 0.66,
          opacity: 0.5,
          halfWidth: 0.045,
          jitter: 0.17,
        });
      }
    }
    this.fx.burst(this.core, 8, COLORS.goldWarm, 1.4, 3.6, 1.0);

    if (!live) return;

    const power = burstDamageMult(this.stats) * charge;
    this.spawnWave(
      {
        duration: BALANCE.burst.durationSec,
        endRadius: radius,
        damage: BALANCE.burst.damage * power * (1 + BALANCE.burst.extraVoiceBonus * (voices - 2)),
        knockback: burstKnockback(this.stats) * charge,
        color: COLORS.goldWarm,
        scoreMult: 1,
        pierce: true,
        tick: false,
      },
      0.06,
      0.42 * (0.4 + 0.6 * charge),
    );
    // Each aligned node also forks a bolt into the nearest enemy.
    for (let a = 0; a < n; a++) {
      const node = this.aligned[a];
      const target = this.enemies.nearest(node.pos, BALANCE.burst.strikeRange);
      if (!target) continue;
      this.fx.spawnArc({ from: node.pos, to: target.pos, arch: 0.4, color: COLORS.goldWarm, duration: 0.44, opacity: 0.55, halfWidth: 0.05, jitter: 0.22 });
      this.damageEnemy(target, BALANCE.burst.strikeDamage * power, COLORS.goldWarm, BALANCE.burst.strikeKnockback * charge, 1, true);
    }
    this.stage.addShake((0.045 + 0.03 * (voices - 2)) * charge);
  }

  // ---------------------------------------------------------------------------
  // Manual pulse
  // ---------------------------------------------------------------------------

  /** @param judgeTime AudioContext time of the input, compared against the beat grid. */
  private pulse(judgeTime: number): void {
    if (this.phase !== 'playing' || this.paused) return;
    if (performance.now() < this.inputLockUntilMs) return;
    const now = this.audio.now();
    if (now < this.pulseReadyAt) return;

    const P = BALANCE.pulse;
    const C = BALANCE.combo;
    // Judged against the nearest resonance-node crossing, analytically from the audio clock.
    const near = this.audio.nearestResonance(judgeTime);
    const off = near ? Math.abs(near.delta) : Infinity;
    const judge: Judgement =
      off <= P.superJustWindowSec ? 'super' : off <= P.justWindowSec ? 'just' : off <= P.goodWindowSec ? 'good' : 'miss';
    const superJust = judge === 'super';
    const just = superJust || judge === 'just';

    // The multiplier: JUST climbs a step (and this very pulse already has it), GOOD holds, MISS slips a few steps — never back to the floor at once.
    if (just) this.combo = Math.min(C.steps, this.combo + 1);
    else if (judge === 'miss') this.combo = Math.max(0, this.combo - C.missDrop);
    const mult = comboMult(this.combo);
    const charge = this.combo / C.steps;

    // The streak counts JUSTs in a row: GOOD keeps it, only a MISS clears it.
    if (just) this.streak += 1;
    else if (judge === 'miss') this.streak = 0;
    if (this.streak > this.bestStreak) {
      this.bestStreak = this.streak;
      saveBestStreak(this.bestStreak);
    }

    // Timing decides how far the wave reaches; what it does to an enemy it reaches is the same (a MISS apart).
    const radius = this.pulseReach(judge, this.combo, this.stats);
    const damage = P.damage * mult * (just ? pulseDamageMult(this.stats) * (superJust ? P.superJustMult : 1) : judge === 'miss' ? P.missDamage : 1);
    const duration = P.durationSec + P.durationPerUnit * radius;
    this.pulseCooldown = P.cooldownSec * (just ? P.justCooldownFactor : 1);
    if (near) {
      // The recharge always ends before the next node's window opens: a press
      // (even a mistimed one just ahead of a node) never costs the next JUST.
      const upcoming = judgeTime + near.delta + (judge === 'miss' && near.delta > 0 ? 0 : near.interval);
      this.pulseCooldown = Math.max(0.05, Math.min(this.pulseCooldown, upcoming - P.goodWindowSec - 0.02 - now));
    }
    this.pulseReadyAt = now + this.pulseCooldown;

    // One wave: the ring that is drawn is the front that strikes.
    this.spawnWave(
      {
        duration,
        endRadius: radius,
        damage,
        knockback: just ? P.knockback.just : judge === 'good' ? P.knockback.good : P.knockback.miss,
        color: just ? COLORS.goldWarm : COLORS.pulse,
        scoreMult: superJust ? 3 : just ? 2 : 1,
        pierce: false,
        tick: true,
      },
      just ? 0.085 : judge === 'good' ? 0.075 : 0.06,
      just ? 0.62 : judge === 'good' ? 0.56 : 0.4,
    );
    if (just) {
      this.fx.burst(this.core, 10 + Math.round(8 * charge), COLORS.goldWarm, 1.8, 5.2, 1.0);
      this.heart.pulse = 1;
      this.heart.coincidence = Math.max(this.heart.coincidence, 0.3 + 0.4 * charge);
      this.heart.skyEnergy = Math.min(1, this.heart.skyEnergy + 0.4);
      this.heart.targetAccent.setHex(COLORS.goldWarm);
      this.rings.flashAll(0.25);
      this.stage.addShake(0.05);
      // The node that was struck answers: it flares and a thread of platinum runs to the heart.
      if (near) {
        this.resNodes.flash(near.index, 1.2);
        if (this.resNodes.nodeWorld(near.index, this.vA)) {
          this.fx.spawnArc({ from: this.vA, to: this.core, arch: 0.5, color: COLORS.resonance, duration: 0.42, opacity: 0.55, halfWidth: 0.03 });
          this.fx.spawnShockwave({ position: this.vA, color: COLORS.resonance, startRadius: 0.4, endRadius: 1.2, worldWidth: 0.035, duration: 0.5, opacity: 0.3 });
        }
      }
      if (superJust) {
        // Dead centre: a second, platinum ring chases the first (it is only light: the gold one is the front).
        this.fx.spawnShockwave({ color: COLORS.resonance, startRadius: WAVE_START, endRadius: radius * 0.9, worldWidth: 0.04, duration: duration + 0.14, delay: 0.1, opacity: 0.36, follow: true });
        this.fx.burst(this.core, 12, COLORS.goldWarm, 2.2, 6.6, 1.0);
        this.heart.coincidence = Math.max(this.heart.coincidence, 0.6);
        this.heart.surge = Math.max(this.heart.surge, 0.35);
        this.heart.skyEnergy = 1;
        this.rings.flashAll(0.5);
        this.rings.meridianGlow = 1;
        this.stage.addShake(0.05);
      }
    } else if (judge === 'good') {
      this.fx.burst(this.core, 8, COLORS.pulse, 1.2, 3.0, 0.95);
      this.heart.pulse = Math.max(this.heart.pulse, 0.7);
    } else {
      this.heart.pulse = Math.max(this.heart.pulse, 0.3);
    }

    // The JUST chime gains overtones as the multiplier climbs.
    this.audio.sfxPulse(judge, Math.max(1, Math.round(charge * 4)));
    useGameStore.setState({
      pulseMult: mult,
      streak: this.streak,
      bestStreak: this.bestStreak,
      callout: {
        id: ++this.uiId,
        kind: judge,
        text: superJust ? 'SUPER JUST!' : just ? 'JUST!' : judge === 'good' ? 'GOOD' : 'MISS',
        tail: `×${mult.toFixed(1)}`,
      },
    });
  }

  /**
   * How far a manual pulse reaches. Timing sets the size (JUST in full, GOOD and MISS a
   * share of it), the multiplier widens it a little, Heartbeat widens a JUST. The wave is
   * drawn to exactly this radius and strikes to exactly this radius.
   */
  private pulseReach(judge: Judgement, combo: number, stats: RunStats): number {
    const P = BALANCE.pulse;
    const just = judge === 'super' || judge === 'just';
    const share = just ? 1 : judge === 'good' ? P.goodReach : P.missReach;
    const grown = 1 + BALANCE.combo.radiusBonus * (combo / BALANCE.combo.steps);
    return Math.min(ARENA.radius, P.radius * share * grown * (just ? pulseRadiusMult(stats) : 1));
  }

  /**
   * A wave from the heart that strikes what its front reaches, and the ring that shows it.
   * The two are one thing: same start, same end, same duration, same easing, both riding
   * with the heart. The ring's edge is where the hit is, on every frame.
   */
  private spawnWave(o: WaveSpec, ringWidth: number, ringOpacity: number, ringColor = o.color): void {
    let slot = this.damageWaves.find((w) => !w.active);
    if (!slot) {
      slot = this.damageWaves[0];
      for (const w of this.damageWaves) if (w.age / w.duration > slot.age / slot.duration) slot = w;
    }
    slot.hit.clear();
    slot.active = true;
    slot.age = 0;
    slot.duration = o.duration;
    slot.endRadius = o.endRadius;
    slot.damage = o.damage;
    slot.knockback = o.knockback;
    slot.color = o.color;
    slot.scoreMult = o.scoreMult;
    slot.pierce = o.pierce;
    slot.tick = o.tick;
    this.fx.spawnShockwave({ color: ringColor, startRadius: WAVE_START, endRadius: o.endRadius, worldWidth: ringWidth, duration: o.duration, opacity: ringOpacity, follow: true, sustain: true });
  }

  // ---------------------------------------------------------------------------
  // Card previews (hover / focus on an upgrade card)
  // ---------------------------------------------------------------------------

  /** Start the live preview of a card: persistent ghosts are set up here, animation runs in updatePreview. */
  private beginPreview(card: CardDef): void {
    this.preview = card;
    // Everything the preview shows is computed from the stats the card would leave behind.
    applyCardStats(copyStats(this.stats, this.previewStats), card);
    this.previewTick = 0.12;
    this.previewBeat = -1;
    const voice = card.voice;
    switch (card.kind) {
      case 'beat':
        if (voice !== undefined) {
          // The whole new pattern, looping over the dimmed current one.
          this.ghosts.show(voice, this.voices[voice].n + 1, { polygon: true });
          this.rings.setDim(voice, 1);
        }
        break;
      case 'unlock':
        if (voice !== undefined) this.ghosts.show(voice, this.voices[voice].n, { polygon: true, comet: true, hologram: true });
        break;
      case 'guard': {
        const after = guardHeal(this.hp, this.maxHp);
        this.heart.mend = 1;
        this.heart.healthPreview = after.hp / after.maxHp;
        useGameStore.setState({ healPreview: after.hp - this.hp, maxHpPreview: after.maxHp - this.maxHp });
        break;
      }
      default:
        break;
    }
  }

  /** Drop every trace of the preview at once: back to the plain paused scene. */
  private endPreview(): void {
    if (!this.preview) return;
    this.preview = null;
    this.ghosts.hideAll();
    this.rings.hidePolygons();
    for (let v = 0; v < this.voices.length; v++) this.rings.setDim(v, 0);
    this.heart.mend = 0;
    const ui = useGameStore.getState();
    if (ui.healPreview !== 0 || ui.maxHpPreview !== 0) useGameStore.setState({ healPreview: 0, maxHpPreview: 0 });
    if (this.previewFx) {
      this.previewFx = false;
      this.fx.clear();
      this.clearOrbs();
    }
  }

  private updatePreview(dt: number): void {
    const card = this.preview;
    if (!card) return;
    const next = this.previewStats;
    const cyclePos = this.audio.cyclePos();

    switch (card.kind) {
      case 'unlock': {
        // The orbit that is not there yet throws its orbs from its ghost nodes, on the beats it would have.
        const voice = card.voice;
        if (voice === undefined) break;
        const n = this.voices[voice].n;
        const beat = Math.floor(cyclePos * n) % n;
        if (beat !== this.previewBeat) {
          const first = this.previewBeat < 0;
          this.previewBeat = beat;
          if (!first && this.ghosts.nodeWorld(voice, beat, this.vA)) {
            this.previewFx = true;
            this.fireNode(voice, this.vA, beat === 0, next, true, true);
          }
        }
        break;
      }
      case 'burst': {
        this.previewTick -= dt;
        if (this.previewTick <= 0) {
          this.previewTick = 1.6;
          this.previewBurst(burstRadius(next));
        }
        break;
      }
      case 'pulse': {
        this.previewTick -= dt;
        if (this.previewTick <= 0) {
          this.previewTick = 1.1;
          this.previewFx = true;
          // A JUST pulse: a thin ring where it reaches now, and the full ring where it would.
          const now = this.pulseReach('just', this.combo, this.stats);
          const then = this.pulseReach('just', this.combo, next);
          const P = BALANCE.pulse;
          this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: WAVE_START, endRadius: now, worldWidth: 0.03, duration: P.durationSec + P.durationPerUnit * now, opacity: 0.26, follow: true });
          this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: WAVE_START, endRadius: then, worldWidth: 0.08, duration: P.durationSec + P.durationPerUnit * then, opacity: 0.56, follow: true, sustain: true });
          this.heart.pulse = Math.max(this.heart.pulse, 0.75);
        }
        break;
      }
      case 'guard': {
        this.previewTick -= dt;
        if (this.previewTick <= 0) {
          // The shockwave the heart would throw when struck, at its new reach.
          this.previewTick = 1.4;
          this.previewFx = true;
          this.fx.spawnShockwave({ color: COLORS.pulse, startRadius: WAVE_START, endRadius: guardRadius(next), worldWidth: 0.08, duration: BALANCE.guard.durationSec, opacity: 0.6, follow: true, sustain: true });
        }
        break;
      }
      default:
        break;
    }
    this.ghosts.update(this.animTime, cyclePos, this.stats.cycleSec);
  }

  /** Grand Unison preview: a ghost of the burst at its upgraded radius. No sound, no damage. */
  private previewBurst(radius: number): void {
    this.previewFx = true;
    this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: WAVE_START, endRadius: radius, worldWidth: 0.082, duration: BALANCE.burst.durationSec, opacity: 0.5, follow: true, sustain: true });
    const n = this.rings.alignedNodes(0, this.aligned);
    for (let a = 0; a < n; a++) {
      const node = this.aligned[a];
      this.rings.flashPolygon(node.voice, 1);
      this.fx.spawnArc({ from: node.pos, to: this.core, arch: 0.5, color: COLORS.goldWarm, duration: 0.6, opacity: 0.5, halfWidth: 0.036 });
      if (a + 1 < n) {
        this.fx.spawnArc({ from: node.pos, to: this.aligned[a + 1].pos, arch: 0.64, color: COLORS.goldWarm, duration: 0.7, opacity: 0.5, halfWidth: 0.058, jitter: 0.17 });
      }
    }
    this.heart.coincidence = Math.max(this.heart.coincidence, 0.55);
  }

  // ---------------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------------

  private simulate(dt: number): void {
    if (this.nextWaveTimer > 0) {
      this.nextWaveTimer -= dt;
      if (this.nextWaveTimer <= 0) this.beginWave(this.waveIndex + 1);
    }

    const wave = this.wave;
    if (this.waveActive && wave) {
      this.waveTime += dt;
      while (this.spawnCursor < wave.spawns.length && wave.spawns[this.spawnCursor].t <= this.waveTime) {
        const s = wave.spawns[this.spawnCursor++];
        // The noise enters across the arena's rim, wherever the heart happens to be.
        const rad = BALANCE.spawnRadius + s.depth;
        const x = Math.sin(s.theta) * rad;
        const z = -Math.cos(s.theta) * rad;
        if (ENEMY_SPECS[s.kind].boss) {
          // A boss keeps its own HP and never speeds up with the wave.
          const boss = this.enemies.spawn(s.kind, x, z, 1, 1);
          if (boss) this.bossArrive(boss);
        } else {
          this.enemies.spawn(s.kind, x, z, wave.hpMult, wave.speedMult);
        }
      }
      if (this.spawnCursor >= wave.spawns.length && this.enemies.activeCount === 0) this.waveCleared();
    }

    this.enemies.step(dt, this.onEnemyReach);
    if (this.phase !== 'playing') return;

    this.stepOrbs(dt);
    if (wave) this.updateBosses(dt, wave);

    for (const w of this.damageWaves) {
      if (!w.active) continue;
      w.age += dt;
      const prog = Math.min(1, w.age / w.duration);
      // The front is where the ring is drawn this frame (same start, end, duration and easing),
      // and an enemy is struck when the front crosses its centre: nothing past the ring is touched.
      const radius = WAVE_START + (w.endRadius - WAVE_START) * shockwaveEase(prog);
      let struck = 0;
      for (const e of this.enemies.list) {
        if (!e.active || e.r > radius || w.hit.has(e.uid)) continue;
        w.hit.add(e.uid);
        struck++;
        // A wave with no damage (the heart's unarmed recoil) only pushes.
        if (w.damage > 0) this.damageEnemy(e, w.damage, w.color, w.knockback, w.scoreMult, w.pierce);
        else {
          e.knock = Math.max(e.knock, w.knockback / ENEMY_SPECS[e.kind].mass);
          e.flash = Math.max(e.flash, 0.4);
        }
      }
      if (struck > 0 && w.tick) this.audio.sfxWaveHit(struck);
      if (prog >= 1) {
        w.active = false;
        w.hit.clear();
      }
    }

    if (this.clearTimer > 0) {
      this.clearTimer -= dt;
      if (this.clearTimer <= 0) {
        if (this.finalClear) this.victory();
        else this.enterCards();
      }
    }
  }

  /**
   * Light the rim where the noise is about to come from, and where it is
   * coming from now. A sector warns (blinking) for SECTORS.telegraphSec before
   * its first enemy, then stays lit, quieter, while it is open.
   */
  private updateTelegraph(dt: number): void {
    const T = this.telegraph;
    const wave = this.wave;
    const live = this.phase === 'playing' && this.waveActive && wave !== null;
    const ease = Math.min(1, dt * 6);
    for (let i = 0; i < SECTORS.maxArcs; i++) {
      // Phase p owns slots (p % 2) * 2 + {0, 1}: consecutive phases never share a slot.
      let target = 0;
      if (live && wave) {
        for (let p = 0; p < wave.sectors.length; p++) {
          if ((p % 2) * 2 !== i - (i % 2)) continue;
          const phase = wave.sectors[p];
          const dir = phase.dirs[i % 2];
          if (dir === undefined) continue;
          if (this.waveTime < phase.t0 - SECTORS.telegraphSec || this.waveTime > phase.t1) continue;
          const warning = this.waveTime < phase.t0;
          T.angle[i] = dir;
          T.warn[i] = warning ? 1 : 0;
          target = warning ? 1 : 0.5;
          if (warning && p > this.warnedPhase) {
            this.warnedPhase = p;
            this.audio.sfxWarn();
          }
        }
      }
      if (dt > 0) T.level[i] += (target - T.level[i]) * ease;
      if (T.level[i] < 0.004 && target === 0) T.level[i] = 0;
    }
  }

  /**
   * @param pierce the hit ignores armour (orbit A's orbs, Coincidence Bursts)
   */
  private damageEnemy(e: Enemy, amount: number, color: number, knockback: number, scoreMult: number, pierce = false): void {
    if (!e.active) return;
    // A freshly split Mite cannot be caught by the same blast that broke its Splitter.
    if (e.kind === KIND.mite && e.age < SPLITTER.graceSec) return;
    const spec = ENEMY_SPECS[e.kind];
    const blocked = e.armor > 0 && !pierce;
    e.hp -= blocked ? amount * (1 - e.armor) : amount;
    // A boss is hit constantly: a full white flash every time would hide it.
    e.flash = Math.max(e.flash, blocked ? 0.35 : spec.boss ? 0.4 : 0.85);
    e.knock = Math.max(e.knock, knockback / spec.mass);
    if (spec.boss) this.syncBossBar();
    if (e.hp > 0) {
      // One burst per enemy per moment: several orbs and a burst can land on it in the same
      // frame. Violet sparks: the armour took most of that.
      if (e.age - e.sparkAge > 0.09) {
        e.sparkAge = e.age;
        this.fx.burst(e.pos, 3, blocked ? COLORS.armor : spec.edge, 0.5, 1.7, 0.7);
      }
      return;
    }

    const heavy = spec.weight >= 2;
    this.vB.set(Math.sin(e.theta), 0.25, -Math.cos(e.theta)).multiplyScalar(0.8 + e.knock * 0.5);
    this.fx.burst(e.pos, heavy ? 30 : spec.weight === 0 ? 7 : 12, spec.edge, 1.0, heavy ? 4.4 : 2.9, heavy ? 1.25 : 1.0, this.vB);
    this.fx.burst(e.pos, heavy ? 10 : 4, color, 0.6, 2.3, 0.9, this.vB);
    this.fx.spawnShockwave({
      position: e.pos,
      color: spec.edge,
      startRadius: 0.1,
      endRadius: spec.size * 3.2 + 0.3,
      worldWidth: 0.042,
      duration: heavy ? 0.5 : 0.36,
      opacity: 0.72,
    });
    this.score += Math.round(spec.score * scoreMult * (1 + (this.waveIndex - 1) * 0.1));
    this.scoreDirty = true;

    const splitX = e.pos.x;
    const splitZ = e.pos.z;
    const splitTheta = e.theta;
    const split = e.kind === KIND.splitter;
    this.enemies.release(e);
    if (spec.boss) {
      this.bossDown(e);
    } else {
      this.audio.sfxKill(spec.weight);
      if (heavy) this.stage.addShake(0.07);
    }
    if (split) this.splitInto(splitX, splitZ, splitTheta);
  }

  /** A Splitter breaks into Mites that are flung apart before they turn back on the heart. */
  private splitInto(x: number, z: number, theta: number): void {
    const wave = this.wave;
    const count = SPLITTER.minMites + Math.floor(Math.random() * (SPLITTER.maxMites - SPLITTER.minMites + 1));
    // Spread them across the line they will be flung along.
    const tx = Math.cos(theta);
    const tz = Math.sin(theta);
    for (let i = 0; i < count; i++) {
      const side = (i / Math.max(1, count - 1)) * 2 - 1;
      const mite = this.enemies.spawn(KIND.mite, x + tx * side * 0.25, z + tz * side * 0.25, wave ? wave.hpMult : 1, wave ? wave.speedMult : 1);
      if (!mite) break;
      mite.knock = SPLITTER.scatterKnock * (0.8 + Math.random() * 0.4);
      mite.scatter = side * SPLITTER.scatterSpin * (0.8 + Math.random() * 0.4);
      // Already full size: it is a shard of what just broke, not a new arrival.
      mite.age = SPLITTER.graceSec * 0.5;
    }
    this.audio.sfxSplit();
  }

  // ---------------------------------------------------------------------------
  // Bosses
  // ---------------------------------------------------------------------------

  private clearBosses(): void {
    for (const slot of this.bosses) slot.enemy = null;
    this.bossHpTotal = 0;
  }

  private liveBosses(): number {
    let n = 0;
    for (const slot of this.bosses) if (slot.enemy && slot.enemy.active && slot.enemy.uid === slot.uid) n++;
    return n;
  }

  private bossArrive(boss: Enemy): void {
    const slot = this.bosses.find((b) => !b.enemy);
    if (!slot) return;
    const first = this.liveBosses() === 0;
    const spec = ENEMY_SPECS[boss.kind];
    slot.enemy = boss;
    slot.uid = boss.uid;
    slot.step = 0;
    slot.phase2 = false;
    slot.charge = 0;
    slot.baseSpeed = boss.speed;
    // The second twin acts half an interval after the first, so their rows alternate.
    slot.timer = boss.kind === KIND.prism ? BOSS.prismEverySec * (first ? 0.5 : 1) : boss.kind === KIND.overlord ? BOSS.overlordEverySec * 0.6 : BOSS.summonEverySec * 0.5;
    this.bossHpTotal += boss.maxHp;
    this.bossPct = 100;
    this.bossKilled = false;

    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.noise, startRadius: 0.4, endRadius: 4.2, worldWidth: 0.1, duration: 1.1, opacity: 0.7 });
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.armor, startRadius: 0.3, endRadius: 3.0, worldWidth: 0.07, duration: 1.0, delay: 0.15, opacity: 0.5 });
    if (!first) return;
    this.audio.sfxBossArrive();
    this.stage.addShake(0.12);
    this.heart.hurt = Math.max(this.heart.hurt, 0.35);
    const sub =
      boss.kind === KIND.prism
        ? 'TWO SIDES · ARMOURED — ORBIT A AND BURSTS CUT THROUGH'
        : boss.kind === KIND.overlord
          ? 'THE LAST DISSONANCE'
          : 'BREAK IT BEFORE IT REACHES THE HEART';
    useGameStore.setState({ boss: spec.name, bossHp: 100, banner: { id: ++this.uiId, text: spec.name.toUpperCase(), sub } });
  }

  /** Each boss acts on its own clock once it is close enough to the heart. */
  private updateBosses(dt: number, wave: WavePlan): void {
    for (const slot of this.bosses) {
      const boss = slot.enemy;
      if (!boss) continue;
      if (!boss.active || boss.uid !== slot.uid) {
        slot.enemy = null;
        continue;
      }
      if (slot.charge > 0) {
        slot.charge -= dt;
        if (slot.charge <= 0) boss.speed = slot.baseSpeed;
      }
      if (boss.kind === KIND.overlord && !slot.phase2 && boss.hp <= boss.maxHp * BOSS.overlordPhase2At) this.overlordArmour(boss, slot);
      if (boss.r > BOSS.summonInsideRadius) continue;
      slot.timer -= dt;
      if (slot.timer > 0) continue;

      switch (boss.kind) {
        case KIND.prism:
          // A row of Drifters; the last twin standing sends them faster.
          slot.timer = BOSS.prismEverySec * (this.liveBosses() === 1 ? BOSS.prismLoneFactor : 1);
          this.bossSummon(boss, wave, KIND.drifter, BOSS.prismRow, 0.2);
          break;
        case KIND.overlord:
          slot.timer = BOSS.overlordEverySec * (slot.phase2 ? BOSS.overlordPhase2Factor : 1);
          this.overlordAct(boss, slot, wave);
          break;
        default:
          slot.timer = BOSS.summonEverySec;
          this.bossSummon(boss, wave, KIND.swarmer, BOSS.summonCount, 0.16);
          break;
      }
    }
  }

  /** A boss throws `count` enemies of `kind` out of itself, fanned to either side. */
  private bossSummon(boss: Enemy, wave: WavePlan, kind: EnemyKind, count: number, spread: number): void {
    for (let i = 0; i < count; i++) {
      const side = (i / Math.max(1, count - 1)) * 2 - 1;
      const theta = boss.theta + side * spread;
      const r = boss.r + 0.15;
      const e = this.enemies.spawn(kind, this.core.x + Math.sin(theta) * r, this.core.z - Math.cos(theta) * r, wave.hpMult, wave.speedMult);
      if (!e) break;
      e.knock = 1.4;
      e.scatter = side * 0.7;
    }
    boss.flash = 0.6;
    this.audio.sfxBossSummon();
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.armor, startRadius: 0.5, endRadius: 2.6, worldWidth: 0.08, duration: 0.6, opacity: 0.7 });
    this.fx.burst(boss.pos, 14, ENEMY_SPECS[kind].edge, 1.0, 3.2, 1.0);
  }

  /** Poly-Overlord: swarm → sidestep → splitters → charge, round and round. */
  private overlordAct(boss: Enemy, slot: BossSlot, wave: WavePlan): void {
    const step = slot.step++ % 4;
    switch (step) {
      case 0:
        this.bossSummon(boss, wave, KIND.swarmer, slot.phase2 ? 5 : 4, 0.2);
        break;
      case 1:
        // Slides round the heart: the orbits have to turn to follow it.
        boss.scatter = (Math.random() < 0.5 ? -1 : 1) * BOSS.overlordSidestep;
        boss.flash = 0.6;
        this.audio.sfxBossSummon();
        this.fx.spawnShockwave({ position: boss.pos, color: COLORS.armor, startRadius: 0.4, endRadius: 3.2, worldWidth: 0.09, duration: 0.7, opacity: 0.7 });
        break;
      case 2:
        this.bossSummon(boss, wave, KIND.splitter, 2, 0.22);
        break;
      default:
        // Lunges at the heart for a moment.
        boss.speed = slot.baseSpeed * BOSS.overlordCharge;
        slot.charge = 1.3;
        boss.flash = 0.7;
        this.audio.sfxBossArrive();
        this.fx.spawnShockwave({ position: boss.pos, color: COLORS.noise, startRadius: 0.4, endRadius: 3.6, worldWidth: 0.11, duration: 0.8, opacity: 0.75 });
        break;
    }
  }

  /** Half broken, the Poly-Overlord closes its armour and calls a Bastion to its side. */
  private overlordArmour(boss: Enemy, slot: BossSlot): void {
    slot.phase2 = true;
    boss.armor = BOSS.overlordPhase2Armor;
    boss.flash = 0.8;
    this.stage.addShake(0.16);
    this.audio.sfxBossArrive();
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.armor, startRadius: 0.4, endRadius: 5.0, worldWidth: 0.12, duration: 1.0, opacity: 0.8 });
    this.fx.burst(boss.pos, 40, COLORS.armor, 1.2, 5.0, 1.2);
    if (this.wave) this.bossSummon(boss, this.wave, KIND.bastion, 1, 0);
    useGameStore.setState({ banner: { id: ++this.uiId, text: 'ARMOUR UP', sub: 'ORBIT A AND BURSTS STILL CUT THROUGH' } });
  }

  /** Mirror the bosses' combined HP into the HUD in whole percent, so the bar moves in steps. */
  private syncBossBar(): void {
    let hp = 0;
    for (const slot of this.bosses) {
      const boss = slot.enemy;
      if (boss && boss.active && boss.uid === slot.uid) hp += Math.max(0, boss.hp);
    }
    const pct = this.bossHpTotal > 0 ? Math.max(0, Math.ceil((hp / this.bossHpTotal) * 100)) : 0;
    if (pct === this.bossPct) return;
    this.bossPct = pct;
    useGameStore.setState({ bossHp: pct });
  }

  /** A boss breaks. When it was the last one of the wave, everything it brought breaks with it. */
  private bossDown(boss: Enemy): void {
    for (const slot of this.bosses) if (slot.enemy === boss) slot.enemy = null;
    const last = this.liveBosses() === 0;
    this.audio.sfxBossDown();
    this.stage.addShake(last ? 0.34 : 0.2);
    this.vC.copy(boss.pos);
    this.fx.burst(this.vC, 90, COLORS.noise, 1.6, 8.5, 1.5);
    this.fx.burst(this.vC, 60, COLORS.armor, 1.2, 6.5, 1.3);
    this.fx.burst(this.vC, 40, COLORS.coincidence, 2.0, 10.0, 1.2);
    this.fx.spawnShockwave({ position: this.vC, color: COLORS.coincidence, startRadius: 0.4, endRadius: 9.0, worldWidth: 0.14, duration: 1.5, opacity: 0.7 });
    this.fx.spawnShockwave({ position: this.vC, color: COLORS.noise, startRadius: 0.3, endRadius: 6.5, worldWidth: 0.1, duration: 1.3, delay: 0.1, opacity: 0.7 });
    this.fx.spawnShockwave({ position: this.vC, color: COLORS.armor, startRadius: 0.3, endRadius: 4.6, worldWidth: 0.08, duration: 1.2, delay: 0.22, opacity: 0.6 });
    this.heart.surge = last ? 0.9 : 0.5;
    this.heart.coincidence = 0.8;
    this.heart.skyEnergy = 1;
    this.rings.flashAll(1);

    if (!last) {
      this.syncBossBar();
      useGameStore.setState({ banner: { id: ++this.uiId, text: 'ONE PRISM DOWN', sub: 'THE OTHER QUICKENS' } });
      return;
    }

    // The dissonance resolves: its escort shatters and nothing more arrives.
    this.bossKilled = true;
    if (this.wave) this.spawnCursor = this.wave.spawns.length;
    for (const e of this.enemies.list) {
      if (!e.active) continue;
      this.fx.burst(e.pos, 8, ENEMY_SPECS[e.kind].edge, 0.8, 2.6, 0.9);
      this.enemies.release(e);
    }
    useGameStore.setState({ boss: null, bossHp: 0 });
  }

  private readonly onEnemyReach = (e: Enemy): void => {
    const spec = ENEMY_SPECS[e.kind];
    if (this.phase !== 'playing') {
      if (!spec.boss) this.enemies.release(e);
      return;
    }
    if (spec.boss) {
      // A boss is not spent on the heart: it strikes, recoils and comes again.
      e.knock = BOSS.recoilKnock;
      e.flash = 0.7;
    } else {
      this.enemies.release(e);
    }

    this.fx.burst(e.pos, 16, spec.edge, 1.2, 3.4, 1.1);
    // The heart recoils: a shockwave throws back whatever is crowding it. Sostenuto widens it and arms it.
    const G = BALANCE.guard;
    const reach = guardRadius(this.stats);
    this.spawnWave(
      { duration: G.durationSec, endRadius: reach, damage: guardDamage(this.stats), knockback: guardKnockback(this.stats), color: COLORS.pulse, scoreMult: 1, pierce: true, tick: false },
      0.09,
      0.7,
      COLORS.noise,
    );
    if (this.stats.guardLevel > 0) {
      this.fx.spawnShockwave({ color: COLORS.pulse, startRadius: WAVE_START, endRadius: reach, worldWidth: 0.05, duration: G.durationSec + 0.12, delay: 0.05, opacity: 0.55, follow: true });
    }
    this.heart.hurt = 1;
    this.stage.addShake(0.2 + spec.coreDamage * 0.05);
    this.audio.sfxCoreHit();

    this.hp = Math.max(0, this.hp - spec.coreDamage);
    this.heart.health = this.hp / this.maxHp;
    useGameStore.setState((s) => ({ hp: this.hp, hurtId: s.hurtId + 1 }));
    if (this.hp <= 0) this.gameOver();
  };

  // ---------------------------------------------------------------------------
  // Waves, cards, endings
  // ---------------------------------------------------------------------------

  private beginWave(index: number): void {
    const wave = buildWave(index);
    this.waveIndex = index;
    this.wave = wave;
    this.waveTime = 0;
    this.spawnCursor = 0;
    this.waveActive = true;
    this.warnedPhase = -1;
    this.bossKilled = false;
    this.clearBosses();

    const perStage = STAGES.wavesPerStage;
    let banner: { id: number; text: string; sub: string };
    if (wave.waveInStage === 1) {
      const nodes = this.enterStage(wave.stage);
      banner = { id: ++this.uiId, text: `STAGE ${wave.stage}`, sub: `RESONANCE NODE ×${nodes} · WAVE 1/${perStage}` };
    } else {
      banner = {
        id: ++this.uiId,
        text: `WAVE ${wave.waveInStage}/${perStage}`,
        sub: wave.boss !== null ? `STAGE ${wave.stage} · BOSS` : `STAGE ${wave.stage} · ${wave.spawns.length} NOISE${wave.intro ? ` · NEW ${wave.intro.toUpperCase()}` : ''}`,
      };
    }
    useGameStore.setState({ wave: index, banner });
  }

  /**
   * A stage opens: orbit A gains its resonance nodes for this stage (1 → 2 → 3
   * per cycle). Returns how many there are now.
   */
  private enterStage(stage: number): number {
    const nodes = STAGES.resonance[Math.min(STAGES.count, stage) - 1];
    if (nodes !== this.resonanceCount) {
      this.resonanceCount = nodes;
      this.audio.setResonance(nodes);
      this.resNodes.setCount(nodes, true);
      this.rings.setResonance(nodes);
      // Crossings queued for the old layout no longer match a node.
      this.resTimes.length = 0;
      this.resIndex.length = 0;
      this.audio.sfxStage(nodes);
      // Each node is announced in turn: a shaft of platinum comes down on it and two rings spread from it.
      for (let i = 0; i < nodes; i++) {
        if (!this.resNodes.nodeWorld(i, this.vA)) continue;
        const at = i * 0.11;
        this.vC.set(this.vA.x, this.vA.y + 5.5, this.vA.z);
        this.fx.spawnArc({ from: this.vC, to: this.vA, arch: 0, color: COLORS.resonance, duration: 1.0 + at, opacity: 0.5, halfWidth: 0.05 });
        this.fx.spawnShockwave({ position: this.vA, color: COLORS.resonance, startRadius: 0.2, endRadius: 2.0, worldWidth: 0.05, duration: 0.9, delay: at, opacity: 0.7 });
        this.fx.spawnShockwave({ position: this.vA, color: COLORS.resonance, startRadius: 0.2, endRadius: 1.2, worldWidth: 0.035, duration: 0.9, delay: at + 0.22, opacity: 0.5 });
        this.fx.burst(this.vA, 10, COLORS.resonance, 0.8, 2.8, 0.9);
      }
      this.rings.flashAll(0.6);
    }
    return nodes;
  }

  private waveCleared(): void {
    const wave = this.wave;
    this.waveActive = false;
    this.clearTimer = 1.15;
    this.score += 50 * this.waveIndex + this.hp * 5;
    this.scoreDirty = true;

    // Staggered waves sweep across all orbits.
    this.heart.pulse = 1;
    this.heart.coincidence = 0.8;
    this.heart.surge = 0.8;
    this.heart.skyEnergy = 1;
    this.heart.targetAccent.setHex(COLORS.goldWarm);
    this.rings.meridianGlow = 1;
    this.rings.flashAll(1);
    this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: 0.55, endRadius: 7.4, worldWidth: 0.1, duration: 1.75, opacity: 0.6 });
    this.fx.spawnShockwave({ color: RING_SPECS[1].primary, startRadius: 0.5, endRadius: 6.9, worldWidth: 0.085, duration: 1.65, delay: 0.18, opacity: 0.5 });
    this.fx.spawnShockwave({ color: RING_SPECS[2].primary, startRadius: 0.45, endRadius: 6.2, worldWidth: 0.08, duration: 1.55, delay: 0.36, opacity: 0.45 });
    this.fx.burst(this.core, 36, COLORS.goldWarm, 1.6, 4.8, 1.25);

    if (!wave || wave.boss === null) {
      this.audio.sfxWaveClear();
      useGameStore.setState({ banner: { id: ++this.uiId, text: 'WAVE CLEAR' } });
      return;
    }

    // Stage clear: the heart is made whole before whatever comes next.
    this.hp = this.maxHp;
    this.heart.health = 1;
    if (wave.stage >= STAGES.count) {
      this.finalClear = true;
      this.clearTimer = 3.0;
      this.audio.sfxVictory();
      useGameStore.setState({ hp: this.hp, banner: { id: ++this.uiId, text: 'ALL STAGES CLEAR', sub: 'THE BEAT HOLDS' } });
    } else {
      this.clearTimer = 2.0;
      this.audio.sfxWaveClear();
      useGameStore.setState({
        hp: this.hp,
        banner: { id: ++this.uiId, text: `STAGE ${wave.stage} CLEAR`, sub: `CORE RESTORED · ENCORE — CHOOSE ${BOSS.rewardPicks} CARDS` },
      });
    }
  }

  /** The final boss is down: the run ends in the player's favour, and the music keeps playing. */
  private victory(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'victory';
    this.clearOrbs();
    this.clearTimer = 0;
    this.nextWaveTimer = 0;
    this.clearKeys();
    this.audio.setMusicFocus(false);
    const prevBest = useGameStore.getState().best;
    const best = Math.max(prevBest, this.score);
    if (best > prevBest) saveBest(best);
    this.scoreDirty = false;
    useGameStore.setState({ phase: 'victory', score: this.score, best, banner: null, callout: null, offers: [], boss: null, bossHp: 0 });
  }

  private enterCards(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'cards';
    this.clearOrbs();
    this.clearKeys();
    const offers = rollOffers(this.offerContext());
    // Breaking a boss earns an encore: more than one of the three cards.
    this.picksLeft = Math.min(offers.length, this.bossKilled ? BOSS.rewardPicks : 1);
    this.bossKilled = false;
    // Slide the orbits up: the cards take the bottom of the screen and preview on the live scene.
    this.stage.setLift(CARD_VIEW_LIFT, this.reducedMotion);
    this.audio.setMusicFocus(false);
    useGameStore.setState({ phase: 'cards', offers, banner: null, callout: null, picksLeft: this.picksLeft, picksTotal: this.picksLeft });
  }

  private applyCard(card: CardDef): void {
    const s = this.stats;
    let rhythmChanged = false;
    applyCardStats(s, card);
    switch (card.kind) {
      case 'beat':
        if (card.voice !== undefined && this.voices[card.voice].n < MAX_BEATS) {
          this.voices[card.voice].n += 1;
          rhythmChanged = true;
        }
        break;
      case 'unlock':
        if (card.voice !== undefined) {
          this.voices[card.voice].enabled = true;
          rhythmChanged = true;
        }
        break;
      case 'orb':
        this.enemies.slowFactor = slowFactor(s);
        break;
      case 'guard': {
        const after = guardHeal(this.hp, this.maxHp);
        this.hp = after.hp;
        this.maxHp = after.maxHp;
        this.heart.health = this.hp / this.maxHp;
        break;
      }
      default:
        break;
    }

    if (rhythmChanged) {
      // Phase-continuous: the music never restarts, the new rhythm just begins.
      this.audio.setVoices(this.voices, s.cycleSec);
      this.rings.setVoices(this.voices, this.audio.cyclePos());
      this.rings.setResonance(this.resonanceCount);
    }

    const voice = card.voice;
    if (voice !== undefined) {
      const spec = RING_SPECS[voice];
      this.rings.layerWorldQuaternion(voice, this.qA);
      this.vA.set(0, spec.y, 0);
      this.fx.spawnShockwave({
        position: this.vA,
        quaternion: this.qA,
        color: spec.primary,
        startRadius: Math.max(0.3, spec.r - 1.2),
        endRadius: spec.r + 1.1,
        worldWidth: 0.1,
        duration: 0.8,
        opacity: 0.9,
      });
    } else {
      this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: 0.5, endRadius: 5.6, worldWidth: 0.09, duration: 0.8, opacity: 0.6 });
      this.rings.flashAll(0.9);
    }
  }

  private gameOver(): void {
    if (this.phase === 'gameover') return;
    this.phase = 'gameover';
    this.clearOrbs();
    this.waveActive = false;
    this.clearTimer = 0;
    this.nextWaveTimer = 0;
    this.clearKeys();
    this.combo = 0;
    this.streak = 0;
    this.clearBosses();

    this.audio.sfxGameOver();
    this.audio.fadeOutMusic(1.7);
    this.heart.hurt = 1;
    this.heart.health = 0;
    this.stage.addShake(0.5);
    this.fx.spawnShockwave({ color: COLORS.noise, startRadius: 0.5, endRadius: 9.5, worldWidth: 0.16, duration: 1.6, opacity: 0.8 });
    this.fx.spawnShockwave({ color: COLORS.noiseHot, startRadius: 0.4, endRadius: 7.0, worldWidth: 0.09, duration: 1.4, delay: 0.14, opacity: 0.6 });
    this.fx.burst(this.core, 70, COLORS.noise, 1.5, 6.0, 1.4);

    const prevBest = useGameStore.getState().best;
    const best = Math.max(prevBest, this.score);
    if (best > prevBest) saveBest(best);
    this.scoreDirty = false;
    useGameStore.setState({
      phase: 'gameover',
      hp: 0,
      score: this.score,
      best,
      banner: null,
      callout: null,
      offers: [],
      pulseMult: 1,
      streak: 0,
      boss: null,
      bossHp: 0,
    });
  }
}
