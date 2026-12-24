import { Alert } from '@mui/material';
import { isPlaying, isRecording } from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const SpeakerTakeNotice: FC = () => {
  const { t } = useTranslation();
  const looping = useEngineStore((state) => state.range !== undefined);
  const speakerTake = useEngineStore((state) => {
    if (!state.voiceLevel.songReachesMicrophone) {
      return false;
    }
    return state.range
      ? state.loopTries.length > 0 && !state.loopTryPhase && !isPlaying(state)
      : isRecording(state);
  });
  const [closed, setClosed] = useState(false);
  if (closed && !speakerTake && !looping) {
    setClosed(false);
  }

  if (!speakerTake || closed) {
    return undefined;
  }
  return (
    <Alert
      severity='info'
      onClose={() => {
        setClosed(true);
      }}
    >
      {t('pages.project.take.speaker')}
    </Alert>
  );
};
