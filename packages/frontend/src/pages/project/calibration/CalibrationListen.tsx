import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { CalibrationLegend } from './CalibrationLegend.js';
import { type LastTake } from './useLastTake.js';

export type CalibrationListenProps = Pick<
  LastTake,
  'listening' | 'canListen' | 'listen' | 'stop'
>;

export const CalibrationListen: FC<CalibrationListenProps> = (props) => {
  const { listening, canListen, listen, stop } = props;
  const { t } = useTranslation();
  return (
    <>
      <IconButton
        size='small'
        disabled={!canListen}
        aria-label={
          listening
            ? t('pages.project.calibration.lastTake.stop')
            : t('pages.project.calibration.lastTake.listen')
        }
        onClick={() => {
          if (listening) {
            void stop();
          } else {
            listen();
          }
        }}
        sx={{ ml: -1.5 }}
      >
        {listening ? (
          <StopRoundedIcon fontSize='small' />
        ) : (
          <PlayArrowRoundedIcon fontSize='small' />
        )}
      </IconButton>
      <CalibrationLegend
        gray={t('pages.project.calibration.lastTake.singer')}
        blue={t('pages.project.calibration.lastTake.you')}
      />
    </>
  );
};
