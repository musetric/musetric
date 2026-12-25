import { type RefObject, useEffect } from 'react';
import { formatDuration } from '../../../common/formatDuration.js';
import { engine } from '../../../engine/engine.js';
import { getSongFrames } from '../../../engine/enginePosition.js';
import { type LoopOverview } from '../loop/loopOverview.js';
import {
  alignPixel,
  subscribeVisualizationRender,
} from '../visualization/visualizationRender.js';

export const playedWidthVariable = '--tracks-played-width';

export type TracksWindowOptions = {
  lanesRef: RefObject<HTMLDivElement | null>;
  cursorRef: RefObject<HTMLDivElement | null>;
  timeRef: RefObject<HTMLSpanElement | null>;
  overview: LoopOverview | undefined;
};

export const useTracksWindow = (options: TracksWindowOptions) => {
  const { lanesRef, cursorRef, timeRef, overview } = options;

  useEffect(() => {
    const lanes = lanesRef.current;
    const cursor = cursorRef.current;
    const time = timeRef.current;
    if (!lanes || !cursor || !time || !overview) return;

    let lanesWidth = lanes.getBoundingClientRect().width;
    let timeWidth = 0;

    const render = () => {
      const frameIndex = engine.position.read();
      const view = overview.getView();
      const length = view.to - view.from;
      const ratio = length ? (frameIndex - view.from) / length : 0;
      const cursorX = alignPixel(ratio * lanesWidth, window.devicePixelRatio);
      const playedWidth = Math.max(0, Math.min(lanesWidth, cursorX));
      const visibility = ratio >= 0 && ratio <= 1 ? 'visible' : 'hidden';
      lanes.style.setProperty(playedWidthVariable, `${playedWidth}px`);
      cursor.style.transform = `translateX(${cursorX}px)`;
      cursor.style.visibility = visibility;

      const text = formatDuration(frameIndex / engine.opened.sampleRate);
      if (time.textContent !== text) {
        time.textContent = text;
        timeWidth = time.offsetWidth;
      }
      const left = Math.max(
        0,
        Math.min(cursorX - timeWidth / 2, lanesWidth - timeWidth),
      );
      time.style.transform = `translateX(${left}px)`;
      time.style.visibility = visibility;
    };
    const renderWaves = () => {
      const songFrames = getSongFrames(engine.store.get());
      const { from, to } = overview.getView();
      if (songFrames) {
        engine.waveform.setView({
          from: from / songFrames,
          to: to / songFrames,
        });
      }
      render();
    };

    renderWaves();

    const unsubscribeOverview = overview.subscribe(renderWaves);
    const unsubscribeRender = subscribeVisualizationRender({
      resizeTarget: lanes,
      onResize: () => {
        lanesWidth = lanes.getBoundingClientRect().width;
        timeWidth = time.offsetWidth;
        renderWaves();
      },
      render,
      engineKeys: [],
      settingsKeys: [],
    });
    return () => {
      unsubscribeOverview();
      unsubscribeRender();
    };
  }, [lanesRef, cursorRef, timeRef, overview]);
};
