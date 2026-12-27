import { Box, Slider } from '@mui/material';
import { createPointerDrag } from '@musetric/interaction';
import { type FC, type Ref, useEffect, useEffectEvent, useRef } from 'react';
import { HandleNumber } from './HandleNumber.js';
import { type HandleScale, holdHandle, pressRail } from './handleScale.js';
import { HandleTicks } from './HandleTicks.js';

const largeStep = 10;
const dimOpacity = 0.4;
const dimTicksOpacity = 0.6;

export type HandleShown = {
  text: string;
  unit: string;
  hidden?: boolean;
};

export type ScaleHandleProps = {
  label: string;
  scale: HandleScale;
  value: number;
  shown: HandleShown;
  numberRef?: Ref<HTMLDivElement>;
  good: boolean;
  glideMs?: number;
  onTurn?: (value: number) => void;
  onHold?: (held: boolean) => void;
};

export const ScaleHandle: FC<ScaleHandleProps> = (props) => {
  const { label, scale, value, shown, good, glideMs = 0 } = props;
  const { numberRef, onTurn, onHold } = props;
  const { min, max, mark } = scale;
  const railRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dim = onTurn === undefined;
  const turned = mark !== undefined && value !== mark.value;

  const turn = useEffectEvent((next: number) => {
    onTurn?.(next);
  });
  const readHandled = useEffectEvent(() => ({ value, mark: mark?.value }));
  const tellHold = useEffectEvent((held: boolean) => {
    onHold?.(held);
  });
  const press = useEffectEvent((event: PointerEvent, rail: HTMLElement) => {
    if (!onTurn) {
      return undefined;
    }
    const { left, width } = rail.getBoundingClientRect();
    const pressed = pressRail(scale, value, { x: event.clientX - left, width });
    const { liftTo } = pressed;
    tellHold(true);
    if (pressed.value !== value) {
      turn(pressed.value);
    }
    const session = holdHandle(event, scale, {
      unitsPerPixel: (max - min) / width,
      onMark: pressed.onMark,
      readHandled,
      onTurn: turn,
      onLift: () => {
        if (liftTo !== undefined && liftTo !== pressed.value) {
          turn(liftTo);
        }
      },
    });
    const letGo = () => {
      tellHold(false);
    };
    return {
      move: session.move,
      end: () => {
        session.end?.();
        letGo();
        inputRef.current?.focus({ preventScroll: true });
      },
      cancel: letGo,
    };
  });

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) {
      return undefined;
    }
    return createPointerDrag(rail, (event) => press(event, rail)).dispose;
  }, []);

  return (
    <Box>
      <HandleNumber
        ref={numberRef}
        text={shown.text}
        unit={shown.unit}
        color={turned ? 'primary' : 'textPrimary'}
        sx={{
          opacity: dim ? dimOpacity : undefined,
          visibility: shown.hidden ? 'hidden' : undefined,
        }}
      />
      <Box ref={railRef} sx={{ mt: 2, cursor: dim ? undefined : 'pointer' }}>
        <Box sx={{ opacity: dim ? dimTicksOpacity : undefined }}>
          <HandleTicks scale={scale} />
        </Box>
        <Slider
          aria-label={label}
          getAriaValueText={() => `${shown.text} ${shown.unit}`}
          color={good ? 'success' : 'primary'}
          disabled={dim}
          min={min}
          max={max}
          step={1}
          shiftStep={largeStep}
          value={value}
          slotProps={{ input: { ref: inputRef } }}
          onChange={(_, next) => {
            onHold?.(true);
            onTurn?.(next);
            onHold?.(false);
          }}
          sx={{
            display: 'block',
            pointerEvents: 'none',
            height: 8,
            p: '8px 0 14px',
            '& .MuiSlider-rail': { bgcolor: 'action.selected', opacity: 1 },
            '& .MuiSlider-track': { border: 'none' },
            '& .MuiSlider-thumb': {
              width: 16,
              height: 16,
              '&::before': { width: '100%', height: '100%' },
            },
            '& .MuiSlider-track, & .MuiSlider-thumb': {
              transitionProperty: 'left, width',
              transitionDuration: `${glideMs}ms`,
              transitionTimingFunction: 'cubic-bezier(0.65, 0, 0.35, 1)',
            },
            '@media (pointer: coarse)': { p: '8px 0 14px' },
          }}
        />
      </Box>
    </Box>
  );
};
