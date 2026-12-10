import { useEffect, useRef, useState } from 'react';
import type { CardDef } from '../game/sim/cards';
import { LAST_WAVE, stageOf, waveInStage } from '../game/sim/waves';
import { useGameStore } from '../store';
import { CardGlyph } from './CardGlyph';
import { gameRef } from './gameRef';

const VOICE_TONE = ['text-voice-a', 'text-voice-b', 'text-voice-c'] as const;

function tone(card: CardDef): string {
  return card.voice !== undefined ? VOICE_TONE[card.voice] : 'text-gold';
}

const preview = (index: number | null) => gameRef.current?.previewCard(index);

/**
 * Wave-clear upgrade choice. The cards sit along the bottom so the live orbits
 * stay in view above them: hovering or focusing a card plays its effect on the
 * real 3D scene. The music keeps running underneath (low-passed), so the pick
 * lands back in the groove.
 *
 * A finger cannot hover, so a touch takes two taps: the first raises the card and plays its
 * preview, the second on the same card takes it. Mouse and keys pick at once, as before.
 */
export function CardOverlay() {
  const phase = useGameStore((s) => s.phase);
  const offers = useGameStore((s) => s.offers);
  const wave = useGameStore((s) => s.wave);
  const paused = useGameStore((s) => s.paused);
  // A broken boss grants an encore: more than one of the three cards.
  const picksLeft = useGameStore((s) => s.picksLeft);
  const picksTotal = useGameStore((s) => s.picksTotal);
  const encore = picksTotal > 1;
  // One redraw per stage.
  const rerolls = useGameStore((s) => s.rerolls);
  const touch = useGameStore((s) => s.touch);
  const open = phase === 'cards';
  // Touch: the card raised by a first tap, waiting for the second. The offers themselves are the key,
  // so a pick or a reroll that deals new cards lowers it.
  const [armed, setArmed] = useState<{ offers: readonly CardDef[]; index: number } | null>(null);
  const raised = open && armed && armed.offers === offers ? armed.index : -1;
  // What kind of pointer pressed the card (a click does not say).
  const pressedBy = useRef('');

  useEffect(() => {
    if (!open || paused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const idx = ['Digit1', 'Digit2', 'Digit3'].indexOf(e.code);
      const pad = ['Numpad1', 'Numpad2', 'Numpad3'].indexOf(e.code);
      const pick = idx >= 0 ? idx : pad;
      if (pick >= 0) gameRef.current?.pickCard(pick);
      else if (e.code === 'KeyR') gameRef.current?.rerollCards();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, paused]);

  // Whatever closes the overlay, no preview may outlive it.
  useEffect(() => {
    if (!open) return;
    return () => preview(null);
  }, [open]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="強化カードを選ぶ"
      className="pointer-events-none absolute inset-0 flex animate-veil-in flex-col justify-end bg-[linear-gradient(180deg,rgba(5,8,24,0.55)_0%,rgba(5,8,24,0)_17%,rgba(5,8,24,0)_52%,rgba(5,8,24,0.74)_80%,rgba(5,8,24,0.92)_100%)]"
    >
      {/* Wide screens: heading at the top, clear of the orbits. Narrow: directly above the cards, clear of the vitals. */}
      <header className="flex flex-col items-center gap-2.5 px-5 pb-4 text-center sm:absolute sm:inset-x-0 sm:top-[max(1.5rem,env(safe-area-inset-top))] sm:pb-0">
        <p className={`hud-label ${encore ? 'glow text-unison' : 'text-ink-soft'}`}>
          {wave > LAST_WAVE
            ? `Encore · Wave ${wave} cleared`
            : encore
              ? `Stage ${stageOf(wave)} clear · Encore`
              : `Stage ${stageOf(wave)} · Wave ${waveInStage(wave)} cleared`}
        </p>
        <h2 className="glow pl-[0.5em] font-display text-[clamp(12px,1.7vw,18px)] font-bold uppercase tracking-[0.5em] text-ink">
          {picksLeft > 1 ? `Choose ${picksLeft} variations` : encore ? 'Choose one more' : 'Choose a variation'}
        </h2>
      </header>

      <div className="flex flex-col items-center gap-3 px-3 pb-[max(3.75rem,env(safe-area-inset-bottom))] sm:px-16 sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex w-full max-w-[880px] items-stretch justify-center gap-2 sm:gap-4">
          {offers.map((card, i) => (
            <button
              key={card.id}
              type="button"
              title={card.desc}
              aria-label={`${i + 1}. ${card.title} — ${card.desc}`}
              aria-pressed={touch ? raised === i : undefined}
              onPointerDown={(e) => {
                pressedBy.current = e.pointerType;
              }}
              onClick={(e) => {
                // `detail` 0 is a key press: only a finger needs the first tap to look.
                if (e.detail > 0 && pressedBy.current === 'touch' && raised !== i) {
                  setArmed({ offers, index: i });
                  preview(i);
                  return;
                }
                setArmed(null);
                gameRef.current?.pickCard(i);
              }}
              onMouseEnter={() => preview(i)}
              onMouseLeave={() => preview(raised >= 0 ? raised : null)}
              onFocus={() => preview(i)}
              onBlur={() => preview(raised >= 0 && raised !== i ? raised : null)}
              style={{ animationDelay: `${90 + i * 80}ms` }}
              className={`group pointer-events-auto relative flex min-w-0 flex-1 animate-card-in flex-col items-center rounded-[3px] border border-ink/15 bg-[linear-gradient(170deg,rgba(18,26,62,0.62),rgba(7,10,28,0.88))] px-2 pb-3 pt-4 text-center transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-1.5 hover:border-current hover:shadow-[0_0_34px_-8px_currentColor] focus-visible:-translate-y-1.5 focus-visible:border-current focus-visible:shadow-[0_0_34px_-8px_currentColor] focus-visible:outline-none sm:max-w-[280px] sm:px-5 sm:pb-4 ${raised === i ? '-translate-y-1.5 border-current shadow-[0_0_34px_-8px_currentColor]' : ''} ${tone(card)}`}
            >
              <span className="absolute left-2.5 top-2 font-mono text-[10px] text-ink-dim transition-colors group-hover:text-current group-focus-visible:text-current">
                {i + 1}
              </span>

              <span className="flex flex-col items-center gap-2 sm:flex-row sm:gap-3.5">
                <span className="shrink-0 transition-transform duration-300 group-hover:scale-110 group-focus-visible:scale-110">
                  <CardGlyph card={card} className="h-11 w-11 sm:h-[52px] sm:w-[52px]" />
                </span>
                <span className="pl-[0.12em] font-display text-[8px] font-bold uppercase leading-relaxed tracking-[0.12em] sm:pl-[0.24em] sm:text-left sm:text-[11px] sm:tracking-[0.24em]">
                  {card.title}
                </span>
              </span>

              <span className="mt-3 text-[11px] leading-none text-ink-soft sm:text-[12px]">{card.stat}</span>
              <span className="mt-2 flex items-baseline gap-[0.3em] whitespace-nowrap font-mono text-[12px] font-light leading-none tabular-nums min-[480px]:text-[15px] sm:gap-[0.5em] sm:text-[clamp(18px,2.2vw,27px)]">
                <span className="text-ink-dim">{card.from}</span>
                <span className="text-[0.6em] text-ink-dim" aria-hidden="true">
                  →
                </span>
                <span className="glow">{card.to}</span>
              </span>
              <span className="mt-2.5 font-mono text-[9px] leading-[1.5] tabular-nums text-ink-soft/90 sm:whitespace-pre sm:text-[11px] sm:leading-none">{card.gain}</span>
            </button>
          ))}
        </div>

        <div className="flex min-h-9 items-center gap-5">
          {touch ? (
            <p className={`hud-label ${raised >= 0 ? 'glow text-unison' : ''}`}>{raised >= 0 ? 'Tap again to take it' : 'Tap to preview'}</p>
          ) : (
            <p className="hud-label hidden sm:block">Hover to preview · Press 1 · 2 · 3</p>
          )}
          {rerolls > 0 && (
            <button
              type="button"
              aria-label="カードを引き直す（ステージごとに1回）"
              onClick={() => gameRef.current?.rerollCards()}
              className="hud-label pointer-events-auto min-h-9 rounded-full border border-ink/20 pl-[calc(1rem+0.34em)] pr-4 text-ink-soft transition-colors duration-200 hover:border-gold hover:text-gold focus-visible:border-gold focus-visible:text-gold focus-visible:outline-none"
            >
              {touch ? 'Reroll' : 'Reroll (R)'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
