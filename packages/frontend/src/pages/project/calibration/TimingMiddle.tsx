import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import ReplayRoundedIcon from '@mui/icons-material/ReplayRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { Box, Button, Stack } from '@mui/material';
import { type FC, type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import {
  CalibrationSlider,
  type CalibrationSliderProps,
} from './CalibrationSlider.js';
import { CalibrationVolume } from './CalibrationVolume.js';
import { TimingPicture } from './picture/TimingPicture.js';
import { type TimingScene } from './picture/timingStory.js';
import { createVoiceLevels } from './picture/voiceLevels.js';
import { type CalibrationPhase } from './useCalibrationFlow.js';
import { type LastTake } from './useLastTake.js';

const getScene = (phase: CalibrationPhase, sung: boolean): TimingScene => {
  if (phase === 'ask') {
    return 'ask';
  }
  if (phase === 'measuring') {
    return 'run';
  }
  if (phase === 'done') {
    return 'met';
  }
  if (phase === 'byHand') {
    return sung ? 'take' : 'hand';
  }
  return 'failed';
};

const ListenButton: FC<
  Pick<LastTake, 'listening' | 'canListen' | 'listen' | 'stop'>
> = (props) => {
  const { listening, canListen, listen, stop } = props;
  const { t } = useTranslation();
  return (
    <Button
      disabled={!canListen}
      startIcon={listening ? <StopRoundedIcon /> : <PlayArrowRoundedIcon />}
      onClick={() => {
        if (listening) {
          void stop();
        } else {
          listen();
        }
      }}
    >
      {listening
        ? t('pages.project.calibration.lastTake.stop')
        : t('pages.project.calibration.lastTake.listen')}
    </Button>
  );
};

export type TimingMiddleProps = {
  phase: CalibrationPhase;
  figure: ReactNode;
  number: CalibrationSliderProps;
  lastTake?: LastTake;
  onAgain?: () => void;
};

export const TimingMiddle: FC<TimingMiddleProps> = (props) => {
  const { phase, figure, number, lastTake, onAgain } = props;
  const { t } = useTranslation();
  const byHand = phase === 'byHand';
  const piece = lastTake?.piece;
  const levels = useMemo(
    () => piece && createVoiceLevels(piece, engine.opened.sampleRate),
    [piece],
  );
  const scene = getScene(phase, levels !== undefined);
  const labels: Partial<Record<TimingScene, string>> = {
    met: t('pages.project.calibration.waves.met', { late: number.text }),
    hand: t('pages.project.calibration.waves.apart', { late: number.text }),
    take: t('pages.project.calibration.lastTake.waves'),
  };

  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Box sx={{ flex: '1 1 0', minHeight: 0 }}>
        <TimingPicture
          scene={scene}
          aside={phase === 'silent'}
          label={labels[scene]}
          voices={
            levels &&
            lastTake && {
              ...levels,
              laterSeconds: lastTake.laterSeconds,
              listening: lastTake.listening,
            }
          }
          pull={
            byHand
              ? {
                  value: number.value,
                  perSecond: lastTake ? -1000 / lastTake.tempoRatio : 1000,
                  onChange: number.onChange,
                }
              : undefined
          }
          figure={figure}
        />
      </Box>
      <Stack sx={{ flex: 'none', height: 92, alignItems: 'center' }}>
        {byHand && <CalibrationSlider {...number} mark={lastTake?.fittingMs} />}
        {byHand && lastTake && <ListenButton {...lastTake} />}
        {phase === 'done' && onAgain && (
          <Button startIcon={<ReplayRoundedIcon />} onClick={onAgain}>
            {t('pages.project.calibration.again')}
          </Button>
        )}
        {phase !== 'done' && !byHand && (
          <Stack
            direction='row'
            sx={{ gap: 3, alignItems: 'center', width: '100%', height: 48 }}
          >
            <CalibrationVolume phase={phase} />
          </Stack>
        )}
      </Stack>
    </Stack>
  );
};
