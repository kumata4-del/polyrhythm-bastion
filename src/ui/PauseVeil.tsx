import { useGameStore } from '../store';
import { gameRef } from './gameRef';

/** Pause freezes the audio clock, and with it every beat, comet and enemy. */
export function PauseVeil() {
  const paused = useGameStore((s) => s.paused);
  if (!paused) return null;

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
        <p className="hud-label text-ink-soft">Click · P · Esc to resume</p>
        <dl className="mt-4 grid grid-cols-[auto_auto] items-baseline gap-x-5 gap-y-2 text-left text-[12px] text-ink-soft/85">
          <dt className="hud-label text-ink-soft">WASD / Arrow keys</dt>
          <dd>コアと軌道を動かす</dd>
          <dt className="hud-label text-ink-soft">Wheel / Q · E / Drag</dt>
          <dd>軌道を回す</dd>
          <dt className="hud-label text-ink-soft">Click / Space</dt>
          <dd>拍パルス（共鳴ノードに合わせるとジャスト）</dd>
          <dt className="hud-label text-ink-soft">M</dt>
          <dd>ミュート</dd>
        </dl>
      </div>
    </div>
  );
}
