import { Alert } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useLoopCount } from '../loop/LoopCount.js';

export const SpeakerTakeNotice: FC = () => {
  const { t } = useTranslation();
  const speakerTake = useEngineStore(
    (state) => isRecording(state) && state.voiceLevel.songReachesMicrophone,
  );
  const looping = useEngineStore((state) => state.range !== undefined);
  const counting = useLoopCount() !== undefined;
  const [closed, setClosed] = useState(false);
  if (closed && !speakerTake && !looping) {
    setClosed(false);
  }

  if (!speakerTake || counting || closed) {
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
