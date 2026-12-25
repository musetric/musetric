import { alpha, Box, Stack, Typography } from '@mui/material';
import { createPointerDrag } from '@musetric/interaction';
import { type FC, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  fullWidth,
  getNotchedMask,
  overLeft,
  toShare,
  volumeBarWidth,
} from './barParts.js';
import { BarThumb } from './BarThumb.js';
import { MixRow } from './MixRow.js';
import { ReverbKinds } from './ReverbKinds.js';
import { playVolumeTick } from './trackVolume.js';
import { volumeTickEvery } from './volumeStop.js';

const mostPercent = 100;
const dragStep = 5;
const keySteps: Partial<Record<string, number>> = {
  ArrowRight: 10,
  ArrowUp: 10,
  ArrowLeft: -10,
  ArrowDown: -10,
  Home: -mostPercent,
  End: mostPercent,
};

const clampPercent = (percent: number) =>
  Math.min(Math.max(percent, 0), mostPercent);

export const OwnVoiceReverb: FC = () => {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const reverb = useEngineStore((state) => state.monitorReverb);
  const { percent } = reverb;
  const idle = useEngineStore((state) => state.monitorPercent === 0);

  const change = (next: number) => {
    const asked = clampPercent(next);
    if (asked === percent) return;
    playVolumeTick(percent, asked);
    engine.monitoring.setReverb({ ...reverb, percent: asked });
  };

  const follow = useEffectEvent((element: HTMLElement, clientX: number) => {
    const { left, width } = element.getBoundingClientRect();
    const place = ((clientX - left) / width) * volumeBarWidth;
    change(
      Math.round(((place / fullWidth) * mostPercent) / dragStep) * dragStep,
    );
  });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const drag = createPointerDrag(element, (event) => {
      const release = () => {
        setHeld(false);
      };
      setHeld(true);
      element.focus({ preventScroll: true });
      follow(element, event.clientX);
      return {
        move: (moved) => {
          follow(element, moved.clientX);
        },
        end: release,
        cancel: release,
      };
    });
    return drag.dispose;
  }, []);

  return (
    <MixRow
      heading={
        <Stack
          direction='row'
          sx={{
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 2,
            opacity: idle ? 0.5 : 1,
          }}
        >
          <Typography variant='subtitle2' sx={{ color: 'text.primary' }}>
            {t('pages.project.mix.reverb')}
          </Typography>
          <ReverbKinds />
        </Stack>
      }
      value={
        <Typography variant='caption' sx={{ color: 'text.secondary', mr: 8.5 }}>
          {`${percent}%`}
        </Typography>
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
        <Typography
          variant='caption'
          noWrap
          sx={{
            position: 'absolute',
            left: toShare(overLeft),
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'text.secondary',
            pointerEvents: 'none',
          }}
        >
          {t('pages.project.mix.notRecorded')}
        </Typography>
        <BarThumb
          place={(percent / mostPercent) * fullWidth}
          color={idle ? 'action.disabled' : 'primary.main'}
          held={held}
        />
      </Box>
    </MixRow>
  );
};
