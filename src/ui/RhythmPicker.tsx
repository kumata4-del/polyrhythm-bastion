import type { MouseEvent } from 'react';
import { FREE_PRESET, MAX_BEATS, PRESETS } from '../game/config';
import { useGameStore } from '../store';
import { gameRef } from './gameRef';

const TONES = ['text-voice-a', 'text-voice-b', 'text-voice-c'] as const;
const NAMES = ['A', 'B', 'C'] as const;

const CHOICE =
  'hud-label flex min-h-9 items-baseline gap-[0.7em] px-3 transition-colors duration-200 hover:text-ink focus-visible:text-ink focus-visible:underline focus-visible:underline-offset-4 focus-visible:outline-none';
const STEP =
  'flex h-9 w-9 items-center justify-center rounded-full font-mono text-[15px] leading-none text-ink-soft transition-colors duration-200 hover:text-ink focus-visible:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink/50 disabled:opacity-25 disabled:hover:text-ink-soft';

/**
 * The opening rhythm of the next run, as small text: the three presets and, once the game has been
 * cleared, `Free` — every orbit's beats (1–9) set by hand, orbits B and C on or off (their count
 * stepped down to `–`). Orbit A always sounds: it carries the resonance nodes.
 *
 * It sits on screens that are themselves one big button (the title) or that listen for Enter
 * (the result screens), so the root is marked `data-rhythm-picker` and its clicks go no further.
 */
export function RhythmPicker({ disabled = false, label, className = '' }: { disabled?: boolean; label?: string; className?: string }) {
  const preset = useGameStore((s) => s.preset);
  const cleared = useGameStore((s) => s.cleared);
  const freeBeats = useGameStore((s) => s.freeBeats);
  const free = cleared && preset === FREE_PRESET;

  const choose = (index: number) => (e: MouseEvent) => {
    e.stopPropagation();
    gameRef.current?.setPreset(index);
  };
  const nudge = (voice: number, steps: number) => (e: MouseEvent) => {
    e.stopPropagation();
    gameRef.current?.nudgeFreeBeats(voice, steps);
  };

  return (
    <div data-rhythm-picker className={`pointer-events-auto flex flex-col items-center ${className}`}>
      {label && <p className="hud-label mb-1">{label}</p>}
      <div role="radiogroup" aria-label="開始時のリズム" className="flex flex-wrap items-center justify-center gap-x-2">
        {PRESETS.map((p, i) => (
          <button key={p.name} type="button" role="radio" aria-checked={i === preset} disabled={disabled} onClick={choose(i)} className={`${CHOICE} ${i === preset ? 'glow text-unison' : 'text-ink-dim'}`}>
            <span className="font-mono text-[11px] tracking-[0.08em] tabular-nums">
              {p.beats[0]} : {p.beats[1]}
            </span>
            {p.name}
          </button>
        ))}
        {cleared && (
          <button type="button" role="radio" aria-checked={free} disabled={disabled} onClick={choose(FREE_PRESET)} className={`${CHOICE} ${free ? 'glow text-unison' : 'text-ink-dim'}`}>
            Free
          </button>
        )}
      </div>
      {free && (
        <div role="group" aria-label="Free: 軌道ごとの拍数" className="mt-1 flex flex-wrap items-center justify-center gap-x-4">
          {freeBeats.map((n, v) => {
            const min = v === 0 ? 1 : 0;
            return (
              <div key={v} className="flex items-center">
                <span className={`hud-label mr-1 ${TONES[v]}`}>{NAMES[v]}</span>
                <button type="button" aria-label={`軌道${NAMES[v]}の拍を減らす`} disabled={disabled || n <= min} onClick={nudge(v, -1)} className={STEP}>
                  −
                </button>
                <span
                  aria-live="polite"
                  aria-label={n > 0 ? `軌道${NAMES[v]} ${n}拍` : `軌道${NAMES[v]} オフ`}
                  className={`w-[1.5em] text-center font-mono text-[14px] tabular-nums ${n > 0 ? `glow ${TONES[v]}` : 'text-ink-dim'}`}
                >
                  {n > 0 ? n : '–'}
                </span>
                <button type="button" aria-label={`軌道${NAMES[v]}の拍を増やす`} disabled={disabled || n >= MAX_BEATS} onClick={nudge(v, 1)} className={STEP}>
                  +
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
