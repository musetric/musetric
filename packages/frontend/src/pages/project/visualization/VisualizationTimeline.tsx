import { Box } from '@mui/material';
import { formatDuration } from '@musetric/utils';
import { type FC, useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEnginePosition } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useSettingsStore } from '../settings/store.js';
import {
  getLabelStep,
  getStretchIndex,
  getTimelineMarks,
} from './timelineMarks.js';
import {
  alignPixel,
  hideOutside,
  subscribeVisualizationRender,
} from './visualizationRender.js';
import { getVisualizationView } from './visualizationView.js';

const hairline = '0.1px solid';

const readStart = (): number => {
  const { visibleTime, playheadRatio } = getVisualizationView();
  const time = engine.position.read() / engine.opened.sampleRate;
  return time - visibleTime * playheadRatio;
};

const useTimelineMarks = (width: number, duration: number) => {
  useSettingsStore((state) => state.visibleTime);
  useSettingsStore((state) => state.playheadRatio);
  const labelStep = useEnginePosition(() =>
    getLabelStep(getVisualizationView().visibleTime, width),
  );
  const stretchIndex = useEnginePosition(() =>
    getStretchIndex(readStart(), { labelStep, width }),
  );
  return useMemo(
    () => getTimelineMarks(stretchIndex, { labelStep, width }, duration),
    [stretchIndex, labelStep, width, duration],
  );
};

export const VisualizationTimeline: FC = () => {
  const laneRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const duration = useEngineStore((state) => state.duration);
  const marks = useTimelineMarks(width, duration);

  useEffect(() => {
    const lane = laneRef.current;
    const strip = stripRef.current;
    const handle = handleRef.current;

    if (!lane || !strip || !handle) {
      return;
    }

    let laneWidth = lane.getBoundingClientRect().width;

    const render = () => {
      const { visibleTime, cursorRatio } = getVisualizationView();
      const pixelRatio = window.devicePixelRatio;
      const pixelsPerSecond = laneWidth / visibleTime;
      const stripX = alignPixel(-readStart() * pixelsPerSecond, pixelRatio);
      const cursorX = alignPixel(cursorRatio * laneWidth, pixelRatio);

      strip.style.width = `${engine.store.get().duration * pixelsPerSecond}px`;
      strip.style.transform = `translateX(${stripX}px)`;
      handle.style.transform = `translateX(${cursorX + 0.5}px) translateX(-50%)`;
      hideOutside(handle, cursorX, laneWidth);
    };

    const resize = () => {
      laneWidth = lane.getBoundingClientRect().width;
      setWidth(laneWidth);
      render();
    };

    resize();

    return subscribeVisualizationRender({
      resizeTarget: lane,
      onResize: resize,
      render,
      engineKeys: ['duration', 'viewWindow'],
      settingsKeys: ['visibleTime', 'playheadRatio'],
    });
  }, []);

  return (
    <Box
      ref={laneRef}
      sx={{ height: '16px', position: 'relative', flexShrink: 0 }}
    >
      <Box
        aria-hidden
        sx={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          pointerEvents: 'none',
          userSelect: 'none',
        }}
      >
        <Box
          ref={stripRef}
          sx={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            willChange: 'transform',
          }}
        >
          {marks.map((mark) => (
            <Box
              key={mark.time}
              style={{ left: `${(mark.time / duration) * 100}%` }}
              sx={(theme) => ({
                position: 'absolute',
                top: 0,
                height: mark.labelled ? '100%' : '50%',
                borderLeft: `${hairline} ${theme.palette.default.main}`,
              })}
            >
              {mark.labelled && (
                <Box
                  component='span'
                  sx={{
                    position: 'absolute',
                    left: '3px',
                    bottom: '-2px',
                    fontSize: '11px',
                    lineHeight: 1,
                    whiteSpace: 'nowrap',
                    color: 'default.main',
                  }}
                >
                  {formatDuration(mark.time)}
                </Box>
              )}
            </Box>
          ))}
        </Box>
      </Box>
      <Box
        ref={handleRef}
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '7px',
          height: '7px',
          borderRadius: '50%',
          backgroundColor: 'primary.main',
          pointerEvents: 'none',
          willChange: 'transform',
          zIndex: 1,
        }}
      />
    </Box>
  );
};
