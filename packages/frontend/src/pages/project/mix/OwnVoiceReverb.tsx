import { alpha, Box, Stack, Typography } from '@mui/material';
import { createPointerDrag } from '@musetric/interaction';
import { type FC, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playHaptic } from '../haptics.js';
import {
  fullMarkPlace,
  fullWidth,
  getGrip,
  getNotchedMask,
  thumbSize,
  toShare,
  volumeBarWidth,
} from './barParts.js';
import { BarThumb } from './BarThumb.js';
import { FullMark } from './FullMark.js';
import { MixRow } from './MixRow.js';
import { MuteButton } from './MuteButton.js';
import { ReverbKinds } from './ReverbKinds.js';
import { playVolumeTick } from './trackVolume.js';
import { percentAt, placeOf } from './volumePlace.js';
import { volumeTickEvery } from './volumeStop.js';

const mostPercent = 100;
const keySteps: Partial<Record<string, number>> = {
  ArrowRight: 10,
  ArrowUp: 10,
  ArrowLeft: -10,
  ArrowDown: -10,
  Home: -mostPercent,
  End: mostPercent,
};

const change = (asked: number) => {
  const { monitorReverb } = engine.store.get();
  const percent = Math.min(Math.max(asked, 0), mostPercent);
  if (percent === monitorReverb.percent) return;
  playVolumeTick(monitorReverb.percent, percent);
  engine.monitoring.setReverb({ ...monitorReverb, percent });
};

const startDrag = (element: HTMLElement, clientX: number) => {
  const { left, width } = element.getBoundingClientRect();
  const placeAt = (x: number) => ((x - left) / width) * volumeBarWidth;
  const { percent } = engine.store.get().monitorReverb;
  const grip = getGrip(placeOf(percent), placeAt(clientX));
  const follow = (x: number) => {
    change(percentAt(placeAt(x) + grip));
  };
  engine.monitoring.rememberReverb();
  follow(clientX);
  return follow;
};

export const OwnVoiceReverb: FC = () => {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const percent = useEngineStore((state) => state.monitorReverb.percent);
  const idle = useEngineStore((state) => state.monitorPercent === 0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const drag = createPointerDrag(element, (event) => {
      const release = () => {
        setHeld(false);
      };
      setHeld(true);
      element.focus({ preventScroll: true });
      const follow = startDrag(element, event.clientX);
      return {
        move: (moved) => {
          follow(moved.clientX);
        },
        end: release,
        cancel: release,
      };
    });
    return drag.dispose;
  }, []);

  return (
    <MixRow
      idle={idle}
      heading={
        <Stack
          direction='row'
          sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 2 }}
        >
          <Typography variant='subtitle2' sx={{ color: 'text.primary' }}>
            {t('pages.project.mix.reverb')}
          </Typography>
          <ReverbKinds />
        </Stack>
      }
      value={
        <>
          <Typography variant='caption' sx={{ color: 'text.secondary' }}>
            {`${percent}%`}
          </Typography>
          <MuteButton
            muted={percent === 0}
            onClick={() => {
              playHaptic('detent');
              engine.monitoring.toggleReverb();
            }}
          />
        </>
      }
    >
      <Box
        ref={ref}
        role='slider'
        tabIndex={0}
        aria-label={t('pages.project.mix.reverbLabel')}
        aria-valuemin={0}
        aria-valuemax={mostPercent}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        onKeyDown={(event) => {
          const step = keySteps[event.key];
          if (step === undefined) return;
          event.preventDefault();
          change(percent + (event.shiftKey ? Math.sign(step) : step));
        }}
        sx={{
          position: 'relative',
          height: 24,
          cursor: 'pointer',
          outline: 0,
          '@media (any-pointer: coarse)': { height: 32 },
          '&:focus-visible > :last-child': {
            boxShadow: (theme) =>
              `0 0 0 6px ${alpha(theme.palette.primary.main, 0.24)}`,
          },
        }}
      >
        <Box
          sx={{
            position: 'absolute',
            top: 'calc(50% - 2px)',
            left: 0,
            width: toShare(fullWidth),
            height: 4,
            borderRadius: 0.5,
            overflow: 'hidden',
            bgcolor: 'action.selected',
            ...getNotchedMask(mostPercent, volumeTickEvery),
          }}
        >
          <Box
            style={{ width: `${percent}%` }}
            sx={{
              height: '100%',
              bgcolor: 'primary.main',
              opacity: idle ? 0.5 : 1,
            }}
          />
        </Box>
        <FullMark />
        <Typography
          variant='caption'
          noWrap
          sx={{
            position: 'absolute',
            left: `calc(${toShare(fullMarkPlace)} + ${thumbSize / 2 + 4}px)`,
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'text.secondary',
            pointerEvents: 'none',
          }}
        >
          {t('pages.project.mix.notRecorded')}
        </Typography>
        <BarThumb
          place={placeOf(percent)}
          color={idle ? 'action.disabled' : 'primary.main'}
          held={held}
        />
      </Box>
    </MixRow>
  );
};
