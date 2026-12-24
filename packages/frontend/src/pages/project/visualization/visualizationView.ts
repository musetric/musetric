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
    const frameIndex = engine.position.read();
    const cursorFrame = loopView.getCursorFrame(frameIndex);
    return {
      visibleTime: frameCount / engine.opened.sampleRate,
      playheadRatio: (frameIndex - startFrame) / frameCount,
      cursorRatio: (cursorFrame - startFrame) / frameCount,
    };
  }
  const { visibleTime, playheadRatio } = useSettingsStore.getState();
  return { visibleTime, playheadRatio, cursorRatio: playheadRatio };
};
