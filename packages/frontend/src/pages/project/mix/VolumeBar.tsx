import { alpha, Box, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { createPointerDrag } from '@musetric/interaction';
import { type FC, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  fullWidth,
  gapWidth,
  getNotchedMask,
  overLeft,
  overWidth,
  toShare,
  volumeBarWidth,
} from './barParts.js';
import { BarThumb } from './BarThumb.js';
import { playVolumeTick } from './trackVolume.js';
import { useVolumeStop } from './useVolumeStop.js';
import {
  pressVolumeKey,
  volumeFullPercent,
  volumeMostPercent,
  volumeTickEvery,
} from './volumeStop.js';

const overPercent = volumeMostPercent - volumeFullPercent;
const thumbReach = 14;

const placeOf = (percent: number): number => {
  if (percent === volumeFullPercent) {
    return fullWidth + gapWidth / 2;
  }
  return percent < volumeFullPercent
    ? (percent / volumeFullPercent) * fullWidth
    : overLeft + ((percent - volumeFullPercent) / overPercent) * overWidth;
};

const percentAt = (place: number): number => {
  if (place >= fullWidth && place <= overLeft) {
    return volumeFullPercent;
  }
  return Math.round(
    place < fullWidth
      ? (Math.max(place, 0) / fullWidth) * volumeFullPercent
      : volumeFullPercent +
          (Math.min(place - overLeft, overWidth) / overWidth) * overPercent,
  );
};

const strike = keyframes`
  0%, 60% { background-color: white; }
`;
const callOver = keyframes`
  50% { opacity: 1; }
`;

export type VolumeBarProps = {
  label: string;
  percent: number;
  disabled?: boolean;
  onPress: () => void;
  onChange: (percent: number) => void;
};

export const VolumeBar: FC<VolumeBarProps> = (props) => {
  const { label, percent, disabled = false, onPress, onChange } = props;
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const { stop, hintCall, strikes } = useVolumeStop(percent);
  const hinted = hintCall !== undefined;
  const color = percent > volumeFullPercent ? 'warning.main' : 'primary.main';

  const startDrag = useEffectEvent(
    (element: HTMLElement, event: PointerEvent) => {
      const { left, width } = element.getBoundingClientRect();
      const scale = width / volumeBarWidth;
      const pressed = (event.clientX - left) / scale;
      const thumb = placeOf(percent);
      const grip =
        Math.abs(thumb - pressed) <= thumbReach ? thumb - pressed : 0;
      const drag = stop.begin(percent, pressed > overLeft);
      let last = percent;
      const follow = (clientX: number) => {
        const place = (clientX - left) / scale + grip;
        const next = drag(percentAt(place), (place - overLeft) * scale);
        if (next === last) {
          return;
        }
        playVolumeTick(last, next);
        last = next;
        onChange(next);
      };
      const release = () => {
        setHeld(false);
        stop.release();
      };
      onPress();
      setHeld(true);
      element.focus({ preventScroll: true });
      follow(event.clientX);
      return {
        move: (moved: PointerEvent) => {
          follow(moved.clientX);
        },
        end: release,
        cancel: release,
      };
    },
  );

  useEffect(() => {
    const element = ref.current;
    if (!element || disabled) return;
    const drag = createPointerDrag(element, (event) =>
      startDrag(element, event),
    );
    return drag.dispose;
  }, [disabled]);

  return (
    <Box
      ref={ref}
      role='slider'
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={volumeMostPercent}
      aria-valuenow={percent}
      aria-valuetext={`${percent}%`}
      aria-disabled={disabled}
      onKeyDown={(event) => {
        const next = disabled ? undefined : pressVolumeKey(percent, event);
        if (next === undefined) return;
        event.preventDefault();
        if (next === percent) return;
        playVolumeTick(percent, next);
        onChange(next);
      }}
      sx={{
        position: 'relative',
        height: 24,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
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
          ...getNotchedMask(volumeFullPercent, volumeTickEvery),
        }}
      >
        <Box
          style={{ width: `${Math.min(percent, volumeFullPercent)}%` }}
          sx={{ height: '100%', bgcolor: 'primary.main' }}
        />
      </Box>
      <Box
        sx={{
          position: 'absolute',
          top: '50%',
          left: toShare(overLeft),
          width: toShare(overWidth),
          height: hinted ? 16 : 4,
          transform: 'translateY(-50%)',
          borderRadius: hinted ? 2 : 0.5,
          overflow: 'hidden',
          ...(hinted
            ? undefined
            : getNotchedMask(overPercent, volumeTickEvery)),
        }}
      >
        <Box
          key={hintCall}
          sx={{
            position: 'absolute',
            inset: 0,
            bgcolor: 'warning.main',
            opacity: hinted ? 0.6 : 0.28,
            animation: hinted ? `${callOver} 500ms ease-in-out 2` : undefined,
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        />
        <Box
          style={{
            width: `${(Math.max(percent - volumeFullPercent, 0) / overPercent) * 100}%`,
          }}
          sx={{
            position: 'relative',
            height: '100%',
            bgcolor: 'warning.main',
          }}
        />
      </Box>
      <Box
        key={strikes}
        sx={{
          position: 'absolute',
          top: 'calc(50% - 12px)',
          left: toShare(fullWidth + gapWidth / 2),
          width: 2,
          height: 24,
          ml: '-1px',
          borderRadius: 0.25,
          bgcolor: 'text.disabled',
          animation: strikes > 0 ? `${strike} 300ms` : undefined,
        }}
      />
      {hinted && (
        <Typography
          variant='caption'
          noWrap
          sx={{
            position: 'absolute',
            right: `calc(100% - ${toShare(fullWidth)} + 8px)`,
            bottom: 'calc(50% + 4px)',
            color: 'warning.main',
            fontWeight: 500,
            lineHeight: 1.2,
            pointerEvents: 'none',
          }}
        >
          {t('pages.project.mix.yellowPart')}
        </Typography>
      )}
      <BarThumb place={placeOf(percent)} color={color} held={held} />
    </Box>
  );
};
