import { useEffect, useRef } from 'react';
import { Game } from '../game/game';
import { gameRef } from './gameRef';

/** Mount point for the WebGL canvas. Owns the Game's lifetime and nothing else. */
export function GameCanvas() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current) return;
    const game = new Game(host.current);
    gameRef.current = game;
    if (import.meta.env.DEV) (window as unknown as { __bastion?: Game }).__bastion = game;
    return () => {
      game.dispose();
      if (gameRef.current === game) gameRef.current = null;
    };
  }, []);

  return <div ref={host} className="absolute inset-0 cursor-crosshair" />;
}
