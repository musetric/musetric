import { Box, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { isTryRunning } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { followSeconds } from '../count/followSeconds.js';
import { openWaveCanvas } from '../waves/waveBars.js';
import { type DrawnPiece, drawPiece } from './drawPiece.js';
import { createPieceMotion } from './pieceMotion.js';
import { type VoiceCalibration } from './voiceCalibration.js';

const isSinging = (calibration: VoiceCalibration): boolean =>
  calibration.store.getState().step === 'singing' &&
  isTryRunning(engine.store.get());

export type PiecePictureProps = {
  calibration: VoiceCalibration;
  drawn: DrawnPiece;
  withCursor: boolean;
};

export const PiecePicture: FC<PiecePictureProps> = (props) => {
  const { calibration, drawn, withCursor } = props;
  const { t } = useTranslation();
  const { palette, typography } = useTheme();
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [motion] = useState(createPieceMotion);
  const ref = useRef<HTMLCanvasElement>(null);
  const { white, black } = palette.common;
  const red = palette.error.main;
  const font = String(typography.fontFamily);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return undefined;
    }
    let seconds = 0;
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      const canvas = openWaveCanvas(element);
      if (!canvas) {
        return;
      }
      const shown = motion.move({
        piece: drawn.piece,
        sung: drawn.sung,
        running: isSinging(calibration),
        still,
        seconds,
        width: canvas.width,
        nowMs: performance.now(),
      });
      drawPiece(canvas, drawn, shown, {
        figure: white,
        figureShadow: black,
        font,
        start: red,
        cursor: withCursor ? white : undefined,
        still,
      });
      if (shown.gliding) {
        frame = requestAnimationFrame(draw);
      }
    };
    const unsubscribes = [
      followSeconds((next) => {
        seconds = next;
        draw();
      }),
      subscribeResizeObserver(element, draw),
    ];
    element.addEventListener('contextrestored', draw);
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener('contextrestored', draw);
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [calibration, drawn, withCursor, still, motion, white, black, red, font]);

  return (
    <Box
      ref={ref}
      component='canvas'
      role='img'
      aria-label={t('pages.project.voiceCalibration.waves')}
      sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
    />
  );
};
