import type { VoiceCfg } from '../game/config';
import type { CardDef } from '../game/sim/cards';

const VOICE_VARS = ['var(--color-voice-a)', 'var(--color-voice-b)', 'var(--color-voice-c)'] as const;
const RADII = [11, 19, 27] as const;
const C = 32;

function polygonPoints(n: number, r: number): { x: number; y: number }[] {
  return Array.from({ length: n }, (_, k) => {
    const a = (k / n) * Math.PI * 2;
    return { x: C + Math.sin(a) * r, y: C - Math.cos(a) * r };
  });
}

/** The polyrhythm after the card is taken: one orbit per voice, beats as vertices. */
function OrbitGlyph({ voices, focus }: { voices: VoiceCfg[]; focus: number }) {
  return (
    <>
      {voices.map((v, i) => {
        if (!v.enabled) return null;
        const pts = polygonPoints(v.n, RADII[i]);
        const active = i === focus;
        return (
          <g key={i} stroke={VOICE_VARS[i]} opacity={active ? 1 : 0.32}>
            <circle cx={C} cy={C} r={RADII[i]} strokeWidth={active ? 1.1 : 0.8} />
            {active && v.n >= 2 && <polygon points={pts.map((p) => `${p.x},${p.y}`).join(' ')} strokeWidth={0.7} opacity={0.6} />}
            {pts.map((p, k) => (
              <circle key={k} cx={p.x} cy={p.y} r={active ? (k === 0 ? 2.3 : 1.7) : 1.1} fill={k === 0 ? 'var(--color-gold)' : VOICE_VARS[i]} stroke="none" />
            ))}
          </g>
        );
      })}
      <circle cx={C} cy={C} r={2.4} fill="var(--color-unison)" stroke="none" />
    </>
  );
}

/** Orbit A — Marcato: one orb driven straight through a row of enemies. */
function PierceGlyph() {
  return (
    <>
      <circle cx={11} cy={C} r={6.5} fill="currentColor" fillOpacity={0.35} />
      <path d="M19 32H58M53 27l5 5-5 5" />
      {[29, 40, 51].map((x) => (
        <path key={x} d={`M${x} 24l5 8-5 8-5-8z`} opacity={0.6} />
      ))}
    </>
  );
}

/** Orbit B — Divisi: two orbs leave together and curve onto separate targets. */
function TwinGlyph() {
  return (
    <>
      <path d="M12 26Q30 6 50 20" />
      <path d="M12 38Q30 58 50 44" />
      <circle cx={11} cy={26} r={4.5} fill="currentColor" fillOpacity={0.35} />
      <circle cx={11} cy={38} r={4.5} fill="currentColor" fillOpacity={0.35} />
      <path d="M54 14l4 6-4 6-4-6z" opacity={0.65} />
      <path d="M54 38l4 6-4 6-4-6z" opacity={0.65} />
    </>
  );
}

/** Orbit C — Fermata: the burst where the orb lands, wider. */
function SplashGlyph() {
  return (
    <>
      <circle cx={C} cy={C} r={5} fill="currentColor" fillOpacity={0.35} />
      <circle cx={C} cy={C} r={14} opacity={0.9} />
      <circle cx={C} cy={C} r={24} opacity={0.5} strokeDasharray="2 4" />
      {Array.from({ length: 6 }, (_, k) => {
        const a = (k / 6) * Math.PI * 2;
        return <path key={k} d={`M${C + Math.cos(a) * 17} ${C + Math.sin(a) * 17}L${C + Math.cos(a) * 21} ${C + Math.sin(a) * 21}`} opacity={0.8} />;
      })}
    </>
  );
}

function StatGlyph({ card }: { card: CardDef }) {
  switch (card.kind) {
    case 'orb':
      return card.voice === 0 ? <PierceGlyph /> : card.voice === 1 ? <TwinGlyph /> : <SplashGlyph />;
    case 'power':
      return (
        <>
          <circle cx={C} cy={C} r={8} fill="currentColor" fillOpacity={0.3} />
          {Array.from({ length: 8 }, (_, k) => {
            const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
            return <path key={k} d={`M${C + Math.cos(a) * 14} ${C + Math.sin(a) * 14}L${C + Math.cos(a) * 26} ${C + Math.sin(a) * 26}`} opacity={k % 2 ? 0.5 : 0.95} />;
          })}
        </>
      );
    case 'burst':
      return (
        <>
          <circle cx={25} cy={C} r={12} opacity={0.8} />
          <circle cx={39} cy={C} r={12} opacity={0.8} />
          <path d="M32 22.3a12 12 0 010 19.4a12 12 0 010-19.4z" fill="currentColor" fillOpacity={0.3} />
          <circle cx={C} cy={C} r={27} opacity={0.3} strokeDasharray="1 4" />
          <path d="M32 3v7M32 54v7" opacity={0.7} />
        </>
      );
    case 'pulse':
      return (
        <>
          <circle cx={C} cy={C} r={5} fill="currentColor" fillOpacity={0.3} />
          <circle cx={C} cy={C} r={13} opacity={0.85} />
          <circle cx={C} cy={C} r={22} opacity={0.4} />
          <path d="M6 32h8M50 32h8M32 6v8M32 50v8" opacity={0.7} />
        </>
      );
    case 'tempo':
      // Accelerando: the comet further round its orbit, and the mark for "faster".
      return (
        <>
          <circle cx={C} cy={C} r={22} opacity={0.35} />
          <path d="M32 10A22 22 0 0 1 51.05 21" strokeWidth={1.8} />
          <circle cx={51.05} cy={21} r={3.2} fill="currentColor" stroke="none" />
          <path d="M22 25l7 7-7 7M33 25l7 7-7 7" opacity={0.9} />
        </>
      );
    case 'shatter':
      // Resonant Shatter: a crystal held in the slow ring, cracked from top to bottom.
      return (
        <>
          <circle cx={C} cy={C} r={25} opacity={0.4} strokeDasharray="2 4" />
          <path d="M32 12l13 20-13 20-13-20z" opacity={0.85} />
          <path d="M32 12l-4 14 7 6-6 8 3 12" strokeWidth={1.5} />
          <path d="M8 32h7M49 32h7" opacity={0.7} />
        </>
      );
    case 'cadence':
      // Cadence Break: the armour ring in pieces, struck through.
      return (
        <>
          <path d="M32 20l10 12-10 12-10-12z" opacity={0.6} />
          <path d="M12.27 24.82A21 21 0 0 1 39.18 12.27" />
          <path d="M51.73 24.82A21 21 0 0 1 39.18 51.73" />
          <path d="M24.82 51.73A21 21 0 0 1 12.27 39.18" opacity={0.5} />
          <path d="M11 53L53 11" strokeWidth={1.6} />
        </>
      );
    case 'crescendo':
      // Crescendo: the hairpin, and the orbs swelling along it.
      return (
        <>
          <path d="M8 32L56 15M8 32L56 49" />
          {[21, 31, 41, 51].map((x, i) => (
            <circle key={x} cx={x} cy={C} r={1.6 + i * 1.1} fill="currentColor" fillOpacity={0.3 + i * 0.12} strokeWidth={0.8} />
          ))}
        </>
      );
    default:
      // Sostenuto: the heart mended, inside the ring it throws back.
      return (
        <>
          <path d="M32 14l14 18-14 18-14-18z" opacity={0.8} />
          <path d="M32 25v14M25 32h14" strokeWidth={1.6} />
          <circle cx={C} cy={C} r={27} opacity={0.4} strokeDasharray="3 4" />
        </>
      );
  }
}

export function CardGlyph({ card, className = 'h-[76px] w-[76px]' }: { card: CardDef; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} fill="none" stroke="currentColor" strokeWidth={1.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {card.preview && card.voice !== undefined ? <OrbitGlyph voices={card.preview} focus={card.voice} /> : <StatGlyph card={card} />}
    </svg>
  );
}
