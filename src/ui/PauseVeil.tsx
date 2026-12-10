import { useGameStore } from '../store';
import { gameRef } from './gameRef';

/** Pause freezes the audio clock, and with it every beat, comet and enemy. */
export function PauseVeil() {
  const paused = useGameStore((s) => s.paused);
  const touch = useGameStore((s) => s.touch);
  const offset = useGameStore((s) => s.audioOffsetMs);
  if (!paused) return null;
  const nudge = 'pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full border border-ink/20 font-mono text-[15px] leading-none text-ink-soft transition-colors duration-200 hover:border-ink/60 hover:text-ink focus-visible:border-ink/60 focus-visible:text-ink focus-visible:outline-none';

  return (
    <div className="absolute inset-0 animate-veil-in bg-[rgba(5,7,22,0.72)]">
      <button
        type="button"
        autoFocus
        aria-label="再開"
        onClick={() => gameRef.current?.togglePause()}
        className="absolute inset-0 h-full w-full focus-visible:outline-none"
      />
      <div className="pointer-events-none relative flex h-full flex-col items-center justify-center gap-6 px-6 text-center">
        <h2 className="glow pl-[0.7em] font-display text-[clamp(18px,3vw,34px)] font-bold uppercase tracking-[0.7em] text-ink">Paused</h2>
        <p className="hud-label text-ink-soft">{touch ? 'Tap to resume' : 'Click · P · Esc to resume'}</p>
        <dl className="mt-4 grid grid-cols-[auto_auto] items-baseline gap-x-5 gap-y-2 text-left text-[12px] text-ink-soft/85">
          <dt className="hud-label text-ink-soft">{touch ? 'Left side · Drag' : 'WASD / Arrow keys'}</dt>
          <dd>コアと軌道を動かす</dd>
          <dt className="hud-label text-ink-soft">{touch ? 'Right side · Drag' : 'Wheel / Q · E / Drag'}</dt>
          <dd>軌道を回す</dd>
          <dt className="hud-label text-ink-soft">{touch ? 'Tap' : 'Click / Space'}</dt>
          <dd>拍パルス（共鳴ノードに合わせるとジャスト）</dd>
          {!touch && (
            <>
              <dt className="hud-label text-ink-soft">M</dt>
              <dd>ミュート</dd>
            </>
          )}
        </dl>
        {/* The one setting: how late the sound reaches the player's ears. */}
        <div className="mt-3 flex flex-col items-center gap-2">
          <div className="flex items-center gap-3">
            <span className="hud-label text-ink-soft">Audio offset</span>
            <button type="button" aria-label="オーディオオフセットを 10ms 減らす" disabled={offset <= -100} onClick={() => gameRef.current?.nudgeAudioOffset(-1)} className={nudge}>
              −
            </button>
            <output aria-live="polite" className="w-[5.2em] font-mono text-[13px] tabular-nums text-ink">
              {offset > 0 ? '+' : ''}
              {offset} ms
            </output>
            <button type="button" aria-label="オーディオオフセットを 10ms 増やす" disabled={offset >= 100} onClick={() => gameRef.current?.nudgeAudioOffset(1)} className={nudge}>
              +
            </button>
          </div>
          <p className="text-[11px] text-ink-soft/70">音が遅れて届く環境（Bluetooth など）で、押しても LATE が続くときは + に</p>
        </div>
      </div>
    </div>
  );
}
