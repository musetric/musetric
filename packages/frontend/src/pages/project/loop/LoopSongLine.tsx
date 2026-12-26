import { Box } from '@mui/material';
import { isLoopFixed, isTryRunning, isTryWriting } from '@musetric/engine';
import { createPointerDrag } from '@musetric/interaction';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import {
  getSongFrames,
  useEngineClock,
} from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { goToTime } from './loopActions.js';
import { songLineHeight } from './loopBarHeight.js';
import { type LoopOverview } from './loopOverview.js';

const leastWidth = 8;

export type LoopSongLineProps = {
  overview: LoopOverview | undefined;
};

export const LoopSongLine: FC<LoopSongLineProps> = (props) => {
  const { overview } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const trying = useEngineStore(isTryRunning);
  const writing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const ref = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mark = markRef.current;
    if (!mark || !overview) {
      return undefined;
    }
    const render = () => {
      const piece = overview.getPiece();
      const songFrames = getSongFrames(engine.store.get());
      if (!piece || !songFrames) {
        return;
      }
      const width = `max(${leastWidth}px, ${((piece.to - piece.from) / songFrames) * 100}%)`;
      const middle = `${((piece.from + piece.to) / 2 / songFrames) * 100}%`;
      mark.style.width = width;
      mark.style.left = `clamp(0px, ${middle} - ${width} / 2, 100% - ${width})`;
    };
    render();
    return overview.subscribe(render);
  }, [overview]);

  useEffect(() => {
    const element = ref.current;
    if (!element || trying) {
      return undefined;
    }
    const goAt = (clientX: number) => {
      const { left, width } = element.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - left) / width));
      goToTime(subtitle ?? [], ratio * engine.store.get().duration);
    };
    const drag = createPointerDrag(element, (press) => {
      let { clientX } = press;
      if (isLoopFixed(engine.store.get())) {
        return {
          end: () => {
            goAt(clientX);
          },
        };
      }
      goAt(clientX);
      return {
        move: (event) => {
          ({ clientX } = event);
          goAt(clientX);
        },
      };
    });
    return drag.dispose;
  }, [subtitle, trying]);

  return (
    <Box
      ref={ref}
      role='group'
      aria-label={t('pages.project.loop.song')}
      sx={{
        position: 'relative',
        height: songLineHeight,
        cursor: 'pointer',
        '&::after': {
          content: '""',
          position: 'absolute',
          inset: '-4px 0 0',
        },
      }}
    >
      <Box
        sx={{
          position: 'absolute',
          top: 4,
          left: 0,
          right: 0,
          height: 2,
          borderRadius: 1,
          bgcolor: 'rgba(255, 255, 255, 0.3)',
        }}
      />
      <Box
        ref={markRef}
        sx={{
          position: 'absolute',
          top: 2,
          height: 6,
          borderRadius: 1,
          bgcolor: writing ? 'error.main' : 'primary.main',
        }}
      />
    </Box>
  );
};
