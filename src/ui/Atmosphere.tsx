import { useGameStore } from '../store';

/** Screen-space light: a soft lens vignette, the hurt flash and the low-HP warning. */
export function Atmosphere() {
  const hurtId = useGameStore((s) => s.hurtId);
  const hp = useGameStore((s) => s.hp);
  const maxHp = useGameStore((s) => s.maxHp);
  const phase = useGameStore((s) => s.phase);
  const danger = phase === 'playing' && hp <= 3 ? (4 - hp) / 4 : 0;

  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_46%,transparent_58%,rgba(3,5,18,0.36)_100%)]" />
      <div
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_46%,transparent_48%,rgba(255,48,72,0.34)_100%)] transition-opacity duration-500"
        style={{ opacity: danger }}
      />
      {hurtId > 0 && hp < maxHp && (
        <div
          key={hurtId}
          className="absolute inset-0 animate-hurt bg-[radial-gradient(ellipse_at_50%_46%,rgba(255,48,72,0.06)_20%,rgba(255,48,72,0.5)_100%)]"
        />
      )}
    </div>
  );
}
