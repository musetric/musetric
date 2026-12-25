import { Snackbar, Stack, type SxProps } from '@mui/material';
import { type api } from '@musetric/api';
import { type FC } from 'react';
import { createPortal } from 'react-dom';
import {
  ReceivedSongAlert,
  ReceivedSongFailedAlert,
} from '../../app/ReceivedSongNotice.js';
import { useEngineStore } from '../../engine/useEngineStore.js';
import { ProcessingFailedAlert } from '../processing/ProcessingFailedNotice.js';
import { CalibrationOutputChangeNotice } from './calibration/CalibrationOutputChangeNotice.js';
import { OctaveNotice } from './key/OctaveNotice.js';
import { LoopKeepFailedNotice } from './loop/LoopKeepFailedNotice.js';
import { OwnVoiceInvite } from './mix/OwnVoiceInvite.js';
import { OwnVoiceNotice } from './mix/OwnVoiceNotice.js';
import { useUnheardVoice } from './mix/useUnheardVoice.js';
import { PlayerFailedNotice } from './player/PlayerFailedNotice.js';
import { RealtimeNotice } from './RealtimeNotice.js';
import { AfterTakeNotice } from './recording/afterTake/AfterTakeNotice.js';
import { TakeCorrectedNotice } from './recording/afterTake/TakeCorrectedNotice.js';
import { MicrophonePreparingNotice } from './recording/MicrophonePreparingNotice.js';
import { RecordingFailedNotice } from './recording/RecordingFailedNotice.js';
import { SpeakerTakeNotice } from './recording/SpeakerTakeNotice.js';
import { TakeBackgroundNotice } from './recording/TakeBackgroundNotice.js';
import { TakeLostNotice } from './recording/TakeLostNotice.js';
import { TakeMovedNotice } from './recording/TakeMovedNotice.js';
import { TakeRefusedNotice } from './recording/TakeRefusedNotice.js';
import { UnsavedTakes } from './recording/UnsavedTakes.js';
import { WhileSingingNotice } from './recording/whileSinging/WhileSingingNotice.js';
import { SongGoneNotice } from './SongGoneNotice.js';
import { useProjectStore } from './store.js';
import { useNoticeLayer } from './useNoticeLayer.js';

const oneAtATime: SxProps = {
  '& > :not(:first-of-type)': { display: 'none' },
  '&:not(:empty) + *': { display: 'none' },
};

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
  const takeEndedInBackground = useProjectStore(
    (state) => state.takeEndedInBackground,
  );
  const loopKeepFailed = useProjectStore(
    (state) => state.loopLeaving?.phase === 'failed',
  );
  const calibrationOutputChange = useProjectStore(
    (state) => state.calibrationOutputChange,
  );
  const movedTake = useProjectStore((state) => state.movedTake);
  const correctedTake = useProjectStore((state) => state.correctedTake);
  const placeOpened = useProjectStore(
    (state) => state.openedPlace !== undefined,
  );

  const unheardVoice = useUnheardVoice();
  const ownVoice = unheardVoice && <OwnVoiceNotice {...unheardVoice} />;

  const { layer, failuresRef } = useNoticeLayer();

  return createPortal(
    <Snackbar
      open
      anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      sx={{
        visibility: placeOpened ? 'hidden' : undefined,
        top: {
          xs: 'max(8px, env(safe-area-inset-top))',
          sm: 'max(44px, env(safe-area-inset-top))',
        },
      }}
    >
      <Stack>
        <Stack ref={failuresRef} sx={oneAtATime}>
          <RealtimeNotice />
          <MicrophonePreparingNotice />
          {playerFailed && <PlayerFailedNotice />}
          {takeRefused && <TakeRefusedNotice />}
          {loopKeepFailed && <LoopKeepFailedNotice />}
          <RecordingFailedNotice />
          {takeEndedInBackground && <TakeBackgroundNotice />}
          <UnsavedTakes />
          {takeLost && <TakeLostNotice />}
          <SongGoneNotice />
          <ProcessingFailedAlert />
          <ReceivedSongFailedAlert />
          {unheardVoice?.failure && ownVoice}
        </Stack>
        <Stack sx={oneAtATime}>
          <ReceivedSongAlert />
          {!unheardVoice?.failure && ownVoice}
          {movedTake && <TakeMovedNotice moved={movedTake} />}
          {correctedTake && <TakeCorrectedNotice corrected={correctedTake} />}
          <WhileSingingNotice project={project} />
          <OctaveNotice />
          <AfterTakeNotice project={project} />
          {calibrationOutputChange && (
            <CalibrationOutputChangeNotice change={calibrationOutputChange} />
          )}
          <SpeakerTakeNotice />
          <OwnVoiceInvite />
        </Stack>
      </Stack>
    </Snackbar>,
    layer,
  );
};
