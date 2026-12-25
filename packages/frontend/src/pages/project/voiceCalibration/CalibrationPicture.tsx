import { Box, Typography } from '@mui/material';
import { type api } from '@musetric/api';
import { isTryWriting } from '@musetric/engine';
import { type FC, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { lowScreen } from '../../../components/lowScreen.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { usePictureLost } from '../../../engine/usePictureLost.js';
import { LoopCountOnPicture } from '../loop/LoopCount.js';
import { useLoopRunUp } from '../loop/useLoopCount.js';
import { useLoopOverview } from '../loop/useLoopOverview.js';
import { pieceArrowWidth } from '../piece/PieceArrow.js';
import { PieceEdges } from '../piece/PieceEdges.js';
import { createCalibrationMoves } from './calibrationPieces.js';
import { PieceWaves } from './PieceWaves.js';
import {
  isSinging,
  type VoiceCalibration,
  type VoiceCalibrationState,
} from './voiceCalibration.js';

const arrowsPlace = { left: 0, lift: 0 };

export type CalibrationPictureProps = {
  calibration: VoiceCalibration;
  state: VoiceCalibrationState;
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
};

export const CalibrationPicture: FC<CalibrationPictureProps> = (props) => {
  const { calibration, state, lead, songGainDb } = props;
  const { step, heard, listening } = state;
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const moves = useMemo(
    () => createCalibrationMoves(calibration),
    [calibration],
  );
  const overview = useLoopOverview(ref, { side: pieceArrowWidth, moves });
  const runUp = useLoopRunUp();
  const pictureLost = usePictureLost();
  const singing = isSinging(step);
  const writing = useEngineClock((clock, song) => isTryWriting(song, clock));
  const legend = [
    {
      label: t('pages.project.voiceCalibration.listen.singer'),
      color: 'rgb(141 141 141)',
      shown: true,
    },
    {
      label: t('pages.project.voiceCalibration.listen.you'),
      color: 'primary.main',
      shown: singing || heard !== undefined,
    },
  ];
  const goBefore = () => {
    calibration.goBeside('before');
  };
  const goAfter = () => {
    calibration.goBeside('after');
  };

  return (
    <Box
      ref={ref}
      sx={{
        position: 'relative',
        flex: 'none',
        height: { xs: 128, sm: 150 },
        [lowScreen]: { height: 108 },
        borderRadius: 2,
        bgcolor: 'background.default',
        overflow: 'hidden',
      }}
    >
      {overview && (
        <>
          <PieceWaves
            key={String(pictureLost)}
            overview={overview}
            lead={lead}
            songGainDb={songGainDb}
            heard={heard}
            singing={singing}
            listening={listening}
          />
          <PieceEdges
            model={overview}
            arrows={arrowsPlace}
            movable={!singing && step !== 'done'}
            color={writing ? 'error.main' : 'primary.main'}
            steps={{
              from: {
                label: t('pages.project.voiceCalibration.piece.before'),
                onStep:
                  !singing && calibration.hasBeside('before')
                    ? goBefore
                    : undefined,
              },
              to: {
                label: t('pages.project.voiceCalibration.piece.after'),
                onStep:
                  !singing && calibration.hasBeside('after')
                    ? goAfter
                    : undefined,
              },
            }}
          />
        </>
      )}
      <Box
        sx={{
          position: 'absolute',
          zIndex: 1,
          left: 6,
          top: 6,
          px: 2,
          py: 0.5,
          display: 'flex',
          gap: 2.5,
          borderRadius: 2.5,
          bgcolor: 'rgba(18, 18, 18, 0.85)',
          pointerEvents: 'none',
        }}
      >
        {legend
          .filter((wave) => wave.shown)
          .map((wave) => (
            <Typography
              key={wave.label}
              variant='caption'
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1.5,
                color: 'text.secondary',
              }}
            >
              <Box
                component='span'
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: 0.5,
                  bgcolor: wave.color,
                }}
              />
              {wave.label}
            </Typography>
          ))}
      </Box>
      <LoopCountOnPicture runUp={runUp} />
    </Box>
  );
};
