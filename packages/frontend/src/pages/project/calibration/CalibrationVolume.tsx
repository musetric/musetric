import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { Slider, Typography } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CalibrationPhase } from './useCalibrationFlow.js';
import { useOutputVolume } from './useOutputVolume.js';

const loudEnoughVolume = 1 / 3;

export type CalibrationVolumeProps = {
  phase: CalibrationPhase;
};

export const CalibrationVolume: FC<CalibrationVolumeProps> = (props) => {
  const { phase } = props;
  const { t } = useTranslation();
  const { outputVolume, setVolume } = useOutputVolume();
  const [turnedPhase, setTurnedPhase] = useState<CalibrationPhase>();
  if (!outputVolume) {
    return undefined;
  }
  const { volume, steps } = outputVolume;
  const low = volume < loudEnoughVolume;
  if (!low && phase !== 'quiet' && phase !== turnedPhase) {
    return undefined;
  }
  return (
    <>
      <VolumeUpIcon
        fontSize='small'
        sx={{ color: low ? 'warning.main' : 'text.secondary' }}
      />
      <Slider
        aria-label={t('pages.project.calibration.volume.label')}
        getAriaValueText={(value) =>
          value / steps < loudEnoughVolume
            ? t('pages.project.calibration.volume.low')
            : t('pages.project.calibration.volume.value', {
                value: Math.round((value / steps) * 100),
              })
        }
        size='small'
        min={0}
        max={steps}
        step={1}
        value={Math.round(volume * steps)}
        marks={[{ value: steps * loudEnoughVolume }]}
        color={low ? 'warning' : 'primary'}
        onChange={(_, value) => {
          if (Array.isArray(value)) {
            return;
          }
          setTurnedPhase(phase);
          setVolume(value / steps);
        }}
        sx={{
          flex: 1,
          py: 4,
          '& .MuiSlider-mark': {
            width: 2,
            height: 12,
            bgcolor: 'text.secondary',
          },
        }}
      />
      <Typography
        variant='body2'
        sx={{
          width: 36,
          textAlign: 'right',
          color: low ? 'warning.main' : 'text.primary',
        }}
      >
        {t('pages.project.calibration.volume.value', {
          value: Math.round(volume * 100),
        })}
      </Typography>
    </>
  );
};
