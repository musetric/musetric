import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { IconButton, Stack } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { CalibrationVolume } from './CalibrationVolume.js';
import { lowFrame } from './frameSizes.js';
import { type OutputVolumeControl } from './useOutputVolume.js';

export type TimingSoundProps = {
  playing: boolean;
  onPlay: () => void;
  volume: OutputVolumeControl;
};

export const TimingSound: FC<TimingSoundProps> = (props) => {
  const { playing, onPlay, volume } = props;
  const { outputVolume, setVolume } = volume;
  const { t } = useTranslation();
  return (
    <Stack
      direction='row'
      sx={{
        height: 52,
        alignItems: 'center',
        gap: 3,
        [lowFrame]: { height: 44 },
      }}
    >
      <IconButton
        aria-label={
          playing
            ? t('pages.project.player.controls.stop')
            : t('pages.project.player.controls.play')
        }
        onClick={onPlay}
        sx={{ width: 40, height: 40, bgcolor: 'action.selected' }}
      >
        {playing ? <StopRoundedIcon /> : <PlayArrowRoundedIcon />}
      </IconButton>
      {outputVolume && (
        <CalibrationVolume outputVolume={outputVolume} onChange={setVolume} />
      )}
    </Stack>
  );
};
