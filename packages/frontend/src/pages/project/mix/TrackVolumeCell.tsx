import VolumeOffRoundedIcon from '@mui/icons-material/VolumeOffRounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import { alpha, Box, Stack, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useTrackName } from '../waveform/trackName.js';
import {
  playVolumeTick,
  setTrackVolume,
  toggleTrackMute,
  type TrackVolumeTarget,
  useTrackVolume,
  useTrackVolumePress,
} from './trackVolume.js';
import { useVolumeStop } from './useVolumeStop.js';
import {
  pressVolumeKey,
  volumeFullPercent,
  volumeMostPercent,
  volumeTickEvery,
} from './volumeStop.js';

const iconSize = 16;
const fullAt = `${(volumeFullPercent / volumeMostPercent) * 100}%`;
const notchEvery = `${(volumeTickEvery / volumeMostPercent) * 100}%`;

const strike = keyframes`
  0%, 60% { background-color: white; }
`;
const callOver = keyframes`
  50% { opacity: 0.8; }
`;

export type TrackVolumeCellProps = {
  target: TrackVolumeTarget;
};

export const TrackVolumeCell: FC<TrackVolumeCellProps> = (props) => {
  const { target } = props;
  const { t } = useTranslation();
  const name = useTrackName(target);
  const volume = useTrackVolume(target);
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const ref = useRef<HTMLDivElement>(null);
  const focusedByKeyRef = useRef(false);
  const percent = Math.round(volume * volumeFullPercent);
  const muted = volume === 0;
  const { stop, hintCall, strikes } = useVolumeStop(percent);
  const hinted = hintCall !== undefined;
  useTrackVolumePress(ref, target, stop, realtimeFailed);
  const quietColor =
    percent > volumeFullPercent ? 'warning.main' : 'text.secondary';
  const valueColor = hinted ? 'text.primary' : quietColor;

  return (
    <Box sx={{ position: 'relative', minWidth: 0, minHeight: 0 }}>
      <Box
        ref={ref}
        role='slider'
        tabIndex={realtimeFailed ? -1 : 0}
        aria-label={t('pages.project.mix.trackVolume', { name })}
        aria-valuemin={0}
        aria-valuemax={volumeMostPercent}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        aria-disabled={realtimeFailed}
        onFocus={(event) => {
          focusedByKeyRef.current =
            event.currentTarget.matches(':focus-visible');
        }}
        onKeyDown={(event) => {
          if (realtimeFailed) return;
          const next = pressVolumeKey(percent, event);
          if (next !== undefined) {
            playVolumeTick(percent, next);
            setTrackVolume(target, next / volumeFullPercent);
          } else if (
            event.key === 'Enter' ||
            (event.key === ' ' && focusedByKeyRef.current)
          ) {
            if (!event.repeat) toggleTrackMute(target);
          } else {
            return;
          }
          event.preventDefault();
        }}
        sx={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          borderRadius: 1.5,
          bgcolor: 'action.hover',
          cursor: 'ew-resize',
          '&:focus-visible': {
            outline: 2,
            outlineColor: 'primary.main',
            outlineOffset: -2,
          },
        }}
      >
        <Box
          key={hintCall}
          sx={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: fullAt,
            right: 0,
            pointerEvents: 'none',
            bgcolor: 'warning.main',
            opacity: hinted ? 0.4 : 0.08,
            animation: hinted ? `${callOver} 500ms ease-in-out 2` : undefined,
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        />
        <Box
          style={{
            width: `${(Math.min(percent, volumeFullPercent) / volumeMostPercent) * 100}%`,
          }}
          sx={(theme) => ({
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            pointerEvents: 'none',
            bgcolor: alpha(theme.palette.primary.main, 0.28),
          })}
        />
        <Box
          style={{
            width: `${(Math.max(percent - volumeFullPercent, 0) / volumeMostPercent) * 100}%`,
          }}
          sx={(theme) => ({
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: fullAt,
            pointerEvents: 'none',
            bgcolor: alpha(theme.palette.warning.main, 0.42),
          })}
        />
        <Box
          sx={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            height: 4,
            pointerEvents: 'none',
            color: 'text.disabled',
            backgroundImage: `repeating-linear-gradient(to right, transparent 0 calc(${notchEvery} - 1px), currentColor calc(${notchEvery} - 1px) ${notchEvery})`,
          }}
        />
        <Box
          key={strikes}
          sx={{
            position: 'absolute',
            bottom: 0,
            left: fullAt,
            width: 2,
            height: 9,
            ml: '-1px',
            pointerEvents: 'none',
            bgcolor: 'text.secondary',
            animation: strikes > 0 ? `${strike} 300ms` : undefined,
          }}
        />
        <Stack
          direction='row'
          sx={{
            position: 'relative',
            height: '100%',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            opacity: muted ? 0.6 : 1,
            pointerEvents: 'none',
          }}
        >
          {muted ? (
            <VolumeOffRoundedIcon sx={{ fontSize: iconSize }} />
          ) : (
            <VolumeUpRoundedIcon sx={{ fontSize: iconSize }} />
          )}
          <Stack sx={{ minWidth: 0 }}>
            <Typography variant='caption' noWrap sx={{ lineHeight: 1.25 }}>
              {name}
            </Typography>
            <Typography
              variant='caption'
              noWrap
              sx={{
                color: valueColor,
                fontWeight: hinted ? 500 : undefined,
                lineHeight: 1.25,
              }}
            >
              {hinted ? t('pages.project.mix.yellowPart') : `${percent}%`}
            </Typography>
          </Stack>
        </Stack>
      </Box>
    </Box>
  );
};
