import * as THREE from 'three';
import { saveAudioOffset, saveBest, saveBestStreak, saveCleared, saveFreeBeats, savePreset, useGameStore, type Judgement, type Phase, type RunSummary } from '../store';
import { AudioEngine } from './audio/engine';
import type { BeatEvent } from './audio/phaseModel';
import { beatBus } from './bus';
import {
  ARENA,
  BALANCE,
  BOSS,
  COLORS,
  ENEMY_SPECS,
  FREE_PRESET,
  HAZARD,
  INITIAL_VOICES,
  JAMMER,
  KIND,
  MAX_HAZARDS,
  MAX_NOISE_SHOTS,
  MAX_ORBS,
  NOISE_SHOT,
  ORBS,
  PRESETS,
  RESONANCE_NODE,
  RING_SPECS,
  SECTORS,
  SIPHON,
  SPLITTER,
  STAGES,
  type EnemyKind,
  type VoiceCfg,
} from './config';
import { Effects, shockwaveEase } from './render/effects';
import { EnemyField, type Enemy } from './render/enemies';
import { Environment } from './render/environment';
import { PreviewGhosts } from './render/ghosts';
import { Hazards } from './render/hazards';
import { Heart } from './render/heart';
import { NoiseShots } from './render/noiseShots';
import { OrbField } from './render/orbs';
import { createGlowTexture } from './render/ribbon';
import { ResonanceNodes } from './render/resonanceNodes';
import { CARD_VIEW_LIFT, GAME_POSE, Stage } from './render/stage';
import { Telegraph } from './render/telegraph';
import { TimingGuide } from './render/timingGuide';
import { VoiceRings } from './render/voices';
import {
  applyCardStats,
  applyCardToRun,
  burstDamageMult,
  burstKnockback,
  burstRadius,
  cadenceFactor,
  cadenceSec,
  cardPool,
  copyStats,
  crescendoMult,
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
  rerollOffers,
  rollOffers,
  shatterMult,
  slowFactor,
  slowSec,
  splashRadius,
  type CardDef,
  type OfferContext,
  type RunBuild,
  type RunStats,
} from './sim/cards';
import {
  addKnockStress,
  armorDamage,
  beatStep,
  bossFirstWait,
  bossPeriod,
  bossDownbeat,
  bossTells,
  burstCharge,
  canCancelNoiseShot,
  canParry,
  clampFreeBeats,
  comboMult,
  effectiveArmor,
  freeVoices,
  hazardHits,
  hazardProgress,
  isGrandBurst,
  isJust,
  jamTarget,
  judgePulse,
  knockbackFactor,
  layHazards,
  miteShielded,
  moveStep,
  nextCombo,
  nextStreak,
  pulseCooldown,
  telegraphSlot,
  type CoreMotion,
  type HazardSpot,
} from './sim/rules';
import { buildWave, LAST_WAVE, telegraphSecAt, type WavePlan } from './sim/waves';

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
/** Noise bolts fly at this height: level with the heart, clear of the floor. */
const SHOT_Y = 0.45;
/** The audio offset setting: its range and step, in milliseconds. */
const AUDIO_OFFSET_MAX_MS = 100;
const AUDIO_OFFSET_STEP_MS = 10;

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
  /** Resonant Shatter: its damage factor against a slowed enemy (1 = none). */
  shatter: number;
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
  /** Resonant Shatter: damage factor against a slowed enemy (1 = none). */
  shatter: number;
  /** Cadence Break: seconds an armoured enemy's armour stays cut, and the share of it left (0 s = none). */
  breakSec: number;
  breakFactor: number;
  /** A SUPER JUST: it breaks a boss's charge or the strike it is about to land. */
  parry: boolean;
  /** Erases the noise bolts its front reaches (a JUST pulse, the heart's own recoil — never a GOOD, a MISS or a burst). */
  cancel: boolean;
  /**
   * Enemies brace against it (sim/rules.ts `knockbackFactor`): the pulses and the bursts, which would
   * otherwise add up to a wall. Never the heart's recoil: that one push is all that keeps the rest of a
   * pack from following the first enemy in.
   */
  braced: boolean;
}

/** A noise bolt in flight: straight across the floor at the place the heart was when it left. */
interface NoiseShot {
  active: boolean;
  x: number;
  z: number;
  /** Unit heading. */
  dx: number;
  dz: number;
  speed: number;
  age: number;
}

/** A dissonance zone on the floor: it fills for one cycle from the bar line it appeared on, then goes off. */
interface Hazard extends HazardSpot {
  active: boolean;
  /** Still to go off (false: only its afterglow is left). */
  live: boolean;
  /** The bar line (the song's phase, a whole number) it appeared on. */
  born: number;
  /** Fades in when it appears; the flash when it goes off. */
  level: number;
  flash: number;
}

interface DamageWave extends WaveSpec {
  active: boolean;
  age: number;
  /** uids already struck, so the expanding front hits each enemy once. */
  hit: Set<number>;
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
  /** Downbeats until its next action: bosses act on the bar line, counted in cycles of the song. */
  left: number;
  /** It has given its warning for that action. */
  told: boolean;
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
  private readonly shotField = new NoiseShots();
  private readonly hazardField = new Hazards();
  private readonly ghosts: PreviewGhosts;
  private readonly guide = new TimingGuide();
  private readonly telegraph = new Telegraph();
  private readonly resNodes: ResonanceNodes;
  private readonly audio: AudioEngine;

  /** The heart's position on the floor. Everything it owns (orbits, guide, reach) rides with it. */
  private readonly core: THREE.Vector3;
  /** Its position and velocity as the movement rules see them (`core` mirrors x / z). */
  private readonly motion: CoreMotion = { x: 0, z: 0, vx: 0, vz: 0 };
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
  /** Seconds taken off every press before it is judged (the player's audio latency setting). */
  private audioOffset = useGameStore.getState().audioOffsetMs / 1000;
  /** How the run's pulses were judged, and the cards taken: shown when the run ends. */
  private readonly counts = { super: 0, just: 0, good: 0, miss: 0 };
  private picked: CardDef[] = [];
  /** Card redraws left (one per stage, and per five Encore waves). */
  private rerolls = 0;

  // Card preview (hover / focus)
  private preview: CardDef | null = null;
  private previewTick = 0;
  /** The preview spawned pooled effects that must be cleared when it ends. */
  private previewFx = false;
  /** The run's stats as they would be with the previewed card taken. */
  private readonly previewStats: RunStats = initialStats();
  /** Unlock preview: the last ghost node the ghost comet struck. */
  private previewBeat = -1;
  /** Previews told in two beats (the splash, then what answers it): which beat comes next, and where it happens. */
  private previewStage = 0;
  private readonly previewAt = new THREE.Vector3();
  /** Scratch for `applyCardToRun`. */
  private readonly build: RunBuild = { voices: [], stats: initialStats(), hp: 0, maxHp: 0 };

  // Orbs in flight
  private readonly orbs: Orb[] = [];
  private orbCursor = 0;
  /** Scratch: the nearest enemies a node found, and their squared distances. */
  private readonly targets: (Enemy | null)[] = [null, null, null, null];
  private readonly targetDist = [0, 0, 0, 0];

  // Noise bolts and dissonance zones (pooled)
  private readonly shots: NoiseShot[] = [];
  private readonly hazards: Hazard[] = [];
  /** Scratch for `layHazards`. */
  private readonly hazardSpots: HazardSpot[] = [
    { x: 0, z: 0, radius: 0 },
    { x: 0, z: 0, radius: 0 },
    { x: 0, z: 0, radius: 0 },
  ];
  /** Zones are laid at most once per bar line; and downbeats until an ordinary wave lays its next. */
  private hazardLaid = false;
  private hazardBars: number = HAZARD.waveEveryCycles[0];
  /** Beat nodes a Jammer is muting, one bit mask per orbit (bit k = node k), and the scratch it is rebuilt in. */
  private readonly jamMask = [0, 0, 0];
  private readonly jamNext = [0, 0, 0];
  private jamThread = 0;

  /** This run opened in Free mode (its score is kept off the record). */
  private freeRun = false;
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
    { enemy: null, uid: 0, left: 0, told: false, step: 0, phase2: false, charge: 0, baseSpeed: 0 },
    { enemy: null, uid: 0, left: 0, told: false, step: 0, phase2: false, charge: 0, baseSpeed: 0 },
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
        shatter: 1,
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
    for (let i = 0; i < MAX_NOISE_SHOTS; i++) this.shots.push({ active: false, x: 0, z: 0, dx: 1, dz: 0, speed: 0, age: 0 });
    for (let i = 0; i < MAX_HAZARDS; i++) this.hazards.push({ active: false, live: false, x: 0, z: 0, radius: 1, born: 0, level: 0, flash: 0 });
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
        shatter: 1,
        breakSec: 0,
        breakFactor: 1,
        parry: false,
        cancel: false,
        braced: true,
        hit: new Set<number>(),
      });
    }

    const scene = this.stage.scene;
    scene.add(
      this.env.group,
      this.telegraph.mesh,
      this.hazardField.mesh,
      this.guide.mesh,
      this.rings.group,
      this.heart.group,
      this.enemies.group,
      this.orbField.mesh,
      this.shotField.mesh,
      this.fx.group,
    );
    this.voices = this.presetVoices();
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

    this.voices = this.presetVoices();
    this.freeRun = this.freeChosen();
    this.stats = initialStats();
    this.counts.super = 0;
    this.counts.just = 0;
    this.counts.good = 0;
    this.counts.miss = 0;
    this.picked = [];
    this.rerolls = 0;
    this.maxHp = BALANCE.coreMaxHp;
    this.hp = this.maxHp;
    this.score = 0;
    this.scoreDirty = false;
    this.combo = 0;
    this.streak = 0;
    this.pulseReadyAt = 0;
    this.endPreview();
    this.clearOrbs();
    this.clearThreats();
    this.enemies.slowFactor = slowFactor(this.stats);
    this.guide.reset();
    this.telegraph.reset();
    this.clearBosses();
    this.bossKilled = false;
    this.finalClear = false;
    this.picksLeft = 0;
    this.core.set(0, 0, 0);
    this.motion.x = 0;
    this.motion.z = 0;
    this.motion.vx = 0;
    this.motion.vz = 0;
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
    this.audio.setMusicStage(1, false);
    this.audio.setIntensity(0);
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
      rerolls: 0,
      encore: false,
      freeRun: this.freeRun,
      summary: null,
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
    this.picked.push(card);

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

  /** Deal the cards again: once per stage (and per five Encore waves). The new hand avoids the old one where it can. */
  rerollCards(): void {
    if (this.phase !== 'cards' || this.paused || this.rerolls <= 0) return;
    const offers = rerollOffers(this.offerContext(), useGameStore.getState().offers);
    if (offers.length === 0) return;
    this.endPreview();
    this.rerolls -= 1;
    this.picksLeft = Math.min(this.picksLeft, offers.length);
    this.audio.sfxReroll();
    this.fx.burst(this.core, 10, COLORS.goldWarm, 1.0, 3.2, 0.9);
    useGameStore.setState({ offers, rerolls: this.rerolls, picksLeft: this.picksLeft });
  }

  /**
   * After the last stage: carry on with the same build, HP and score. The boss that just fell
   * still owes its reward, so the Encore opens on the cards.
   */
  continueEncore(): void {
    if (this.phase !== 'victory') return;
    this.phase = 'playing';
    this.finalClear = false;
    this.inputLockUntilMs = performance.now() + 250;
    useGameStore.setState({ encore: true, summary: null });
    this.enterCards();
    // Every card at its cap: there is nothing to choose, straight on to the next wave.
    if (this.phase === 'playing') {
      this.audio.setMusicFocus(true);
      useGameStore.setState({ phase: 'playing' });
    }
  }

  /**
   * The opening rhythm of the next run (title and result screens): a preset, or Free once the game
   * has been cleared. On the title the orbits on show change at once; a run in progress keeps its own.
   */
  setPreset(index: number): void {
    const max = useGameStore.getState().cleared ? FREE_PRESET : PRESETS.length - 1;
    const preset = Math.min(max, Math.max(0, Math.round(index)));
    savePreset(preset);
    useGameStore.setState({ preset });
    this.showOpening();
  }

  /** Free mode: one orbit's beats up or down (sim/rules.ts `clampFreeBeats`: orbit A never below 1, B and C down to silent). */
  nudgeFreeBeats(voice: number, steps: number): void {
    const s = useGameStore.getState();
    if (!s.cleared || !(voice >= 0 && voice < s.freeBeats.length)) return;
    const freeBeats = s.freeBeats.slice();
    freeBeats[voice] = clampFreeBeats(voice, freeBeats[voice] + Math.round(steps));
    saveFreeBeats(freeBeats);
    useGameStore.setState({ freeBeats });
    this.showOpening();
  }

  /** On the title screen the orbits on show are the ones the next run opens with. */
  private showOpening(): void {
    if (this.phase !== 'title') return;
    this.voices = this.presetVoices();
    this.rings.setVoices(this.voices, this.audio.cyclePos());
    useGameStore.setState({ voices: cloneVoices(this.voices) });
  }

  /**
   * Shift every press before it is judged, in steps of 10 ms: positive when the sound reaches
   * the player late (wireless headphones), so a press that felt on time counts as on time.
   */
  nudgeAudioOffset(steps: number): void {
    const now = Math.round((this.audioOffset * 1000) / AUDIO_OFFSET_STEP_MS) * AUDIO_OFFSET_STEP_MS;
    const ms = Math.min(AUDIO_OFFSET_MAX_MS, Math.max(-AUDIO_OFFSET_MAX_MS, now + Math.round(steps) * AUDIO_OFFSET_STEP_MS));
    this.audioOffset = ms / 1000;
    saveAudioOffset(ms);
    useGameStore.setState({ audioOffsetMs: ms });
  }

  /** Free is chosen, and has been earned. */
  private freeChosen(): boolean {
    const s = useGameStore.getState();
    return s.cleared && s.preset === FREE_PRESET;
  }

  private presetVoices(): VoiceCfg[] {
    const s = useGameStore.getState();
    if (this.freeChosen()) return freeVoices(s.freeBeats);
    const preset = PRESETS[s.preset] ?? PRESETS[0];
    return INITIAL_VOICES.map((v, i) => ({ n: preset.beats[i], enabled: v.enabled }));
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
    this.shotField.dispose();
    this.hazardField.dispose();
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
      this.phase === 'playing' ? Math.min(1, Math.max(0, 1 - (this.pulseReadyAt - this.audio.now()) / Math.max(1e-3, this.pulseCooldown))) : 1;
    this.heart.resonance = this.phase === 'gameover' ? 0 : this.combo / BALANCE.combo.steps;
    if (this.phase === 'cards' && simDt > 0) {
      this.updatePreview(simDt);
      this.stepOrbs(simDt);
    }
    this.orbField.update(simDt);
    this.drawThreats(simDt);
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
    const ix = (this.moveRight ? 1 : 0) - (this.moveLeft ? 1 : 0);
    const iz = (this.moveDown ? 1 : 0) - (this.moveUp ? 1 : 0);
    moveStep(this.motion, ix, iz, dt);
    core.x = this.motion.x;
    core.z = this.motion.z;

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
      // With two or three nodes, the last one before the bar line is where a boss gives itself away.
      if (this.phase === 'playing' && this.resonanceCount > 1 && index === this.resonanceCount - 1) this.bossTell();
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
    if (wp && ((this.jamMask[ev.voice] >> k) & 1) === 1) {
      // Muted by a Jammer: the comet passes, a dead thud sounds, and nothing leaves the node.
      this.fx.burst(wp, 2, COLORS.noise, 0.4, 1.0, 0.5);
    } else if (wp) {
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
        const shown = card !== null && (card.kind === 'power' || card.kind === 'crescendo' || (card.kind === 'orb' && card.voice === ev.voice));
        if (shown) this.previewFx = true;
        // Crescendo is shown as it would be with the streak it asks for.
        const streak = card !== null && card.kind === 'crescendo' ? Math.max(this.streak, BALANCE.cards.crescendoStreak) : this.streak;
        this.fireNode(ev.voice, wp, k === 0, shown ? this.previewStats : this.stats, true, shown, 1, streak);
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
        if (this.phase === 'playing') this.onDownbeat();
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
   * @param boost extra damage factor (the volley that answers a SUPER JUST)
   * @param streak the streak of JUSTs Crescendo is read against
   * @param silent no launch note (the volley that answers a SUPER JUST is off the beat: the pulse's chime is its sound)
   */
  private fireNode(voice: number, from: THREE.Vector3, downbeatNode: boolean, stats: RunStats, ghost: boolean, demo = false, boost = 1, streak = this.streak, silent = false): void {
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

    const swell = crescendoMult(stats, streak);
    const damage = orbDamage(stats, voice, downbeatNode) * swell * boost;
    // A gold heart marks an orb that carries more than its orbit's own: the downbeat node's, a Crescendo's, a SUPER JUST's answer.
    const gilded = downbeatNode || swell > 1 || boost > 1;
    const shatter = voice === 0 ? shatterMult(stats) : 1;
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
      o.shatter = shatter;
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
      this.orbField.spawn(slot, from.x, from.y, from.z, radius, ring.primary, gilded ? COLORS.goldWarm : ring.bright);
    }

    // Muzzle: a few sparks thrown the way the orb left.
    this.vB.set(hx * 2.4, 0.3, hz * 2.4);
    this.fx.burst(from, downbeatNode ? 6 : 4, ring.primary, 0.5, 1.7, 0.75, this.vB);
    if (!ghost && !silent) this.audio.sfxOrb(voice, downbeatNode);
  }

  /** Resonant Shatter landing: the slowed enemy cracks in orbit C's colour. */
  private shatterFx(e: Enemy): void {
    this.fx.burst(e.pos, 5, RING_SPECS[2].primary, 0.7, 2.6, 0.8);
    this.fx.spawnShockwave({ position: e.pos, color: RING_SPECS[2].primary, startRadius: 0.1, endRadius: ENEMY_SPECS[e.kind].size * 2.2 + 0.2, worldWidth: 0.03, duration: 0.3, opacity: 0.4 });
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
          if (miteShielded(e.kind, e.age)) continue;
          if (o.splash === 0) {
            this.fx.burst(e.pos, 4, RING_SPECS[o.voice].primary, 0.6, 2.2, 0.8);
            // Resonant Shatter: what orbit C has slowed, orbit A breaks.
            const shattered = o.shatter > 1 && e.slow > 0;
            if (shattered) this.shatterFx(e);
            this.damageEnemy(e, shattered ? o.damage * o.shatter : o.damage, RING_SPECS[o.voice].primary, BALANCE.node.knockback, 1, ORBS[o.voice].armorPierce);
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
    const charge = burstCharge(ev.time - this.lastCoincidenceTime, this.stats.cycleSec);
    this.lastCoincidenceTime = ev.time;
    const voices = ev.coincidence + 1;
    // A burst that had its whole cycle to charge, or all three orbits together after a real wait: the grand one.
    const grand = isGrandBurst(voices, charge);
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
        shatter: 1,
        // Cadence Break: the burst leaves armour cut for a while.
        breakSec: cadenceSec(this.stats),
        breakFactor: cadenceFactor(this.stats),
        parry: false,
        // A burst needs no timing: it never erases a noise bolt.
        cancel: false,
        braced: true,
      },
      0.06,
      0.42 * (0.4 + 0.6 * charge),
    );
    // Each aligned node also forks a bolt into the nearest enemy — a grand burst into the nearest two.
    const strike = BALANCE.burst.strikeDamage * power * crescendoMult(this.stats, this.streak);
    for (let a = 0; a < n; a++) {
      const node = this.aligned[a];
      const found = this.acquire(node.pos, BALANCE.burst.strikeRange, grand ? BALANCE.burst.grandForks : 1);
      // Read the targets out first: striking one may change the list.
      const first = found > 0 ? this.targets[0] : null;
      const second = found > 1 ? this.targets[1] : null;
      if (first) this.burstBolt(node.pos, first, strike, charge, 0.05);
      if (second && second.active) this.burstBolt(node.pos, second, strike, charge, 0.035);
    }
    if (grand) {
      // A short flourish: one more thin ring of gold close round the heart (no further push).
      this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: WAVE_START, endRadius: 2.6, worldWidth: 0.03, duration: 0.5, delay: 0.1, opacity: 0.3, follow: true });
      this.rings.flashAll(0.3);
    }
    this.stage.addShake((0.045 + 0.03 * (voices - 2)) * charge);
  }

  /** One fork of a burst's lightning, from an aligned node into an enemy. */
  private burstBolt(from: THREE.Vector3, target: Enemy, damage: number, charge: number, halfWidth: number): void {
    this.fx.spawnArc({ from, to: target.pos, arch: 0.4, color: COLORS.goldWarm, duration: 0.44, opacity: 0.55, halfWidth, jitter: 0.22 });
    this.damageEnemy(target, damage, COLORS.goldWarm, BALANCE.burst.strikeKnockback * charge, 1, true);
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
    // Judged against the nearest resonance-node crossing, analytically from the audio clock
    // (less the player's audio latency setting).
    const judged = judgeTime - this.audioOffset;
    const near = this.audio.nearestResonance(judged);
    const judge: Judgement = near ? judgePulse(near.delta) : 'miss';
    const superJust = judge === 'super';
    const just = isJust(judge);
    this.counts[judge] += 1;

    // The multiplier: JUST climbs a step (and this very pulse already has it), GOOD holds, MISS slips a few steps — never back to the floor at once.
    const comboBefore = this.combo;
    this.combo = nextCombo(this.combo, judge);
    const mult = comboMult(this.combo);
    const charge = this.combo / C.steps;
    // The song answers the multiplier: more of it as the pulse climbs, less after a MISS.
    if (this.combo !== comboBefore) this.audio.setIntensity(charge);

    // The streak counts JUSTs in a row: GOOD keeps it, only a MISS clears it.
    this.streak = nextStreak(this.streak, judge);
    if (this.streak > this.bestStreak) {
      this.bestStreak = this.streak;
      saveBestStreak(this.bestStreak);
    }

    // Timing decides how far the wave reaches; what it does to an enemy it reaches is the same (a MISS apart).
    const radius = this.pulseReach(judge, this.combo, this.stats);
    const damage = P.damage * mult * (just ? pulseDamageMult(this.stats) * (superJust ? P.superJustMult : 1) : judge === 'miss' ? P.missDamage : 1);
    const duration = P.durationSec + P.durationPerUnit * radius;
    // The recharge never keeps the player out of a node still to come (sim/rules.ts).
    this.pulseCooldown = pulseCooldown(now, judged, judge, near ? near.delta : null, near ? near.interval : 0);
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
        // Resonant Shatter: a JUST breaks what orbit C has slowed.
        shatter: just ? shatterMult(this.stats) : 1,
        // Cadence Break and the counter belong to the dead centre alone.
        breakSec: superJust ? cadenceSec(this.stats) : 0,
        breakFactor: cadenceFactor(this.stats),
        parry: superJust,
        // Timing is the defence: only a pulse on the beat erases the noise bolts it reaches.
        cancel: canCancelNoiseShot(judge),
        braced: true,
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
        // And every orbit answers: its downbeat node throws one more orb along its spoke, a little
        // stronger than an ordinary one (gold-cored; not the doubled orb the downbeat itself throws).
        for (let v = 0; v < this.voices.length; v++) {
          if (!this.voices[v].enabled) continue;
          const wp = this.rings.nodeWorld(v, 0, this.vA);
          if (wp) this.fireNode(v, wp, false, this.stats, false, false, P.superVolleyMult, this.streak, true);
        }
      }
      // Beat step: a JUST with a direction held throws the heart that way.
      const ix = (this.moveRight ? 1 : 0) - (this.moveLeft ? 1 : 0);
      const iz = (this.moveDown ? 1 : 0) - (this.moveUp ? 1 : 0);
      if (beatStep(this.motion, ix, iz)) {
        this.audio.sfxStep();
        this.vB.set(-this.motion.vx * 0.3, 0.2, -this.motion.vz * 0.3);
        this.fx.burst(this.core, 4, COLORS.resonance, 0.8, 2.4, 0.7, this.vB);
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
        // Which side of the node the press fell on, for the ones that were off.
        ...(!just && near ? { timing: near.delta > 0 ? ('EARLY' as const) : ('LATE' as const) } : null),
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
    slot.shatter = o.shatter;
    slot.breakSec = o.breakSec;
    slot.breakFactor = o.breakFactor;
    slot.parry = o.parry;
    slot.cancel = o.cancel;
    slot.braced = o.braced;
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
    this.previewStage = 0;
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
      case 'tempo':
        // A ghost comet on every orbit, running at the tempo the card would set, beside the real one.
        for (let v = 0; v < this.voices.length; v++) if (this.voices[v].enabled) this.ghosts.show(v, this.voices[v].n, { comet: true });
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
    // Accelerando's ghost comets ride the new cycle length, read off the same clock as everything else.
    let ghostPos = cyclePos;
    let ghostCycle = this.stats.cycleSec;

    switch (card.kind) {
      case 'tempo': {
        const turns = this.audio.now() / next.cycleSec;
        ghostPos = turns - Math.floor(turns);
        ghostCycle = next.cycleSec;
        break;
      }
      case 'shatter': {
        // Two beats: orbit C's splash catches something, then orbit A's orb breaks it.
        this.previewTick -= dt;
        if (this.previewTick > 0) break;
        this.previewFx = true;
        const rose = RING_SPECS[2].primary;
        if (this.previewStage === 0) {
          this.previewStage = 1;
          this.previewTick = 0.4;
          const node = this.rings.nodeWorld(2, 0, this.vA);
          if (!node) break;
          // Where orbit C's orb would burst: out along its downbeat spoke.
          const dx = node.x - this.core.x;
          const dz = node.z - this.core.z;
          const dl = Math.hypot(dx, dz) || 1;
          this.previewAt.set(node.x + (dx / dl) * ORBS[2].travel * 0.5, 0.04, node.z + (dz / dl) * ORBS[2].travel * 0.5);
          const reach = splashRadius(next);
          this.fx.spawnDome({ position: this.previewAt, radius: reach, color: rose, duration: 0.42, opacity: 0.42 });
          this.fx.spawnShockwave({ position: this.previewAt, color: rose, startRadius: reach * 0.3, endRadius: reach, worldWidth: 0.045, duration: 0.3, opacity: 0.5 });
        } else {
          this.previewStage = 0;
          this.previewTick = 1.3;
          const from = this.rings.nodeWorld(0, 0, this.vA);
          if (!from) break;
          const amber = RING_SPECS[0].primary;
          this.fx.spawnArc({ from, to: this.previewAt, arch: 0.25, color: amber, duration: 0.4, opacity: 0.5, halfWidth: 0.04 });
          this.vC.copy(this.previewAt);
          this.vC.y = ORB_FLOOR_Y;
          this.fx.burst(this.vC, 4 + 3 * next.shatterLevel, rose, 0.7, 2.8, 0.85);
          this.fx.burst(this.vC, 4, amber, 0.6, 2.2, 0.8);
          this.fx.spawnShockwave({ position: this.previewAt, color: rose, startRadius: 0.1, endRadius: 0.9 + 0.35 * next.shatterLevel, worldWidth: 0.03, duration: 0.32, opacity: 0.45 });
        }
        break;
      }
      case 'cadence': {
        this.previewTick -= dt;
        if (this.previewTick <= 0) {
          // The burst goes out, and armour comes off behind it: a violet ring trailing the gold, thinner and fainter the more is cut.
          this.previewTick = 1.6;
          this.previewFx = true;
          const reach = burstRadius(next);
          this.fx.spawnShockwave({ color: COLORS.goldWarm, startRadius: WAVE_START, endRadius: reach, worldWidth: 0.07, duration: BALANCE.burst.durationSec, opacity: 0.45, follow: true, sustain: true });
          this.fx.spawnShockwave({ color: COLORS.armor, startRadius: WAVE_START, endRadius: reach * 0.92, worldWidth: 0.02 + 0.03 * cadenceFactor(next), duration: BALANCE.burst.durationSec + 0.25, delay: 0.12, opacity: 0.25 + 0.3 * cadenceFactor(next), follow: true });
          // Armour chipping off where the front passes the orbits' downbeat spokes.
          for (let v = 0; v < this.voices.length; v++) {
            if (!this.voices[v].enabled) continue;
            const node = this.rings.nodeWorld(v, 0, this.vA);
            if (node) this.fx.burst(node, 4, COLORS.armor, 0.6, 2.2, 0.85);
          }
          this.heart.coincidence = Math.max(this.heart.coincidence, 0.4);
        }
        break;
      }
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
    this.ghosts.update(this.animTime, ghostPos, ghostCycle);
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
          // A boss keeps its own HP (an Encore's comes back tougher) and never speeds up with the wave.
          const boss = this.enemies.spawn(s.kind, x, z, wave.bossHpMult, 1);
          if (boss) this.bossArrive(boss);
        } else {
          this.enemies.spawn(s.kind, x, z, wave.hpMult, wave.speedMult);
        }
      }
      if (this.spawnCursor >= wave.spawns.length && this.enemies.activeCount === 0) this.waveCleared();
    }

    this.enemies.step(dt, this.onEnemyReach);
    if (this.phase !== 'playing') return;

    this.updateJam(dt);
    this.stepOrbs(dt);
    this.updateBosses(dt);
    this.lendArmour();
    this.stepShots(dt);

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
        // Read before the wave pushes it: a boss caught mid-charge or about to strike is countered.
        const parried = w.parry && this.parryable(e);
        // Cadence Break: its armour is cut before this very hit lands.
        if (w.breakSec > 0 && (e.armor > 0 || e.lent > 0)) {
          if (e.breakSec <= 0) this.fx.burst(e.pos, 5, COLORS.armor, 0.6, 2.2, 0.85);
          e.breakSec = Math.max(e.breakSec, w.breakSec);
          e.breakFactor = w.breakFactor;
        }
        // Bracing: every wave that pushes it makes the next one push less (a counter, below, ignores this).
        const knockback = w.braced ? w.knockback * knockbackFactor(e.knockStress) : w.knockback;
        const pushes = w.braced && knockback / ENEMY_SPECS[e.kind].mass > e.knock;
        // A wave with no damage (the heart's unarmed recoil) only pushes.
        if (w.damage > 0) {
          const shattered = w.shatter > 1 && e.slow > 0;
          if (shattered) this.shatterFx(e);
          this.damageEnemy(e, shattered ? w.damage * w.shatter : w.damage, w.color, knockback, w.scoreMult, w.pierce);
        } else {
          e.knock = Math.max(e.knock, knockback / ENEMY_SPECS[e.kind].mass);
          e.flash = Math.max(e.flash, 0.4);
        }
        if (pushes && e.active) e.knockStress = addKnockStress(e.knockStress);
        if (parried && e.active) this.counter(e);
      }
      if (struck > 0 && w.tick) this.audio.sfxWaveHit(struck);
      // A JUST erases the noise bolts its front has reached.
      if (w.cancel) this.cancelShots(radius);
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
   * coming from now. A sector warns (blinking) for `telegraphSecAt(stage)` before
   * its first enemy, then stays lit, quieter, while it is open.
   */
  private updateTelegraph(dt: number): void {
    const T = this.telegraph;
    const wave = this.wave;
    const live = this.phase === 'playing' && this.waveActive && wave !== null;
    const ease = Math.min(1, dt * 6);
    const lead = wave ? telegraphSecAt(wave.stage) : 0;
    for (let i = 0; i < SECTORS.maxArcs; i++) {
      // Phase p owns slots (p % 2) * maxDirsPerPhase + {0, 1, 2}: consecutive phases never share a slot.
      let target = 0;
      if (live && wave) {
        for (let p = 0; p < wave.sectors.length; p++) {
          const phase = wave.sectors[p];
          const d = i - telegraphSlot(p, 0);
          if (d < 0 || d >= SECTORS.maxDirsPerPhase) continue;
          const dir = phase.dirs[d];
          if (dir === undefined) continue;
          if (this.waveTime < phase.t0 - lead || this.waveTime > phase.t1) continue;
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
    if (miteShielded(e.kind, e.age)) return;
    const spec = ENEMY_SPECS[e.kind];
    // Its own armour or a Siphon's loan, less whatever a Cadence Break has cut.
    const armor = effectiveArmor(e.armor, e.lent, e.breakSec, e.breakFactor);
    const blocked = armor > 0 && !pierce;
    e.hp -= armorDamage(amount, armor, pierce);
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
    if (spec.jam > 0) this.jamReleased(splitTheta);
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
    // Twin Prism: the first sends rows, the second lays zones (the one left standing does both in turn).
    slot.step = first ? 0 : 1;
    slot.phase2 = false;
    slot.charge = 0;
    slot.baseSpeed = boss.speed;
    // Counted in downbeats from the moment it is close enough. The second twin starts one behind, so their rows alternate.
    slot.left = bossFirstWait(boss.kind, first);
    slot.told = false;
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

  /** What a boss does between bar lines: its charge runs out, and the Poly-Overlord armours up at half HP. */
  private updateBosses(dt: number): void {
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
    }
  }

  /**
   * The bar line. Striders take their step, and every boss close enough to the heart counts
   * one downbeat off: bosses act on the downbeat, a set number of cycles apart, and always
   * after a warning (one cycle before with a single resonance node, at the last node before
   * the bar line with two or three).
   */
  private onDownbeat(): void {
    this.hazardLaid = false;
    // Zones laid on the last bar line have had their cycle: they go off now.
    this.fireHazards();

    let shot = false;
    for (const e of this.enemies.list) {
      if (!e.active) continue;
      const spec = ENEMY_SPECS[e.kind];
      if (spec.stride > 0) {
        // A lunge toward the heart that dies away like a knockback does (a hit cancels it).
        e.knock = -spec.stride * (e.slow > 0 ? this.enemies.slowFactor : 1);
        e.flash = Math.max(e.flash, 0.3);
      }
      // A kind that shoots counts bar lines once it is in place, like a boss does: warn, then fire.
      if (spec.shoot > 0 && e.r <= e.holdR + NOISE_SHOT.readySlack) {
        e.shotLeft = bossDownbeat(e.shotLeft, e.shotTold);
        if (e.shotLeft === 0) {
          e.shotLeft = spec.shoot;
          e.shotTold = false;
          this.fireShot(e.pos.x, e.pos.z, this.core.x, this.core.z, NOISE_SHOT.speed, 0);
          e.flash = Math.max(e.flash, 0.7);
          shot = true;
        }
        if (this.resonanceCount === 1 && !e.shotTold && bossTells(e.shotLeft)) this.shotTell(e);
      }
    }
    if (shot) this.audio.sfxNoiseShot();

    const wave = this.wave;
    if (!wave) return;
    // Ordinary waves of the last stage (and the Encore): the floor itself turns on the heart now and then.
    if (this.waveActive && wave.boss === null && wave.stage >= HAZARD.waveFromStage && --this.hazardBars <= 0) {
      const [lo, hi] = HAZARD.waveEveryCycles;
      this.hazardBars = lo + Math.floor(Math.random() * (hi - lo + 1));
      this.spawnHazards(HAZARD.waveZones);
    }
    let warned = false;
    for (const slot of this.bosses) {
      const boss = slot.enemy;
      if (!boss || !boss.active || boss.uid !== slot.uid) continue;
      if (boss.r > BOSS.summonInsideRadius) continue;
      slot.left = bossDownbeat(slot.left, slot.told);
      if (slot.left === 0) {
        const lone = this.liveBosses() === 1;
        slot.left = bossPeriod(boss.kind, lone, slot.phase2);
        slot.told = false;
        switch (boss.kind) {
          case KIND.prism:
            if (slot.step % 2 === 0) {
              // A row of Drifters; the last twin standing sends one every other cycle, with a bolt aimed at the heart.
              this.bossSummon(boss, wave, KIND.drifter, BOSS.prismRow, 0.2);
              if (lone) {
                this.fireShot(boss.pos.x, boss.pos.z, this.core.x, this.core.z, NOISE_SHOT.speed, 0);
                this.audio.sfxNoiseShot();
              }
            } else {
              this.bossZones(boss, HAZARD.prismZones);
            }
            // Together each twin keeps its part; alone, the one left takes both in turn.
            if (lone) slot.step++;
            break;
          case KIND.overlord:
            this.overlordAct(boss, slot, wave);
            break;
          default:
            // Dissonance Core: a flight of Swarmers, then a slow fan of noise bolts, in turn.
            if (slot.step++ % 2 === 0) this.bossSummon(boss, wave, KIND.swarmer, BOSS.summonCount, 0.16);
            else this.bossFan(boss);
            break;
        }
      }
      // One resonance node per cycle: the downbeat before the action is the warning.
      if (this.resonanceCount === 1 && !slot.told && bossTells(slot.left) && boss.active) {
        this.warnOf(slot, boss);
        warned = true;
      }
    }
    if (warned) this.audio.sfxBossTell();
  }

  /** The last resonance node before the bar line: every boss about to act on it gives itself away. */
  private bossTell(): void {
    for (const e of this.enemies.list) {
      if (e.active && ENEMY_SPECS[e.kind].shoot > 0 && !e.shotTold && bossTells(e.shotLeft) && e.r <= e.holdR + NOISE_SHOT.readySlack) this.shotTell(e);
    }
    let warned = false;
    for (const slot of this.bosses) {
      const boss = slot.enemy;
      if (!boss || !boss.active || boss.uid !== slot.uid) continue;
      if (slot.told || !bossTells(slot.left) || boss.r > BOSS.summonInsideRadius) continue;
      this.warnOf(slot, boss);
      warned = true;
    }
    if (warned) this.audio.sfxBossTell();
  }

  private warnOf(slot: BossSlot, boss: Enemy): void {
    slot.told = true;
    boss.flash = Math.max(boss.flash, 0.55);
    const size = ENEMY_SPECS[boss.kind].size;
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.noise, startRadius: size * 0.6, endRadius: size * 2.4, worldWidth: 0.05, duration: 0.55, opacity: 0.6 });
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.armor, startRadius: size * 0.5, endRadius: size * 1.7, worldWidth: 0.035, duration: 0.5, delay: 0.12, opacity: 0.45 });
  }

  /** A shooter is about to fire on the next bar line: it flares and a small ring leaves it. */
  private shotTell(e: Enemy): void {
    e.shotTold = true;
    e.flash = Math.max(e.flash, 0.6);
    this.fx.spawnShockwave({ position: e.pos, color: COLORS.noise, startRadius: 0.15, endRadius: 0.95, worldWidth: 0.035, duration: 0.4, opacity: 0.55 });
  }

  /** Whether a SUPER JUST wave reaching this enemy counters it (bosses only: mid-charge, or about to strike the heart). */
  private parryable(e: Enemy): boolean {
    const spec = ENEMY_SPECS[e.kind];
    if (!spec.boss) return false;
    let charging = false;
    for (const slot of this.bosses) if (slot.enemy === e && slot.uid === e.uid && slot.charge > 0) charging = true;
    return canParry(charging, e.r, spec.size, e.knock);
  }

  /** COUNTER: the boss's charge (or the blow it was about to land) is broken, and it is thrown back, slowed and hurt. */
  private counter(boss: Enemy): void {
    for (const slot of this.bosses) {
      if (slot.enemy !== boss || slot.uid !== boss.uid) continue;
      slot.charge = 0;
      boss.speed = slot.baseSpeed;
    }
    boss.knock = Math.max(boss.knock, BOSS.parryKnock);
    boss.slow = Math.max(boss.slow, BOSS.parryStunSec);
    this.audio.sfxCounter();
    this.stage.addShake(0.14);
    this.fx.spawnArc({ from: this.core, to: boss.pos, arch: 0.3, color: COLORS.resonance, duration: 0.45, opacity: 0.55, halfWidth: 0.04, jitter: 0.12 });
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.resonance, startRadius: 0.4, endRadius: 3.4, worldWidth: 0.06, duration: 0.6, opacity: 0.5 });
    this.fx.burst(boss.pos, 14, COLORS.goldWarm, 1.2, 4.2, 1.0);
    useGameStore.setState({ callout: { id: ++this.uiId, kind: 'super', text: 'COUNTER!' } });
    this.damageEnemy(boss, BOSS.parryDamage, COLORS.resonance, 0, 3, true);
  }

  /** A Siphon lends armour to whatever stands inside its aura (bosses and other Siphons excepted). */
  private lendArmour(): void {
    const list = this.enemies.list;
    for (const s of list) {
      if (!s.active) continue;
      const aura = ENEMY_SPECS[s.kind].aura;
      if (aura <= 0) continue;
      for (const e of list) {
        if (!e.active || e === s) continue;
        const spec = ENEMY_SPECS[e.kind];
        if (spec.boss || spec.aura > 0) continue;
        const dx = e.pos.x - s.pos.x;
        const dz = e.pos.z - s.pos.z;
        if (dx * dx + dz * dz <= aura * aura) e.lent = SIPHON.lingerSec;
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
        this.bossSummon(boss, wave, KIND.swarmer, BOSS.overlordSwarm[slot.phase2 ? 1 : 0], 0.2);
        break;
      case 1:
        // Slides round the heart: the orbits have to turn to follow it. The floor closes in as it goes.
        boss.scatter = (Math.random() < 0.5 ? -1 : 1) * BOSS.overlordSidestep;
        boss.flash = 0.6;
        this.audio.sfxBossSummon();
        this.fx.spawnShockwave({ position: boss.pos, color: COLORS.armor, startRadius: 0.4, endRadius: 3.2, worldWidth: 0.09, duration: 0.7, opacity: 0.7 });
        this.spawnHazardCount(HAZARD.overlordZones[0]);
        break;
      case 2:
        this.bossSummon(boss, wave, KIND.splitter, BOSS.overlordSplitters, 0.22);
        break;
      default:
        // Lunges at the heart for a moment.
        boss.speed = slot.baseSpeed * BOSS.overlordCharge;
        slot.charge = BOSS.overlordChargeSec;
        boss.flash = 0.7;
        this.audio.sfxBossArrive();
        this.fx.spawnShockwave({ position: boss.pos, color: COLORS.noise, startRadius: 0.4, endRadius: 3.6, worldWidth: 0.11, duration: 0.8, opacity: 0.75 });
        // And zones where the heart would run to: stand and counter, or find the gap.
        this.spawnHazardCount(HAZARD.overlordZones[1]);
        break;
    }
  }

  /** Dissonance Core: three slow noise bolts fanned at the heart. Walk between them, or erase them with a JUST. */
  private bossFan(boss: Enemy): void {
    const tx = this.core.x - boss.pos.x;
    const tz = this.core.z - boss.pos.z;
    for (let i = -1; i <= 1; i++) this.fireShot(boss.pos.x, boss.pos.z, boss.pos.x + tx, boss.pos.z + tz, NOISE_SHOT.fanSpeed, i * NOISE_SHOT.fanSpread);
    boss.flash = 0.6;
    this.audio.sfxNoiseShot();
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.noise, startRadius: 0.5, endRadius: 2.4, worldWidth: 0.07, duration: 0.55, opacity: 0.6 });
  }

  /** Twin Prism: instead of a row, the floor under the heart. */
  private bossZones(boss: Enemy, range: readonly [number, number]): void {
    boss.flash = 0.6;
    this.fx.spawnShockwave({ position: boss.pos, color: COLORS.noise, startRadius: 0.5, endRadius: 2.6, worldWidth: 0.08, duration: 0.6, opacity: 0.6 });
    this.spawnHazards(range);
  }

  // ---------------------------------------------------------------------------
  // Noise bolts, dissonance zones, jamming
  // ---------------------------------------------------------------------------

  /**
   * A noise bolt leaves (x, z) for the place (tx, tz) — where the heart is now; it does not follow.
   * @param turn swings the heading by this angle (a fan)
   */
  private fireShot(x: number, z: number, tx: number, tz: number, speed: number, turn: number): void {
    let dx = tx - x;
    let dz = tz - z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) return;
    dx /= len;
    dz /= len;
    if (turn !== 0) {
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      const rx = dx * c - dz * s;
      dz = dx * s + dz * c;
      dx = rx;
    }
    for (const s of this.shots) {
      if (s.active) continue;
      s.active = true;
      s.x = x;
      s.z = z;
      s.dx = dx;
      s.dz = dz;
      s.speed = speed;
      s.age = 0;
      this.vC.set(x, SHOT_Y, z);
      this.vB.set(dx * 1.6, 0.1, dz * 1.6);
      this.fx.burst(this.vC, 4, COLORS.noise, 0.5, 1.6, 0.7, this.vB);
      return;
    }
  }

  /** Fly the noise bolts: straight on frame time, until one strikes the heart or leaves the arena. */
  private stepShots(dt: number): void {
    const reach = BALANCE.coreRadius + NOISE_SHOT.radius;
    const edge = ARENA.radius + NOISE_SHOT.exitMargin;
    for (const s of this.shots) {
      if (!s.active) continue;
      s.age += dt;
      s.x += s.dx * s.speed * dt;
      s.z += s.dz * s.speed * dt;
      const cx = s.x - this.core.x;
      const cz = s.z - this.core.z;
      if (cx * cx + cz * cz <= reach * reach) {
        s.active = false;
        this.vC.set(s.x, SHOT_Y, s.z);
        this.fx.burst(this.vC, 12, COLORS.noise, 1.0, 3.0, 1.0);
        this.strikeCore(NOISE_SHOT.damage);
        if (this.phase !== 'playing') return;
      } else if (s.x * s.x + s.z * s.z > edge * edge) {
        s.active = false;
      }
    }
  }

  /** A wave that erases noise bolts has its front at `radius`: every bolt inside it is gone. */
  private cancelShots(radius: number): void {
    let erased = 0;
    for (const s of this.shots) {
      if (!s.active) continue;
      const cx = s.x - this.core.x;
      const cz = s.z - this.core.z;
      if (cx * cx + cz * cz > radius * radius) continue;
      s.active = false;
      erased++;
      this.vC.set(s.x, SHOT_Y, s.z);
      this.fx.burst(this.vC, 5, COLORS.noise, 0.7, 2.2, 0.8);
      this.fx.burst(this.vC, 3, COLORS.resonance, 0.6, 1.8, 0.7);
    }
    if (erased === 0) return;
    this.audio.sfxShotCancel();
    this.score += NOISE_SHOT.cancelScore * erased;
    this.scoreDirty = true;
  }

  private spawnHazards(range: readonly [number, number]): void {
    this.spawnHazardCount(range[0] + Math.floor(Math.random() * (range[1] - range[0] + 1)));
  }

  /**
   * Zones appear on the floor, on a bar line: under the heart and where it would run to. They go
   * off on the next bar line. At most one lot per bar line, and the way out of sim/rules.ts is always left open.
   */
  private spawnHazardCount(count: number): void {
    if (this.hazardLaid) return;
    this.hazardLaid = true;
    const n = layHazards(this.core.x, this.core.z, this.motion.vx, this.motion.vz, count, Math.random, this.hazardSpots);
    const born = Math.round(this.audio.phase());
    let laid = 0;
    for (const h of this.hazards) {
      if (laid >= n) break;
      if (h.active) continue;
      const spot = this.hazardSpots[laid++];
      h.active = true;
      h.live = true;
      h.x = spot.x;
      h.z = spot.z;
      h.radius = spot.radius;
      h.born = born;
      h.level = 0;
      h.flash = 0;
    }
    if (laid > 0) this.audio.sfxHazardArm();
  }

  /** The bar line: every zone that has had its cycle goes off. A heart still inside one is struck (once, however many). */
  private fireHazards(): void {
    const bar = Math.round(this.audio.phase());
    let fired = 0;
    let struck = false;
    for (const h of this.hazards) {
      if (!h.active || !h.live || h.born >= bar) continue;
      h.live = false;
      h.flash = 1;
      fired++;
      if (hazardHits(this.core.x, this.core.z, h.x, h.z, h.radius)) struck = true;
      this.vC.set(h.x, 0.05, h.z);
      this.fx.spawnShockwave({ position: this.vC, color: COLORS.noise, startRadius: h.radius * 0.5, endRadius: h.radius, worldWidth: 0.05, duration: 0.3, opacity: 0.45 });
      this.fx.burst(this.vC, 8, COLORS.noise, 0.9, 2.6, 0.9);
    }
    if (fired === 0) return;
    this.audio.sfxHazard();
    if (struck) this.strikeCore(HAZARD.damage);
  }

  /** Write the bolts and the zones to their views (every frame, paused or not). */
  private drawThreats(dt: number): void {
    const S = this.shotField;
    S.begin();
    for (const s of this.shots) {
      if (s.active) S.push(s.x, SHOT_Y, s.z, s.dx, s.dz, NOISE_SHOT.radius, Math.min(1, s.age * 10));
    }
    S.end();

    const H = this.hazardField;
    const phase = this.audio.phase();
    for (let i = 0; i < MAX_HAZARDS; i++) {
      const h = this.hazards[i];
      if (h.active) {
        if (h.live) {
          h.level = Math.min(1, h.level + dt * 7);
        } else {
          // Gone off: what is left is the afterglow.
          h.level = 0;
          h.flash -= dt / HAZARD.fadeSec;
          if (h.flash <= 0) h.active = false;
        }
      }
      if (!h.active) {
        H.state[i * 2] = 0;
        H.state[i * 2 + 1] = 0;
        continue;
      }
      H.zone[i * 4] = h.x;
      H.zone[i * 4 + 1] = h.z;
      H.zone[i * 4 + 2] = h.radius;
      // Read off the song's phase every frame: never accumulated.
      H.zone[i * 4 + 3] = h.live ? hazardProgress(h.born, phase) : 1;
      H.state[i * 2] = h.level;
      H.state[i * 2 + 1] = Math.max(0, h.flash);
    }
    H.update();
  }

  /** Bolts, zones and jamming all gone at once (a new run, the cards, the end of a wave or of the run). */
  private clearThreats(): void {
    for (const s of this.shots) s.active = false;
    for (const h of this.hazards) h.active = false;
    this.hazardField.reset();
    this.hazardLaid = false;
    this.hazardBars = HAZARD.waveEveryCycles[0];
    this.jamThread = 0;
    for (let v = 0; v < this.jamMask.length; v++) {
      if (this.jamMask[v] === 0) continue;
      this.jamMask[v] = 0;
      this.rings.setJammed(v, 0);
      this.audio.setJammed(v, 0);
    }
  }

  /**
   * Jammers: each one within range mutes, on every sounding orbit, the beat node whose spoke
   * points nearest to it (never one that stands where a resonance node does). A muted node
   * does not fire and sounds as a dead thud. A thin crimson thread shows who is doing it.
   */
  private updateJam(dt: number): void {
    const next = this.jamNext;
    next[0] = next[1] = next[2] = 0;
    this.jamThread -= dt;
    const thread = this.jamThread <= 0;
    for (const e of this.enemies.list) {
      if (!e.active || ENEMY_SPECS[e.kind].jam <= 0 || e.r > JAMMER.range) continue;
      for (let v = 0; v < this.voices.length; v++) {
        if (!this.voices[v].enabled) continue;
        const k = jamTarget(e.theta, this.yaw, this.voices[v].n, v === 0 ? this.resonanceCount : 0);
        if (k < 0) continue;
        next[v] |= 1 << k;
        if (thread && this.rings.nodeWorld(v, k, this.vC)) {
          this.fx.spawnArc({ from: e.pos, to: this.vC, arch: 0.18, color: COLORS.noise, duration: 0.3, opacity: 0.4, halfWidth: 0.018, jitter: 0.16 });
        }
      }
    }
    if (thread) this.jamThread = JAMMER.threadEverySec;
    for (let v = 0; v < next.length; v++) {
      if (next[v] === this.jamMask[v]) continue;
      this.jamMask[v] = next[v];
      this.rings.setJammed(v, next[v]);
      this.audio.setJammed(v, next[v]);
    }
  }

  /** A Jammer broke: the nodes it held ring free at once, each in its own orbit's colour. */
  private jamReleased(theta: number): void {
    this.updateJam(0);
    for (let v = 0; v < this.voices.length; v++) {
      if (!this.voices[v].enabled) continue;
      const k = jamTarget(theta, this.yaw, this.voices[v].n, v === 0 ? this.resonanceCount : 0);
      // Still held by another Jammer: it stays dark.
      if (k < 0 || ((this.jamMask[v] >> k) & 1) === 1) continue;
      this.rings.flashBeat(v, k, false);
      if (this.rings.nodeWorld(v, k, this.vC)) {
        this.fx.burst(this.vC, 6, RING_SPECS[v].primary, 0.7, 2.2, 0.85);
        this.fx.spawnShockwave({ position: this.vC, color: RING_SPECS[v].primary, startRadius: 0.1, endRadius: 0.6, worldWidth: 0.03, duration: 0.35, opacity: 0.4 });
      }
    }
    this.audio.sfxJamClear();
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
    this.strikeCore(spec.coreDamage);
  };

  /** The heart is struck — by an enemy, a noise bolt or a zone — and recoils. */
  private strikeCore(damage: number): void {
    // A shockwave throws back whatever is crowding it (and erases the bolts beside it). Sostenuto widens it and arms it.
    const G = BALANCE.guard;
    const reach = guardRadius(this.stats);
    this.spawnWave(
      {
        duration: G.durationSec,
        endRadius: reach,
        damage: guardDamage(this.stats),
        knockback: guardKnockback(this.stats),
        color: COLORS.pulse,
        scoreMult: 1,
        pierce: true,
        tick: false,
        shatter: 1,
        breakSec: 0,
        breakFactor: 1,
        parry: false,
        cancel: true,
        braced: false,
      },
      0.09,
      0.7,
      COLORS.noise,
    );
    if (this.stats.guardLevel > 0) {
      this.fx.spawnShockwave({ color: COLORS.pulse, startRadius: WAVE_START, endRadius: reach, worldWidth: 0.05, duration: G.durationSec + 0.12, delay: 0.05, opacity: 0.55, follow: true });
    }
    this.heart.hurt = 1;
    this.stage.addShake(0.2 + damage * 0.05);
    this.audio.sfxCoreHit();

    this.hp = Math.max(0, this.hp - damage);
    this.heart.health = this.hp / this.maxHp;
    useGameStore.setState((s) => ({ hp: this.hp, hurtId: s.hurtId + 1 }));
    if (this.hp <= 0) this.gameOver();
  }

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
    this.clearThreats();
    // The song follows the stage, and leans on its pedal while a boss is on the field.
    this.audio.setMusicStage(wave.stage, wave.boss !== null);
    // One redraw of the cards per stage (per five waves of the Encore).
    if (wave.waveInStage === 1) this.rerolls = 1;

    const perStage = STAGES.wavesPerStage;
    let banner: { id: number; text: string; sub: string };
    if (wave.encore) {
      if (wave.waveInStage === 1) this.enterStage(wave.stage);
      banner = {
        id: ++this.uiId,
        text: `ENCORE · WAVE ${index}`,
        sub: wave.boss !== null ? `${ENEMY_SPECS[wave.boss].name.toUpperCase()} RETURNS` : `${wave.spawns.length} NOISE${wave.intro ? ` · NEW ${wave.intro.toUpperCase()}` : ''}`,
      };
    } else if (wave.waveInStage === 1) {
      const nodes = this.enterStage(wave.stage);
      banner = { id: ++this.uiId, text: `STAGE ${wave.stage}`, sub: `RESONANCE NODE ×${nodes} · WAVE 1/${perStage}` };
    } else {
      banner = {
        id: ++this.uiId,
        text: `WAVE ${wave.waveInStage}/${perStage}`,
        sub: wave.boss !== null ? `STAGE ${wave.stage} · BOSS` : `STAGE ${wave.stage} · ${wave.spawns.length} NOISE${wave.intro ? ` · NEW ${wave.intro.toUpperCase()}` : ''}`,
      };
    }
    useGameStore.setState({ wave: index, banner, rerolls: this.rerolls });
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
    // The field is won: whatever was still in the air or on the floor goes with it.
    this.clearThreats();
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
    if (this.waveIndex === LAST_WAVE) {
      this.finalClear = true;
      this.clearTimer = 3.0;
      this.audio.sfxVictory();
      useGameStore.setState({ hp: this.hp, banner: { id: ++this.uiId, text: 'ALL STAGES CLEAR', sub: 'THE BEAT HOLDS' } });
    } else {
      this.clearTimer = 2.0;
      this.audio.sfxWaveClear();
      useGameStore.setState({
        hp: this.hp,
        banner: { id: ++this.uiId, text: wave.encore ? 'BOSS DOWN' : `STAGE ${wave.stage} CLEAR`, sub: `CORE RESTORED · ENCORE — CHOOSE ${BOSS.rewardPicks} CARDS` },
      });
    }
  }

  /** The final boss is down: the run ends in the player's favour, and the music keeps playing. */
  private victory(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'victory';
    this.clearOrbs();
    this.clearThreats();
    this.clearTimer = 0;
    this.nextWaveTimer = 0;
    this.clearKeys();
    this.audio.setMusicFocus(false);
    const prevBest = useGameStore.getState().best;
    // A Free run opens with whatever rhythm was asked for: it is not measured against the record.
    const best = this.freeRun ? prevBest : Math.max(prevBest, this.score);
    if (best > prevBest) saveBest(best);
    // Clearing the game opens Free mode, for good.
    saveCleared();
    this.scoreDirty = false;
    useGameStore.setState({ phase: 'victory', score: this.score, best, cleared: true, banner: null, callout: null, offers: [], boss: null, bossHp: 0, summary: this.summary() });
  }

  /** How the run went, for the result screen. */
  private summary(): RunSummary {
    return { super: this.counts.super, just: this.counts.just, good: this.counts.good, miss: this.counts.miss, cards: this.picked.slice() };
  }

  private enterCards(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'cards';
    this.clearOrbs();
    this.clearThreats();
    this.clearKeys();
    const offers = rollOffers(this.offerContext());
    if (offers.length === 0) {
      // Every card is at its cap (a long Encore): nothing to choose, so no intermission.
      this.phase = 'playing';
      this.bossKilled = false;
      this.nextWaveTimer = 1.5;
      return;
    }
    // Breaking a boss earns an encore: more than one of the three cards.
    this.picksLeft = Math.min(offers.length, this.bossKilled ? BOSS.rewardPicks : 1);
    this.bossKilled = false;
    // Slide the orbits up: the cards take the bottom of the screen and preview on the live scene.
    this.stage.setLift(CARD_VIEW_LIFT, this.reducedMotion);
    this.audio.setMusicFocus(false);
    useGameStore.setState({ phase: 'cards', offers, banner: null, callout: null, picksLeft: this.picksLeft, picksTotal: this.picksLeft, rerolls: this.rerolls });
  }

  private applyCard(card: CardDef): void {
    const s = this.stats;
    // One place changes a run for a card: stats, beats, unlocks, tempo and the heart's HP (sim/cards.ts).
    const build = this.build;
    build.voices = this.voices;
    build.stats = s;
    build.hp = this.hp;
    build.maxHp = this.maxHp;
    const rhythmChanged = applyCardToRun(build, card);
    this.hp = build.hp;
    this.maxHp = build.maxHp;
    this.heart.health = this.hp / this.maxHp;
    this.enemies.slowFactor = slowFactor(s);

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
    this.clearThreats();
    this.waveActive = false;
    this.clearTimer = 0;
    this.nextWaveTimer = 0;
    this.clearKeys();
    this.combo = 0;
    this.streak = 0;
    this.clearBosses();

    this.audio.setIntensity(0);
    this.audio.sfxGameOver();
    this.audio.fadeOutMusic(1.7);
    this.heart.hurt = 1;
    this.heart.health = 0;
    this.stage.addShake(0.5);
    this.fx.spawnShockwave({ color: COLORS.noise, startRadius: 0.5, endRadius: 9.5, worldWidth: 0.16, duration: 1.6, opacity: 0.8 });
    this.fx.spawnShockwave({ color: COLORS.noiseHot, startRadius: 0.4, endRadius: 7.0, worldWidth: 0.09, duration: 1.4, delay: 0.14, opacity: 0.6 });
    this.fx.burst(this.core, 70, COLORS.noise, 1.5, 6.0, 1.4);

    const prevBest = useGameStore.getState().best;
    const best = this.freeRun ? prevBest : Math.max(prevBest, this.score);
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
      summary: this.summary(),
    });
  }
}
