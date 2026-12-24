import { Box } from '@mui/material';
import { type TakePiece, takePieceStepSeconds } from '@musetric/engine';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import {
  getBarsPath,
  type LevelAt,
  playedColor,
  wavesMiddle,
  wavesSize,
} from './waves.js';

const second = 130;
const center = wavesSize / 2;

const createLevel =
  (levels: number[]): LevelAt =>
  (seconds) =>
    levels[Math.round(seconds / takePieceStepSeconds)] ?? 0;

export type CalibrationTakeWavesProps = {
  piece: TakePiece;
  laterSeconds: number;
  listening: boolean;
  onDrag: (laterSeconds: number) => void;
};

export const CalibrationTakeWaves: FC<CalibrationTakeWavesProps> = (props) => {
  const { piece, laterSeconds, listening, onDrag } = props;
  const { t } = useTranslation();
  const rowRef = useRef<SVGGElement>(null);
  const dragRef = useRef<{ x: number; laterSeconds: number }>(undefined);
  const { sampleRate } = engine.opened;
  const { startFrame, frameCount, leadInFrameCount } = piece;
  const firstFrame = startFrame - leadInFrameCount;
  const wave = {
    start: 0,
    second,
    end: (piece.singer.length * takePieceStepSeconds + 1) * second,
  };

  useEffect(() => {
    const showAt = (frame: number) => {
      const seconds = (frame - firstFrame) / sampleRate;
      rowRef.current?.setAttribute(
        'transform',
        `translate(${center - seconds * second} 0)`,
      );
    };
    if (!listening) {
      showAt(startFrame + frameCount / 2);
      return undefined;
    }
    let frame = 0;
    const follow = () => {
      showAt(engine.position.read());
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [listening, startFrame, frameCount, firstFrame, sampleRate]);

  return (
    <Box
      component='svg'
      viewBox={`0 0 ${wavesSize} ${wavesSize}`}
      role='img'
      aria-label={t('pages.project.calibration.lastTake.waves')}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { x: event.clientX, laterSeconds };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (drag) {
          const { width } = event.currentTarget.getBoundingClientRect();
          const moved = ((event.clientX - drag.x) / width) * wavesSize;
          onDrag(drag.laterSeconds + moved / second);
        }
      }}
      onLostPointerCapture={() => {
        dragRef.current = undefined;
      }}
      sx={{
        fill: 'none',
        strokeLinecap: 'round',
        cursor: 'ew-resize',
        touchAction: 'none',
      }}
    >
      <Box
        component='path'
        d={`M0 ${wavesMiddle}H${wavesSize}`}
        sx={(theme) => ({ stroke: theme.palette.text.primary, opacity: 0.18 })}
      />
      <g ref={rowRef}>
        <path
          d={getBarsPath(createLevel(piece.singer), wave)}
          stroke={playedColor}
          strokeWidth={2.6}
        />
        <Box
          component='path'
          d={getBarsPath(createLevel(piece.take), wave)}
          transform={`translate(${laterSeconds * second} 0)`}
          sx={(theme) => ({
            stroke: theme.palette.primary.main,
            strokeWidth: 1.5,
          })}
        />
      </g>
      {listening && (
        <Box
          component='path'
          d={`M${center} 40V${wavesSize}`}
          sx={(theme) => ({
            stroke: theme.palette.text.primary,
            strokeWidth: 1.3,
          })}
        />
      )}
    </Box>
  );
};
