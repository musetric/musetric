import { engine } from '../../../engine/engine.js';
import { loopView } from '../loop/loopView.js';
import { useSettingsStore } from '../settings/store.js';

export type VisualizationView = {
  visibleTime: number;
  playheadRatio: number;
  cursorRatio: number;
};

export const getVisualizationView = (): VisualizationView => {
  const { viewWindow } = engine.store.get();
  if (viewWindow) {
    const { startFrame, frameCount } = viewWindow;
    return {
      visibleTime: frameCount / engine.opened.sampleRate,
      playheadRatio: (engine.position.read() - startFrame) / frameCount,
      cursorRatio: loopView.getCursorRatio(),
    };
  }
  const { visibleTime, playheadRatio } = useSettingsStore.getState();
  return { visibleTime, playheadRatio, cursorRatio: playheadRatio };
};
