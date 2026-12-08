import { PRESETS } from '../game/config';
import { useGameStore } from '../store';
import { gameRef } from './gameRef';

const TONES = ['text-voice-a', 'text-voice-b', 'text-voice-c'] as const;

/**
 * First-run overlay. The whole screen is one button: the click both unlocks
 * WebAudio and starts the run, and the overlay dissolves into the live scene.
 */
export function TitleOverlay() {
  const phase = useGameStore((s) => s.phase);
  const best = useGameStore((s) => s.best);
  const audioOk = useGameStore((s) => s.audioOk);
  // The opening rhythm: the motif under the title shows the one that is chosen.
  const preset = useGameStore((s) => s.preset);
  const beats = (PRESETS[preset] ?? PRESETS[0]).beats;
  const open = phase === 'title';

  return (
    <div
      aria-hidden={!open}
      className={`absolute inset-0 bg-[linear-gradient(180deg,rgba(5,8,24,0.78)_0%,rgba(5,8,24,0.1)_38%,rgba(5,8,24,0.08)_58%,rgba(5,8,24,0.82)_100%)] transition-[opacity,visibility] duration-700 ${
        open ? 'visible opacity-100' : 'invisible opacity-0'
      }`}
    >
      <button
        type="button"
        autoFocus
        disabled={!open}
        aria-label="Click to start audio and play"
        onClick={() => gameRef.current?.startRun()}
        className="absolute inset-0 h-full w-full focus-visible:outline-none"
      />

      <div className="pointer-events-none relative flex h-full flex-col items-center justify-between px-6 py-[max(7vh,2.5rem)] text-center">
        <div className="flex flex-col items-center">
          <p className="hud-label animate-rise-in text-ink-soft">3D Music Orbit Defense · Roguelike</p>
          <h1 className="mt-6 animate-rise-in font-display font-bold uppercase leading-[1.15] text-ink [animation-delay:120ms]">
            <span className="glow block pl-[0.42em] text-[clamp(20px,4.4vw,54px)] tracking-[0.42em]">Polyrhythm</span>
            <span className="glow-strong block pl-[0.7em] text-[clamp(20px,4.4vw,54px)] tracking-[0.7em] text-unison">Bastion</span>
          </h1>
          <div className="mt-8 flex animate-rise-in flex-col items-center gap-[11px] [animation-delay:260ms]" aria-hidden="true">
            {beats.map((n, v) => (
              <div key={v} className={`relative flex w-52 justify-between ${TONES[v]} before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-current before:opacity-25`}>
                {Array.from({ length: n + 1 }, (_, i) => (
                  <span key={i} className={`relative h-[5px] w-[5px] rounded-full bg-current shadow-[0_0_8px_currentColor] ${i === n ? 'invisible' : ''}`} />
                ))}
              </div>
            ))}
          </div>
          <div role="radiogroup" aria-label="開始時のリズム" className="pointer-events-auto mt-5 flex animate-rise-in flex-wrap items-center justify-center gap-x-2 [animation-delay:340ms]">
            {PRESETS.map((p, i) => (
              <button
                key={p.name}
                type="button"
                role="radio"
                aria-checked={i === preset}
                disabled={!open}
                onClick={(e) => {
                  // The screen behind is one big start button: choosing a rhythm must not start the run.
                  e.stopPropagation();
                  gameRef.current?.setPreset(i);
                }}
                className={`hud-label flex min-h-9 items-baseline gap-[0.7em] px-3 transition-colors duration-200 hover:text-ink focus-visible:text-ink focus-visible:underline focus-visible:underline-offset-4 focus-visible:outline-none ${
                  i === preset ? 'glow text-unison' : 'text-ink-dim'
                }`}
              >
                <span className="font-mono text-[11px] tracking-[0.08em] tabular-nums">
                  {p.beats[0]} : {p.beats[1]}
                </span>
                {p.name}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col items-center gap-7">
          {audioOk ? (
            <p className="glow animate-cta pl-[0.5em] font-display text-[clamp(11px,1.5vw,15px)] font-bold uppercase tracking-[0.5em] text-ink">
              Click to start audio &amp; play
            </p>
          ) : (
            <p className="text-sm text-noise">この環境では WebAudio が利用できないため、開始できません。</p>
          )}
          <dl className="grid grid-cols-[auto_auto] items-baseline gap-x-5 gap-y-2 text-left text-[12px] text-ink-soft/85">
            <dt className="hud-label text-ink-soft">WASD / Arrow keys</dt>
            <dd>コアと軌道を動かし、襲来方向から距離を取る</dd>
            <dt className="hud-label text-ink-soft">Wheel / Q · E / Drag</dt>
            <dd>軌道を回し、ノードを敵の群れへ向ける</dd>
            <dt className="hud-label text-ink-soft">Click / Space</dt>
            <dd>白金の共鳴ノードに合わせて拍パルス — JUST ほど波が大きく、続けると倍率 ×2.0 まで</dd>
          </dl>
          {best > 0 && (
            <p className="hud-label">
              Best <span className="ml-2 font-mono text-[12px] tracking-[0.1em] text-ink-soft">{String(best).padStart(6, '0')}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
