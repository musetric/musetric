import SpeakerIcon from '@mui/icons-material/Speaker';
import { type EngineState, isPlaying, isRecording } from '@musetric/engine';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

const singsToSpeaker = (state: EngineState): boolean => {
  if (!state.voiceLevel.songReachesMicrophone || state.songAside) {
    return false;
  }
  return state.range
    ? state.loopTries.length > 0 && !state.loopTryPhase && !isPlaying(state)
    : isRecording(state);
};

export const useSpeakerNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const heard = useEngineStore(singsToSpeaker);
  const [step, setStep] = useState<'unsaid' | 'said' | 'over'>('unsaid');
  if (heard && step === 'unsaid') {
    setStep('said');
  }

  if (step !== 'said') {
    return undefined;
  }
  return {
    id: 'speaker',
    kind: 'tip',
    folded: true,
    Icon: SpeakerIcon,
    title: t('pages.project.take.speaker.title'),
    text: t('pages.project.take.speaker.text'),
    onClose: () => {
      setStep('over');
    },
  };
};
