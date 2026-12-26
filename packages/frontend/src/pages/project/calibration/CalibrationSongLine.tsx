import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { Box, IconButton, Stack } from '@mui/material';
import { createPointerDrag } from '@musetric/interaction';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { followSeconds } from '../count/followSeconds.js';

const leastWidth = 8;

export type CalibrationSongLineProps = {
  piece: { fromSeconds: number; toSeconds: number };
  playing: boolean;
  writing: boolean;
  onPlay: () => void;
  onChoose: (seconds: number) => void;
};

export const CalibrationSongLine: FC<CalibrationSongLineProps> = (props) => {
  const { piece, playing, writing, onPlay, onChoose } = props;
  const { t } = useTranslation();
  const duration = useEngineStore((state) => state.duration);
  const ref = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const placeOf = (seconds: number) => `${(seconds / duration) * 100}%`;

  useEffect(
    () =>
      followSeconds((seconds) => {
        const share = Math.min(1, Math.max(0, seconds / duration));
        cursorRef.current?.style.setProperty('left', `${share * 100}%`);
      }),
    [duration],
  );

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return undefined;
    }
    const chooseAt = (event: PointerEvent) => {
      const { left, width } = element.getBoundingClientRect();
      const share = Math.min(1, Math.max(0, (event.clientX - left) / width));
      onChoose(share * duration);
    };
    const drag = createPointerDrag(element, (press) => {
      chooseAt(press);
      return { move: chooseAt };
    });
    return drag.dispose;
  }, [duration, onChoose]);

  return (
    <Stack direction='row' sx={{ height: 44, alignItems: 'center', gap: 3 }}>
      <IconButton
        size='small'
        aria-label={
          playing
            ? t('pages.project.player.controls.stop')
            : t('pages.project.player.controls.play')
        }
        onClick={onPlay}
        sx={{ bgcolor: 'action.selected' }}
      >
        {playing ? <StopRoundedIcon /> : <PlayArrowRoundedIcon />}
      </IconButton>
      <Box
        ref={ref}
        role='group'
        aria-label={t('pages.project.calibration.song')}
        sx={{
          position: 'relative',
          flex: '1 1 0',
          height: '100%',
          cursor: 'pointer',
        }}
      >
        <Box
          sx={{
            position: 'absolute',
            top: 21,
            left: 0,
            right: 0,
            height: 2,
            borderRadius: 1,
            bgcolor: 'rgba(255, 255, 255, 0.3)',
          }}
        />
        <Box
          sx={{
            position: 'absolute',
            top: 19,
            left: placeOf(piece.fromSeconds),
            width: `max(${leastWidth}px, ${placeOf(piece.toSeconds - piece.fromSeconds)})`,
            height: 6,
            borderRadius: 1,
            bgcolor: writing ? 'error.main' : 'primary.main',
          }}
        />
        <Box
          ref={cursorRef}
          sx={{
            position: 'absolute',
            top: 16,
            width: 12,
            height: 12,
            ml: '-6px',
            borderRadius: '50%',
            bgcolor: 'common.white',
          }}
        />
      </Box>
    </Stack>
  );
};
