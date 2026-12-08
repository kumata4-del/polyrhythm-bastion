import { Atmosphere } from './ui/Atmosphere';
import { CardOverlay } from './ui/CardOverlay';
import { GameCanvas } from './ui/GameCanvas';
import { GameOverOverlay } from './ui/GameOverOverlay';
import { Hud } from './ui/Hud';
import { PauseVeil } from './ui/PauseVeil';
import { TitleOverlay } from './ui/TitleOverlay';

export default function App() {
  return (
    <main className="relative h-full w-full overflow-hidden bg-void">
      <GameCanvas />
      <Atmosphere />
      <Hud />
      <TitleOverlay />
      <CardOverlay />
      <GameOverOverlay />
      <PauseVeil />
    </main>
  );
}
