import { getCurrentWindow } from '@tauri-apps/api/window';
import { engine } from '../../../engine/engine.js';
import { type LoopNext, useProjectStore } from '../store.js';
import { leaveLoop } from './loopActions.js';

const next: LoopNext = {
  kind: 'close',
  go: () => {
    void getCurrentWindow().close();
  },
};

const holdWindow = (): boolean => {
  const { loopLeaving, setLoopLeaving, setVoiceCalibrationPrompt } =
    useProjectStore.getState();
  const { loopTries, songAside } = engine.store.get();
  const ownTries = songAside?.loopTries ?? loopTries;
  const isSecondPress =
    loopLeaving?.next?.kind === 'close' && loopLeaving.phase !== 'failed';
  if (isSecondPress || ownTries.length === 0) {
    return false;
  }
  if (songAside) {
    setVoiceCalibrationPrompt(undefined);
    return true;
  }
  if (loopLeaving?.phase === 'keeping') {
    setLoopLeaving({ phase: 'keeping', next });
  } else {
    void leaveLoop(next);
  }
  return true;
};

type AppWindow = Window & { musetricHoldsWindow?: () => boolean };

export const askBeforeClose = (): (() => void) => {
  const page: AppWindow = window;
  page.musetricHoldsWindow = holdWindow;
  return () => {
    delete page.musetricHoldsWindow;
  };
};
