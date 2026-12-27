import { Stack } from '@mui/material';
import { type FC } from 'react';
import { CalibrationVolume } from './CalibrationVolume.js';
import { lowFrame } from './frameSizes.js';
import { PlayStopButton } from './PlayStopButton.js';
import { type OutputVolumeControl } from './useOutputVolume.js';

export type TimingSoundProps = {
  playing: boolean;
  onPlay: () => void;
  volume: OutputVolumeControl;
};

export const TimingSound: FC<TimingSoundProps> = (props) => {
  const { playing, onPlay, volume } = props;
  const { outputVolume, setVolume } = volume;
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
      {outputVolume && (
        <CalibrationVolume outputVolume={outputVolume} onChange={setVolume} />
      )}
      <PlayStopButton playing={playing} onPress={onPlay} />
    </Stack>
  );
};
