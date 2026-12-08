import { useEffect, useState } from 'react';
import { stageOf, waveInStage } from '../game/sim/waves';
import { useGameStore } from '../store';
import { gameRef } from './gameRef';

/** How long the collapse (or the last chord) plays before the overlay and its input arrive. */
const REVEAL_MS = 1100;

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <dt className="hud-label">{label}</dt>
      <dd className={`glow font-mono text-[26px] font-light leading-none tabular-nums ${highlight ? 'text-unison' : 'text-ink'}`}>{value}</dd>
    </div>
  );
}

/** The end of a run, either way: the heart fell silent, or every stage was cleared. */
export function GameOverOverlay() {
  const phase = useGameStore((s) => s.phase);
  const wave = useGameStore((s) => s.wave);
  const score = useGameStore((s) => s.score);
  const best = useGameStore((s) => s.best);
  const bestStreak = useGameStore((s) => s.bestStreak);
  const won = phase === 'victory';
  const open = phase === 'gameover' || won;
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) {
      setReady(false);
      return;
    }
    const id = window.setTimeout(() => setReady(true), REVEAL_MS);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!ready) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Enter' || e.code === 'KeyR' || e.code === 'Space') {
        e.preventDefault();
        gameRef.current?.startRun();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready]);

  if (!open || !ready) return null;
  const newBest = score > 0 && score >= best;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={won ? 'ゲームクリア' : 'ゲームオーバー'}
      className={`absolute inset-0 flex animate-veil-in flex-col items-center justify-center gap-10 px-6 text-center ${
        won
          ? 'bg-[radial-gradient(ellipse_at_50%_45%,rgba(8,10,30,0.35)_0%,rgba(5,6,20,0.86)_80%)]'
          : 'bg-[radial-gradient(ellipse_at_50%_45%,rgba(20,4,14,0.55)_0%,rgba(5,6,20,0.9)_80%)]'
      }`}
    >
      <div className="flex flex-col items-center gap-4">
        <p className={`hud-label animate-rise-in ${won ? 'text-unison' : 'text-noise'}`}>{won ? 'All stages clear' : 'The noise broke through'}</p>
        <h2
          className={`glow-strong animate-rise-in pl-[0.6em] font-display text-[clamp(26px,6vw,72px)] font-bold uppercase leading-none tracking-[0.6em] [animation-delay:100ms] ${
            won ? 'text-unison' : 'text-ink'
          }`}
        >
          {won ? 'Unison' : 'Silence'}
        </h2>
        <p className="animate-rise-in text-[13px] text-ink-soft [animation-delay:180ms]">
          {won ? '全ての不協和は解けた。拍の心臓は鳴り続ける。' : '拍の心臓は止まった。'}
        </p>
      </div>

      <dl className="flex animate-rise-in items-start gap-[clamp(1.75rem,6vw,4rem)] [animation-delay:260ms]">
        {won ? (
          <Stat label="Best streak" value={String(bestStreak)} />
        ) : (
          <Stat label="Stage · Wave" value={`${stageOf(wave)}-${waveInStage(wave)}`} />
        )}
        <Stat label="Score" value={String(score).padStart(6, '0')} highlight={newBest} />
        <Stat label={newBest ? 'New best' : 'Best'} value={String(best).padStart(6, '0')} highlight={newBest} />
      </dl>

      <div className="flex animate-rise-in flex-col items-center gap-4 [animation-delay:360ms]">
        <button
          type="button"
          autoFocus
          onClick={() => gameRef.current?.startRun()}
          className="glow rounded-full border border-unison/60 py-3.5 pl-[calc(2.75rem+0.5em)] pr-11 font-display text-[12px] font-bold uppercase tracking-[0.5em] text-unison transition-[background-color,box-shadow,border-color] duration-200 hover:border-unison hover:bg-unison/10 hover:shadow-[0_0_36px_-8px_var(--color-gold)]"
        >
          {won ? 'Play again' : 'Retry'}
        </button>
        <p className="hud-label">Enter · R</p>
      </div>
    </div>
  );
}
