import { useEffect, useRef, useState } from 'react';
import { beatBus } from '../game/bus';
import { BALANCE, STAGES, TOUCH } from '../game/config';
import { LAST_WAVE, stageOf, waveInStage } from '../game/sim/waves';
import { useGameStore } from '../store';
import { gameRef } from './gameRef';

const VOICE_TEXT = ['text-voice-a', 'text-voice-b', 'text-voice-c'] as const;
const VOICE_NAMES = ['A', 'B', 'C'] as const;

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Stage / wave, core integrity and score. Text and light only — no panel behind it.
 * `compact`: on a short screen the cards reach up to where the score sits, so it steps aside for them.
 */
function Vitals({ compact }: { compact: boolean }) {
  const wave = useGameStore((s) => s.wave);
  const hp = useGameStore((s) => s.hp);
  const maxHp = useGameStore((s) => s.maxHp);
  const score = useGameStore((s) => s.score);
  // Sostenuto card hovered: the pips it would give back blink, and the ones it would add appear.
  const healPreview = useGameStore((s) => s.healPreview);
  const maxHpPreview = useGameStore((s) => s.maxHpPreview);
  // Past the last stage the run is counted in waves alone.
  const encore = wave > LAST_WAVE;

  return (
    <div className="absolute left-[max(1.5rem,env(safe-area-inset-left))] top-[max(1.25rem,env(safe-area-inset-top))] flex flex-col gap-3.5 short:top-[max(0.75rem,env(safe-area-inset-top))] short:origin-top-left short:scale-[0.76]">
      <div>
        <div className="hud-label">{encore ? 'Encore · Wave' : `Stage ${stageOf(wave)} · Wave`}</div>
        <div
          className="glow mt-1 flex items-baseline gap-1.5 font-mono font-light leading-none tabular-nums"
          aria-label={encore ? `アンコール、ウェーブ ${wave}` : `ステージ ${stageOf(wave)}、ウェーブ ${waveInStage(wave)} / ${STAGES.wavesPerStage}`}
        >
          <span className="text-[40px] text-ink">{encore ? wave : waveInStage(wave)}</span>
          {!encore && <span className="text-lg text-ink-dim">/{STAGES.wavesPerStage}</span>}
        </div>
      </div>

      <div>
        <div className="hud-label">Core</div>
        <div
          className="mt-2.5 flex max-w-[min(70vw,330px)] flex-wrap gap-[9px] pl-[3px]"
          role="meter"
          aria-label="コアHP"
          aria-valuemin={0}
          aria-valuemax={maxHp}
          aria-valuenow={hp}
        >
          {Array.from({ length: maxHp + maxHpPreview }, (_, i) =>
            i < hp ? (
              <span key={`on-${i}`} className="h-[9px] w-[9px] rotate-45 bg-unison shadow-[0_0_10px_var(--color-gold)]" />
            ) : i < hp + healPreview ? (
              <span key={`mend-${i}`} className="h-[9px] w-[9px] rotate-45 animate-pip-mend border border-unison/70" />
            ) : i >= maxHp ? (
              <span key={`new-${i}`} className="h-[9px] w-[9px] rotate-45 animate-pip-mend border border-ink-dim/60" />
            ) : (
              <span key={`off-${i}`} className="h-[9px] w-[9px] rotate-45 animate-pip-lost border border-ink-dim/45" />
            ),
          )}
        </div>
      </div>

      <div className={compact ? 'short:hidden' : ''}>
        <div className="hud-label">Score</div>
        <div className="glow mt-1 font-mono text-lg leading-none tabular-nums text-ink-soft">
          {String(score).padStart(6, '0')}
        </div>
      </div>
    </div>
  );
}

/** Current polyrhythm as a ratio. Each numeral flares when its orbit strikes. */
function Ratio() {
  const voices = useGameStore((s) => s.voices);
  const digits = useRef<(HTMLSpanElement | null)[]>([null, null, null]);

  useEffect(
    () =>
      beatBus.on((voice, coincident) => {
        const el = digits.current[voice];
        if (!el || reducedMotion()) return;
        el.animate(
          [
            { transform: `scale(${coincident ? 1.5 : 1.32})`, filter: 'brightness(1.9)' },
            { transform: 'scale(1)', filter: 'brightness(1)' },
          ],
          { duration: coincident ? 360 : 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        );
      }),
    [],
  );

  return (
    <div
      className="flex items-start gap-5"
      aria-label={`拍数比 ${voices.map((v) => (v.enabled ? v.n : '未解放')).join(' 対 ')}`}
    >
      {voices.map((v, i) => (
        <div key={i} className="flex items-start gap-5">
          {i > 0 && <span className="font-mono text-2xl font-light leading-9 text-ink-dim/60">:</span>}
          <div className="flex w-7 flex-col items-center">
            <span
              ref={(el) => {
                digits.current[i] = el;
              }}
              className={`font-mono text-[30px] font-light leading-9 tabular-nums ${
                v.enabled ? `${VOICE_TEXT[i]} glow` : 'text-ink-dim/45'
              }`}
            >
              {v.enabled ? v.n : '–'}
            </span>
            <span className={`hud-label mt-1 pl-[0.34em] ${v.enabled ? '' : 'opacity-40'}`}>{VOICE_NAMES[i]}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The pulse multiplier: `PULSE ×1.6` over ten quiet segments (×1.1 … ×2.0), above the
 * ratio. JUST lights one, GOOD holds, MISS lets three go.
 */
function PulseGauge() {
  const mult = useGameStore((s) => s.pulseMult);
  const steps = BALANCE.combo.steps;
  const lit = Math.round((mult - 1) / BALANCE.combo.step);
  const full = lit >= steps;
  return (
    <div className="relative flex flex-col items-center gap-2">
      <div className="flex flex-col items-center gap-2" role="meter" aria-label="パルス倍率" aria-valuemin={1} aria-valuemax={1 + steps * BALANCE.combo.step} aria-valuenow={mult} aria-valuetext={`${mult.toFixed(1)}倍`}>
        <div className="flex items-baseline gap-[0.7em]">
          <span className={`hud-label pl-[0.34em] transition-colors duration-300 ${full ? 'glow text-unison' : ''}`}>Pulse</span>
          <span
            key={lit}
            className={`font-mono text-[15px] leading-none tabular-nums ${lit > 0 ? 'glow origin-left animate-streak text-unison' : 'text-ink-dim/70'}`}
          >
            ×{mult.toFixed(1)}
          </span>
        </div>
        <div className="flex gap-[3px]">
          {Array.from({ length: steps }, (_, i) =>
            i < lit ? (
              <span key={`on-${i}`} className="h-[3px] w-[9px] animate-res-on bg-unison shadow-[0_0_8px_var(--color-gold)]" />
            ) : (
              <span key={`off-${i}`} className="h-[3px] w-[9px] animate-res-off bg-ink-dim/30" />
            ),
          )}
        </div>
      </div>
      <Streak />
    </div>
  );
}

/** JUSTs in a row, beside the multiplier: GOOD keeps the count, MISS clears it. */
function Streak() {
  const streak = useGameStore((s) => s.streak);
  const best = useGameStore((s) => s.bestStreak);
  return (
    <dl className="flex items-end gap-4 whitespace-nowrap sm:absolute sm:bottom-[-3px] sm:left-full sm:ml-6" aria-label={`連続JUST ${streak}、最大記録 ${best}`}>
      <div className="flex items-baseline gap-2">
        <dt className="hud-label">Streak</dt>
        <dd
          key={streak}
          className={`font-mono text-[15px] leading-none tabular-nums ${streak > 0 ? 'glow origin-left animate-streak text-unison' : 'text-ink-dim/70'}`}
        >
          {streak}
        </dd>
      </div>
      <div className="flex items-baseline gap-2">
        <dt className="hud-label">Best</dt>
        <dd className="font-mono text-[15px] leading-none tabular-nums text-ink-soft/80">{best}</dd>
      </div>
    </dl>
  );
}

function IconButton({ label, pressed, onClick, children }: { label: string; pressed: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={(e) => {
        onClick();
        // Pointer clicks must not leave focus here, or Space would re-trigger the button.
        if (e.detail > 0) e.currentTarget.blur();
      }}
      className="pointer-events-auto grid h-10 w-10 place-items-center rounded-full text-ink-soft/70 transition-colors duration-150 hover:text-ink"
    >
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

function Controls() {
  const muted = useGameStore((s) => s.muted);
  const paused = useGameStore((s) => s.paused);
  return (
    <div className="absolute bottom-[max(1.1rem,env(safe-area-inset-bottom))] right-[max(1.1rem,env(safe-area-inset-right))] flex gap-1">
      <IconButton label={muted ? 'ミュート解除 (M)' : 'ミュート (M)'} pressed={muted} onClick={() => gameRef.current?.toggleMute()}>
        <path d="M3.5 7.8h2.6L10 4.6v10.8L6.1 12.2H3.5z" />
        {muted ? <path d="M13 7.6l4 4.8M17 7.6l-4 4.8" /> : <path d="M13 7.4a3.6 3.6 0 010 5.2M15.2 5.4a6.4 6.4 0 010 9.2" />}
      </IconButton>
      <IconButton label={paused ? '再開 (P)' : '一時停止 (P)'} pressed={paused} onClick={() => gameRef.current?.togglePause()}>
        {paused ? <path d="M7 4.8l8 5.2-8 5.2z" /> : <path d="M7.2 5v10M12.8 5v10" />}
      </IconButton>
    </div>
  );
}

/** Wave announcements, centred high so they never cover the core. */
function Banner() {
  const banner = useGameStore((s) => s.banner);
  if (!banner) return null;
  return (
    <div key={banner.id} className="absolute inset-x-0 top-[17%] flex animate-banner flex-col items-center gap-3 pl-[0.5em] text-center">
      <div className="glow-strong font-display text-[clamp(15px,2.3vw,26px)] font-bold text-unison">{banner.text}</div>
      {banner.sub && <div className="font-mono text-[10px] tracking-[0.3em] text-ink-soft/80">{banner.sub}</div>}
    </div>
  );
}

/**
 * Timing verdict for the manual pulse, pinned just above the heart, with what it
 * left the pulse multiplier at (JUST raises it, GOOD holds it, MISS costs 0.3).
 */
function Callout() {
  const callout = useGameStore((s) => s.callout);
  if (!callout) return null;
  const tone =
    callout.kind === 'super'
      ? 'animate-callout text-[clamp(17px,2.5vw,30px)] font-bold text-unison'
      : callout.kind === 'just'
        ? 'animate-callout text-[clamp(14px,1.9vw,22px)] font-bold text-unison'
        : callout.kind === 'good'
          ? 'animate-callout-good text-[clamp(12px,1.4vw,15px)] font-bold text-pulse'
          : 'animate-callout-good text-[clamp(10px,1.1vw,12px)] text-ink-soft/80';
  return (
    <div
      key={callout.id}
      role="status"
      className={`glow-contrast absolute left-[var(--core-x,50%)] top-[var(--core-y,45%)] flex items-baseline gap-[0.7em] whitespace-nowrap pl-[0.4em] font-display tracking-[0.4em] ${tone}`}
    >
      <span>{callout.text}</span>
      {callout.tail && <span className="font-mono text-[0.92em] font-normal tracking-[0.06em] tabular-nums">{callout.tail}</span>}
      {callout.timing && <span className="text-[0.72em] font-normal tracking-[0.24em] opacity-70">{callout.timing}</span>}
    </div>
  );
}

/** The boss's own HP line, top centre. A thin stroke of the noise colour, no frame. */
function BossBar() {
  const boss = useGameStore((s) => s.boss);
  const hp = useGameStore((s) => s.bossHp);
  if (!boss) return null;
  return (
    <div className="absolute inset-x-0 top-[max(4.9rem,env(safe-area-inset-top))] flex flex-col items-center gap-2 sm:top-[max(1.3rem,env(safe-area-inset-top))]">
      <div className="flex items-baseline gap-4">
        <span className="hud-label glow pl-[0.34em] text-noise">{boss}</span>
        <span className="font-mono text-[11px] leading-none tabular-nums text-ink-soft/80">{hp}%</span>
      </div>
      <div
        className="h-[3px] w-[min(46vw,440px)] origin-center animate-boss-in bg-ink-dim/25"
        role="meter"
        aria-label={`${boss} のHP`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={hp}
      >
        <div
          className="h-full bg-noise shadow-[0_0_12px_var(--color-noise)] transition-[width] duration-200 ease-out"
          style={{ width: `${hp}%` }}
        />
      </div>
    </div>
  );
}

const HINT_MS = 8000;

/**
 * One quiet line on the very first run: what the converging ring is for.
 * Stays mounted (hidden) afterwards, so coming back from the cards cannot replay it.
 */
function Hint({ live }: { live: boolean }) {
  const id = useGameStore((s) => s.hintId);
  const touch = useGameStore((s) => s.touch);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!id) return;
    setShown(true);
    const timer = window.setTimeout(() => setShown(false), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  if (!id) return null;
  return (
    <p
      className={`glow-contrast absolute inset-x-0 bottom-[calc(max(1.5rem,env(safe-area-inset-bottom))+7.4rem)] px-6 text-center short:bottom-[calc(max(0.6rem,env(safe-area-inset-bottom))+5.4rem)] text-[12px] leading-relaxed tracking-[0.08em] text-ink-soft transition-opacity duration-700 ${
        shown && live ? 'opacity-100 delay-700' : 'opacity-0'
      }`}
      aria-hidden={!(shown && live)}
    >
      白金のリングがコアの輪に重なる瞬間に{' '}
      {touch ? (
        <span className="font-mono text-ink">Tap</span>
      ) : (
        <>
          <span className="font-mono text-ink">Click</span> / <span className="font-mono text-ink">Space</span>
        </>
      )}{' '}
      で拍パルス
    </p>
  );
}

const GUIDE: readonly (readonly [string, string])[] = [
  ['WASD', '移動'],
  ['Wheel · Q/E', '回転'],
  ['Click · Space', '拍パルス'],
];
/** The same three, for thumbs: the left of the screen steers, the right turns, a tap anywhere is the pulse. */
const TOUCH_GUIDE: readonly (readonly [string, string])[] = [
  ['Left · Drag', '移動'],
  ['Right · Drag', '回転'],
  ['Tap', '拍パルス'],
];

/** The three controls, as small as a map legend. */
function Guide({ hidden }: { hidden: boolean }) {
  const touch = useGameStore((s) => s.touch);
  return (
    <dl
      aria-label="操作"
      className={`absolute right-[max(1rem,env(safe-area-inset-right))] top-[max(1.25rem,env(safe-area-inset-top))] grid grid-cols-[auto_auto] items-baseline gap-x-2.5 gap-y-[7px] text-[10px] leading-none transition-opacity duration-300 sm:bottom-[max(1.5rem,env(safe-area-inset-bottom))] sm:left-[max(1.5rem,env(safe-area-inset-left))] sm:right-auto sm:top-auto ${
        hidden ? 'opacity-0' : 'opacity-100'
      }`}
    >
      {(touch ? TOUCH_GUIDE : GUIDE).map(([keys, action]) => (
        <div key={keys} className="contents">
          <dt className="font-mono tracking-[0.04em] text-ink-soft">{keys}</dt>
          <dd className="text-ink-dim">{action}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The touch stick: a thin ring where the thumb landed and a point of light under the thumb, there only
 * while the thumb is down. The game moves both through CSS variables; React never re-renders for it.
 */
function TouchStick() {
  const size = TOUCH.stickRadius * 2;
  return (
    <div aria-hidden="true" className="absolute left-0 top-0 opacity-[var(--stick-on,0)] transition-opacity duration-150">
      <span
        style={{ width: size, height: size }}
        className="absolute left-[var(--stick-x,0px)] top-[var(--stick-y,0px)] -translate-x-1/2 -translate-y-1/2 rounded-full border border-ink/25"
      />
      <span className="absolute left-[var(--knob-x,0px)] top-[var(--knob-y,0px)] h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-soft/85 shadow-[0_0_12px_var(--color-ink-soft)]" />
    </div>
  );
}

export function Hud() {
  const phase = useGameStore((s) => s.phase);
  const live = phase !== 'title';
  return (
    <div
      className={`pointer-events-none absolute inset-0 transition-opacity duration-700 ${live ? 'opacity-100 delay-500' : 'opacity-0'}`}
      aria-hidden={!live}
    >
      <Vitals compact={phase === 'cards'} />
      {/* The rhythm cluster: how in-sync the player is, over what the orbits are playing. */}
      <div
        className={`absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-1/2 flex -translate-x-1/2 flex-col items-center gap-4 transition-opacity duration-300 short:bottom-[max(0.6rem,env(safe-area-inset-bottom))] short:origin-bottom short:scale-[0.7] ${
          phase === 'cards' ? 'opacity-0' : 'opacity-100'
        }`}
      >
        <PulseGauge />
        <Ratio />
      </div>
      <Guide hidden={phase !== 'playing'} />
      {live && <Controls />}
      {phase === 'playing' && <TouchStick />}
      {phase === 'playing' && <BossBar />}
      <Hint live={phase === 'playing'} />
      {phase === 'playing' && <Banner />}
      {phase === 'playing' && <Callout />}
    </div>
  );
}
