import { type EngineState } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';

const subscribePieceEnd = (onEnd: () => void) => {
  let sungTo = 0;
  return engine.position.subscribe((frameIndex) => {
    const turned = frameIndex < sungTo - engine.opened.sampleRate / 2;
    sungTo = frameIndex;
    if (turned && engine.store.get().loopTryPhase === 'writing') {
      onEnd();
    }
  });
};

export type SingingWatcher = {
  pieceEnded: () => void;
  tryEnded: () => void;
  voiceCame: (state: EngineState) => void;
  takeHeard: (state: EngineState) => void;
  levelChanged: () => void;
};

export const watchSinging = (watcher: SingingWatcher): (() => void) => {
  const { store } = engine;
  const unsubscribes = [
    subscribePieceEnd(watcher.pieceEnded),
    store.subscribe(
      (state) => state.loopTryPhase,
      (phase) => {
        if (phase === undefined) {
          watcher.tryEnded();
        }
      },
    ),
    store.subscribe(
      (state) => state.loopTryLoudness,
      () => {
        watcher.voiceCame(store.get());
      },
    ),
    store.subscribe(
      (state) => state.heardTake,
      () => {
        watcher.takeHeard(store.get());
      },
    ),
    store.subscribe((state) => state.voiceLevel, watcher.levelChanged),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
  };
};
