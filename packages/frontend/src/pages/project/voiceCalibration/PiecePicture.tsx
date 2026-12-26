import { Box } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { followSeconds } from '../count/followSeconds.js';
import { openWaveCanvas } from '../waves/waveBars.js';
import { type DrawnPiece, drawPiece } from './drawPiece.js';

export type PiecePictureProps = {
  drawn: DrawnPiece;
  cursor?: 'playing' | 'writing';
};

export const PiecePicture: FC<PiecePictureProps> = (props) => {
  const { drawn, cursor } = props;
  const { t } = useTranslation();
  const { palette } = useTheme();
  const ref = useRef<HTMLCanvasElement>(null);
  const cursorColor = {
    playing: palette.common.white,
    writing: palette.error.main,
  };
  const color = cursor && cursorColor[cursor];

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return undefined;
    }
    let shown = 0;
    const draw = () => {
      const canvas = openWaveCanvas(element);
      if (canvas) {
        drawPiece(canvas, drawn, color ? { seconds: shown, color } : undefined);
      }
    };
    const unsubscribes = [
      followSeconds((seconds) => {
        shown = seconds;
        draw();
      }),
      subscribeResizeObserver(element, draw),
    ];
    element.addEventListener('contextrestored', draw);
    return () => {
      element.removeEventListener('contextrestored', draw);
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [drawn, color]);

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
