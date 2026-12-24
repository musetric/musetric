import { Divider } from '@mui/material';
import { canHearVoice } from '@musetric/engine';
import { type FC, useState } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { OwnVoiceReverb } from './OwnVoiceReverb.js';
import { OwnVoiceSlider } from './OwnVoiceSlider.js';

export const OwnVoiceRows: FC = () => {
  const hearable = useEngineStore(canHearVoice);
  const [stood, setStood] = useState(hearable);
  if (hearable && !stood) {
    setStood(true);
  }

  if (!stood) {
    return undefined;
  }
  return (
    <>
      <Divider />
      <OwnVoiceSlider />
      <OwnVoiceReverb />
    </>
  );
};
