import type { Game } from '../game/game';

/** The single live Game instance. The UI calls its public methods through this. */
export const gameRef: { current: Game | null } = { current: null };
