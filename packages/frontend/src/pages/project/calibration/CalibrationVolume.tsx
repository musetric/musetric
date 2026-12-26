import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { Slider, Typography } from '@mui/material';
import { type EngineOutputVolume } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { loudEnoughVolume } from './useOutputVolume.js';

export type CalibrationVolumeProps = {
  outputVolume: EngineOutputVolume;
  onChange: (volume: number) => void;
};

export const CalibrationVolume: FC<CalibrationVolumeProps> = (props) => {
  const { outputVolume, onChange } = props;
  const { t } = useTranslation();
  const { volume, steps } = outputVolume;
  const low = volume < loudEnoughVolume;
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
          onChange(value / steps);
        }}
        sx={{
          flex: 1,
          py: 4,
          '&.MuiSlider-marked': { mb: 0 },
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
          width: 38,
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
