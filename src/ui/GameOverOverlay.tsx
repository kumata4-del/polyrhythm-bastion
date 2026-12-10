import { useEffect, useState } from 'react';
import { ratioText, type CardDef } from '../game/sim/cards';
import { LAST_WAVE, stageOf, waveInStage } from '../game/sim/waves';
import { useGameStore } from '../store';
import { CardGlyph } from './CardGlyph';
import { gameRef } from './gameRef';
import { RhythmPicker } from './RhythmPicker';

const VOICE_TONE = ['text-voice-a', 'text-voice-b', 'text-voice-c'] as const;

function tone(card: CardDef): string {
  return card.voice !== undefined ? VOICE_TONE[card.voice] : 'text-gold';
}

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

/** A smaller figure under the main three: how the run was played. */
function Note({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <dt className="hud-label">{label}</dt>
      <dd className="font-mono text-[15px] font-light leading-none tabular-nums text-ink-soft">{value}</dd>
    </div>
  );
}

/** The end of a run, either way: the heart fell silent, or every stage was cleared. */
export function GameOverOverlay() {
  const phase = useGameStore((s) => s.phase);
  const touch = useGameStore((s) => s.touch);
  const wave = useGameStore((s) => s.wave);
  const score = useGameStore((s) => s.score);
  const best = useGameStore((s) => s.best);
  const bestStreak = useGameStore((s) => s.bestStreak);
  const voices = useGameStore((s) => s.voices);
  const summary = useGameStore((s) => s.summary);
  const freeRun = useGameStore((s) => s.freeRun);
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
      // Enter or Space on the rhythm choices below presses that choice, nothing more.
      if ((e.code === 'Enter' || e.code === 'Space') && e.target instanceof Element && e.target.closest('[data-rhythm-picker]')) return;
      // After the last stage, Enter carries the run on into the Encore; R starts over.
      if (won && e.code === 'Enter') {
        e.preventDefault();
        gameRef.current?.continueEncore();
      } else if (e.code === 'Enter' || e.code === 'KeyR' || (!won && e.code === 'Space')) {
        e.preventDefault();
        gameRef.current?.startRun();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ready, won]);

  if (!open || !ready) return null;
  // A Free run is off the record.
  const newBest = !freeRun && score > 0 && score >= best;
  const pulses = summary ? summary.super + summary.just + summary.good + summary.miss : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={won ? 'ゲームクリア' : 'ゲームオーバー'}
      className={`absolute inset-0 flex animate-veil-in touch-pan-y overflow-y-auto px-6 text-center ${
        won
          ? 'bg-[radial-gradient(ellipse_at_50%_45%,rgba(8,10,30,0.35)_0%,rgba(5,6,20,0.86)_80%)]'
          : 'bg-[radial-gradient(ellipse_at_50%_45%,rgba(20,4,14,0.55)_0%,rgba(5,6,20,0.9)_80%)]'
      }`}
    >
      {/* Centred while it fits; on a screen too short for it (a phone held sideways) it starts at the top and scrolls. */}
      <div className="m-auto flex flex-col items-center gap-[clamp(1.5rem,4.5vh,2.5rem)] py-5 short:gap-3 short:py-3">
        <div className="flex flex-col items-center gap-4 short:gap-2">
          <p className={`hud-label animate-rise-in ${won ? 'text-unison' : 'text-noise'}`}>{won ? 'All stages clear' : 'The noise broke through'}
            {freeRun ? ' · Free' : ''}
          </p>
          <h2
            className={`glow-strong animate-rise-in pl-[0.6em] font-display text-[clamp(26px,6vw,72px)] font-bold uppercase leading-none tracking-[0.6em] [animation-delay:100ms] short:text-[26px] ${
              won ? 'text-unison' : 'text-ink'
            }`}
          >
            {won ? 'Unison' : 'Silence'}
          </h2>
          <p className="animate-rise-in text-[13px] text-ink-soft [animation-delay:180ms] short:hidden">
            {won ? '全ての不協和は解けた。拍の心臓は鳴り続ける。' : '拍の心臓は止まった。'}
          </p>
        </div>

        <dl className="flex animate-rise-in items-start gap-[clamp(1.75rem,6vw,4rem)] [animation-delay:260ms]">
          {won ? (
            <Stat label="Best streak" value={String(bestStreak)} />
          ) : (
            <Stat label={wave > LAST_WAVE ? 'Encore · Wave' : 'Stage · Wave'} value={wave > LAST_WAVE ? String(wave) : `${stageOf(wave)}-${waveInStage(wave)}`} />
          )}
          <Stat label="Score" value={String(score).padStart(6, '0')} highlight={newBest} />
          <Stat label={newBest ? 'New best' : 'Best'} value={String(best).padStart(6, '0')} highlight={newBest} />
        </dl>

        {summary && (
          <div className="flex animate-rise-in flex-col items-center gap-4 [animation-delay:310ms] short:gap-2">
            <dl className="flex items-start gap-[clamp(1.25rem,4.5vw,3rem)]">
              <Note label="Rhythm" value={ratioText(voices)} />
              <Note label="Just accuracy" value={pulses > 0 ? `${Math.round(((summary.super + summary.just) / pulses) * 100)}%` : '–'} />
              <Note label="Super just" value={String(summary.super)} />
            </dl>
            {summary.cards.length > 0 && (
              <ul aria-label="取ったカード" className="flex max-w-[min(92vw,620px)] flex-wrap justify-center gap-x-2 gap-y-1.5">
                {summary.cards.map((card, i) => (
                  <li key={i} title={card.title} className={tone(card)}>
                    <CardGlyph card={card} className="h-7 w-7" />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex animate-rise-in flex-col items-center gap-4 [animation-delay:360ms] short:gap-2">
          <div className="flex flex-wrap items-center justify-center gap-4">
            {won && (
              <button
                type="button"
                autoFocus
                onClick={() => gameRef.current?.continueEncore()}
                className="glow rounded-full border border-unison/60 py-3.5 pl-[calc(2.25rem+0.5em)] pr-9 font-display text-[12px] font-bold uppercase tracking-[0.5em] text-unison transition-[background-color,box-shadow,border-color] duration-200 hover:border-unison hover:bg-unison/10 hover:shadow-[0_0_36px_-8px_var(--color-gold)]"
              >
                Continue · Encore
              </button>
            )}
            <button
              type="button"
              autoFocus={!won}
              onClick={() => gameRef.current?.startRun()}
              className={
                won
                  ? 'rounded-full border border-ink/25 py-3.5 pl-[calc(2.25rem+0.5em)] pr-9 font-display text-[12px] font-bold uppercase tracking-[0.5em] text-ink-soft transition-[background-color,border-color,color] duration-200 hover:border-ink/60 hover:text-ink focus-visible:border-ink/60 focus-visible:text-ink'
                  : 'glow rounded-full border border-unison/60 py-3.5 pl-[calc(2.75rem+0.5em)] pr-11 font-display text-[12px] font-bold uppercase tracking-[0.5em] text-unison transition-[background-color,box-shadow,border-color] duration-200 hover:border-unison hover:bg-unison/10 hover:shadow-[0_0_36px_-8px_var(--color-gold)]'
              }
            >
              {won ? 'Play again' : 'Retry'}
            </button>
          </div>
          {!touch && <p className="hud-label">{won ? 'Enter · Encore — R · Play again' : 'Enter · R'}</p>}
          <RhythmPicker label={won ? 'Play again with' : 'Retry with'} className="mt-1" />
        </div>
      </div>
    </div>
  );
}
