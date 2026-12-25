import { Box } from '@mui/material';
import { isPlaying, isRecording, isTakeWriting } from '@musetric/engine';
import { type FC } from 'react';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PlaybackPlayButton } from './PlaybackPlayButton.js';
import { PlaybackRecordButton } from './PlaybackRecordButton.js';
import { PlaybackStopButton } from './PlaybackStopButton.js';

export const PlaybackControlsButton: FC = () => {
  const frameCount = useEngineStore((state) => state.frameCount);
  const playing = useEngineStore(isPlaying);
  const recording = useEngineStore(isRecording);
  const writing = useEngineClock((clock, state) => isTakeWriting(state, clock));
  const active = playing || recording;
  const playingColor = active ? 'action.selected' : 'action.hover';

  return (
    <Box
      sx={{
        width: 128,
        maxWidth: '100%',
        height: 48,
        px: 1,
        display: 'flex',
        alignItems: 'center',
        borderRadius: 999,
        backgroundColor: writing ? 'error.dark' : playingColor,
        opacity: frameCount ? 1 : 0.5,
        transition: 'background-color 160ms linear',
      }}
    >
      <PlaybackRecordButton />
      {!active && <PlaybackPlayButton />}
      {active && <PlaybackStopButton />}
    </Box>
  );
};
