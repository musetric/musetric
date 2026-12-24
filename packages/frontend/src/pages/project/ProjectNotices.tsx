import { Snackbar, Stack } from '@mui/material';
import { type api } from '@musetric/api';
import { isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useEngineStore } from '../../engine/useEngineStore.js';
import { CalibrationOutputChangeNotice } from './calibration/CalibrationOutputChangeNotice.js';
import { LoopKeepFailedNotice } from './loop/LoopKeepFailedNotice.js';
import { PlayerFailedNotice } from './player/PlayerFailedNotice.js';
import { RealtimeNotice } from './RealtimeNotice.js';
import { AfterTakeNotice } from './recording/afterTake/AfterTakeNotice.js';
import { MicrophonePreparingNotice } from './recording/MicrophonePreparingNotice.js';
import { SpeakerTakeNotice } from './recording/SpeakerTakeNotice.js';
import { TakeBackgroundNotice } from './recording/TakeBackgroundNotice.js';
import { TakeLostNotice } from './recording/TakeLostNotice.js';
import { TakeRefusedNotice } from './recording/TakeRefusedNotice.js';
import { UnsavedTakes } from './recording/UnsavedTakes.js';
import { useProjectStore } from './store.js';

export type ProjectNoticesProps = {
  project: api.project.Item;
};

export const ProjectNotices: FC<ProjectNoticesProps> = (props) => {
  const { project } = props;
  const playerFailed = useEngineStore(
    (state) => state.statuses.player === 'error' || state.outputClosed,
  );
  const takeRefused = useEngineStore(
    (state) => state.takeRefusal !== undefined,
  );
  const takeLost = useEngineStore((state) => state.takeLostSeconds > 0);
  const speakerTake = useEngineStore(
    (state) => isRecording(state) && state.voiceLevel.songReachesMicrophone,
  );
  const takeEndedInBackground = useProjectStore(
    (state) => state.takeEndedInBackground,
  );
  const loopKeepFailed = useProjectStore(
    (state) => state.loopLeaving?.phase === 'failed',
  );
  const calibrationOutputChange = useProjectStore(
    (state) => state.calibrationOutputChange,
  );

  return (
    <Snackbar
      open
      anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      sx={{
        top: {
          xs: 'max(8px, env(safe-area-inset-top))',
          sm: 'max(44px, env(safe-area-inset-top))',
        },
      }}
    >
      <Stack
        sx={{
          flexDirection: 'column',
          '& > :not(:first-of-type)': { display: 'none' },
        }}
      >
        <RealtimeNotice />
        <MicrophonePreparingNotice />
        {playerFailed && <PlayerFailedNotice />}
        {takeRefused && <TakeRefusedNotice />}
        {loopKeepFailed && <LoopKeepFailedNotice />}
        {takeEndedInBackground && <TakeBackgroundNotice />}
        <UnsavedTakes />
        {takeLost && <TakeLostNotice />}
        <AfterTakeNotice project={project} />
        {calibrationOutputChange && (
          <CalibrationOutputChangeNotice change={calibrationOutputChange} />
        )}
        {speakerTake && <SpeakerTakeNotice />}
      </Stack>
    </Snackbar>
  );
};
