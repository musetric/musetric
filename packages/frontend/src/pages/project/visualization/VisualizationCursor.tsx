import { alpha, Box } from '@mui/material';
import { type FC, type RefObject, useEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { subscribePlayheadDrag } from './subscribePlayheadDrag.js';
import {
  alignPixel,
  hideOutside,
  subscribeVisualizationRender,
} from './visualizationRender.js';
import { getVisualizationView } from './visualizationView.js';

export type VisualizationCursorProps = {
  mode: 'spectrogram' | 'tracks';
  top?: number;
  dragAreaRef?: RefObject<HTMLElement | null>;
};

export const VisualizationCursor: FC<VisualizationCursorProps> = (props) => {
  const { mode, top = 0, dragAreaRef } = props;
  const ref = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    const handle = handleRef.current;
    const dragArea = dragAreaRef?.current;

    if (!element) {
      return;
    }

    const { parentElement } = element;

    if (!parentElement) {
      return;
    }

    let parentWidth = parentElement.getBoundingClientRect().width;

    const render = () => {
      const { frameCount } = engine.store.get();
      const frameIndex = engine.position.read();
      const { playheadRatio } = getVisualizationView();
      const waveformCursorRatio = frameCount ? frameIndex / frameCount : 0;
      const cursorRatio =
        mode === 'tracks' ? waveformCursorRatio : playheadRatio;
      const cursorX = alignPixel(
        cursorRatio * parentWidth,
        window.devicePixelRatio,
      );

      element.style.transform = `translateX(${cursorX}px)`;
      hideOutside(element, cursorX, parentWidth);
    };

    const resize = () => {
      parentWidth = parentElement.getBoundingClientRect().width;
      render();
    };

    render();

    const unsubscribeDrag =
      handle && dragArea
        ? subscribePlayheadDrag(handle, dragArea, (active) => {
            element.toggleAttribute('data-active', active);
          })
        : undefined;
    const unsubscribeRender = subscribeVisualizationRender({
      resizeTarget: parentElement,
      onResize: resize,
      render,
      engineKeys: ['frameCount', 'viewWindow'],
      settingsKeys: ['playheadRatio'],
    });

    return () => {
      unsubscribeDrag?.();
      unsubscribeRender();
    };
  }, [mode, dragAreaRef]);

  return (
    <Box
      ref={ref}
      sx={(theme) => ({
        position: 'absolute',
        top,
        bottom: 0,
        left: 0,
        width: '1px',
        backgroundColor: theme.palette.primary.main,
        pointerEvents: 'none',
        willChange: 'transform',
        zIndex: 0,
        '&[data-active]': {
          boxShadow: `0 0 0 1px ${theme.palette.primary.main}, 0 0 12px 3px ${alpha(theme.palette.primary.main, 0.7)}`,
        },
      })}
    >
      {dragAreaRef && (
        <Box
          ref={handleRef}
          sx={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: '50%',
            width: { xs: '32px', md: '16px' },
            cursor: 'ew-resize',
            pointerEvents: 'auto',
            touchAction: 'none',
            transform: 'translateX(-50%)',
          }}
        />
      )}
    </Box>
  );
};
