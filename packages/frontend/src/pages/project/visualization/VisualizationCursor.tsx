import { alpha, Box } from '@mui/material';
import {
  type FC,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from 'react';
import { subscribePlayheadDrag } from './subscribePlayheadDrag.js';
import {
  alignPixel,
  hideOutside,
  subscribeVisualizationRender,
} from './visualizationRender.js';
import { getVisualizationView } from './visualizationView.js';

export type VisualizationCursorProps = {
  top?: number;
  dragAreaRef?: RefObject<HTMLElement | null>;
  children?: ReactNode;
};

export const VisualizationCursor: FC<VisualizationCursorProps> = (props) => {
  const { top = 0, dragAreaRef, children } = props;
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
      const { cursorRatio } = getVisualizationView();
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
      engineKeys: ['viewWindow'],
      settingsKeys: ['playheadRatio'],
    });

    return () => {
      unsubscribeDrag?.();
      unsubscribeRender();
    };
  }, [dragAreaRef]);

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
      {children}
    </Box>
  );
};
