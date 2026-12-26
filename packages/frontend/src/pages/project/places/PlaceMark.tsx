import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded';
import { alpha, Box } from '@mui/material';
import { type Place } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, type RefObject, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import {
  getMarkShape,
  getTurnPoint,
  type MarkFrame,
  type MarkPoint,
  type PictureSize,
} from './markShape.js';

const putFrame = (
  ref: RefObject<HTMLElement | null>,
  frame: MarkFrame | undefined,
) => {
  const element = ref.current;
  if (!element) {
    return;
  }
  element.style.display = frame ? 'block' : 'none';
  if (frame) {
    element.style.transform = `translate(${frame.left}px, ${frame.top}px)`;
    element.style.width = `${frame.right - frame.left}px`;
    element.style.height = `${frame.bottom - frame.top}px`;
  }
};

const putPoint = (ref: RefObject<HTMLElement | null>, point: MarkPoint) => {
  if (ref.current) {
    ref.current.style.transform = `translate(${point.x}px, ${point.y}px)`;
  }
};

const arrowDegrees = { down: 0, left: 90, up: 180, right: -90 };

const getArrowDegrees = (place: Place): number => {
  if (place.kind === 'time') {
    return place.lateSeconds > 0 ? arrowDegrees.left : arrowDegrees.right;
  }
  return place.cents > 0 ? arrowDegrees.down : arrowDegrees.up;
};

export const PlaceMark: FC = () => {
  const { t } = useTranslation();
  const place = useProjectStore(
    (state) => state.openedPlace ?? state.loopedPlace,
  );
  const voice = useEngineStore((state) => state.solo?.tracks.at(0));
  const areaRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLDivElement>(null);
  const secondRef = useRef<HTMLDivElement>(null);
  const arrowRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const area = areaRef.current;
    if (!area || !place) {
      return;
    }
    let size: PictureSize = area.getBoundingClientRect();
    const render = () => {
      const { frames, arrow } = getMarkShape(place, size);
      const first = frames.at(0);
      putFrame(firstRef, first);
      putFrame(secondRef, frames.at(1));
      putPoint(arrowRef, arrow);
      if (first) {
        putPoint(turnRef, getTurnPoint(first, size.width));
      }
    };
    render();
    const unsubscribeState = engine.store.subscribeState(render);
    const unsubscribePosition = engine.position.subscribe(render);
    const unsubscribeAxis = engine.view.pitchAxis.subscribe(render);
    const unsubscribeResize = subscribeResizeObserver(area, () => {
      size = area.getBoundingClientRect();
      render();
    });
    return () => {
      unsubscribeState();
      unsubscribePosition();
      unsubscribeAxis();
      unsubscribeResize();
    };
  }, [place]);

  if (!place) {
    return undefined;
  }

  const frame = (ref: RefObject<HTMLDivElement | null>) => (
    <Box
      ref={ref}
      sx={(theme) => ({
        position: 'absolute',
        border: `1.5px solid ${alpha(theme.palette.common.white, 0.75)}`,
        borderRadius: 2,
        bgcolor: alpha(theme.palette.common.white, 0.07),
      })}
    />
  );

  return (
    <Box
      ref={areaRef}
      aria-hidden
      sx={{
        position: 'absolute',
        inset: 0,
        borderRadius: 2,
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      {frame(firstRef)}
      {frame(secondRef)}
      <Box ref={arrowRef} sx={{ position: 'absolute' }}>
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            width: 24,
            height: 24,
            m: '-12px 0 0 -12px',
            borderRadius: '50%',
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
          }}
        >
          <ArrowDownwardRoundedIcon
            sx={{
              fontSize: 18,
              transform: `rotate(${getArrowDegrees(place)}deg)`,
            }}
          />
        </Box>
      </Box>
      <Box
        ref={turnRef}
        sx={{ position: 'absolute', visibility: voice ? 'visible' : 'hidden' }}
      >
        <Box
          sx={{
            display: 'grid',
            placeItems: 'center',
            height: 22,
            px: 2,
            borderRadius: '11px',
            bgcolor: 'common.white',
            color: 'primary.contrastText',
            fontSize: '0.75rem',
            fontWeight: 500,
            lineHeight: 1,
            whiteSpace: 'nowrap',
            transform: 'translateX(-50%)',
          }}
        >
          {voice === 'recording'
            ? t('pages.project.places.voice.recording')
            : t('pages.project.places.voice.lead')}
        </Box>
      </Box>
    </Box>
  );
};
