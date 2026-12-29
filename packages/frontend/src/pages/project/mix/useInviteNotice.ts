import HeadphonesIcon from '@mui/icons-material/Headphones';
import {
  canHearVoice,
  type EngineState,
  getOutputKind,
  isPlaying,
  isRecording,
} from '@musetric/engine';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { ownVoice } from './ownVoice.js';
import { useOwnVoiceKnown } from './ownVoiceKnown.js';

const canInvite = (state: EngineState) =>
  getOutputKind(state) !== undefined &&
  canHearVoice(state) &&
  state.monitoring.status === 'off' &&
  !state.calibrating;

export const useInviteNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const invitable = useEngineStore(canInvite);
  const busy = useEngineStore(
    (state) => isPlaying(state) || isRecording(state),
  );
  const waits = useProjectStore(
    (state) => state.audioSettingsOpen || state.mixAnchorEl !== undefined,
  );
  const known = useOwnVoiceKnown((state) => state.known);
  const may = invitable && !waits;
  const [shown, setShown] = useState(false);
  if (shown && !may) {
    setShown(false);
  }

  if (!may || (!shown && (known || busy))) {
    return undefined;
  }
  return {
    id: 'invite',
    kind: 'tip',
    Icon: HeadphonesIcon,
    title: t('pages.project.mix.invite.title'),
    text: t('pages.project.mix.invite.text'),
    main: {
      name: t('pages.project.mix.invite.turnOn'),
      short: t('pages.project.mix.invite.turnOn'),
      press: ownVoice.openMix,
    },
    onSeen: () => {
      setShown(true);
      useOwnVoiceKnown.getState().setKnown();
    },
    onClose: () => {
      setShown(false);
    },
  };
};
