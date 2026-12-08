import type { VoiceIndex } from './config';

type BeatListener = (voice: VoiceIndex, coincident: boolean) => void;

/**
 * Beat ticks for DOM that pulses with the music. Deliberately not Zustand:
 * several fire per second and nothing needs to re-render, listeners poke the
 * Web Animations API directly.
 */
class BeatBus {
  private listeners = new Set<BeatListener>();

  on(fn: BeatListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  emit(voice: VoiceIndex, coincident: boolean): void {
    this.listeners.forEach((fn) => fn(voice, coincident));
  }
}

export const beatBus = new BeatBus();
