import CloseIcon from '@mui/icons-material/Close';
import HeadphonesIcon from '@mui/icons-material/Headphones';
import { Alert, Button, IconButton } from '@mui/material';
import {
  canHearVoice,
  type EngineState,
  getOutputKind,
  isPlaying,
  isRecording,
} from '@musetric/engine';
import { type FC, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { ownVoice } from './ownVoice.js';
import { useOwnVoiceKnown } from './ownVoiceKnown.js';

const mayInvite = (state: EngineState) =>
  getOutputKind(state) !== undefined &&
  canHearVoice(state) &&
  state.monitoring.status === 'off' &&
  !isPlaying(state) &&
  !isRecording(state) &&
  !state.calibrating;

export const OwnVoiceInvite: FC = () => {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const invitable = useEngineStore(mayInvite);
  const waits = useProjectStore(
    (state) =>
      state.audioSettingsOpen ||
      state.mixAnchorEl !== undefined ||
      state.openedPlace !== undefined,
  );
  const may = invitable && !waits;
  const known = useOwnVoiceKnown((state) => state.known);
  const setKnown = useOwnVoiceKnown((state) => state.setKnown);
  const [shown, setShown] = useState(false);
  if (shown && !may) {
    setShown(false);
  }
  const open = may && (shown || !known);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setShown(true);
        setKnown();
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [open, setKnown]);

  if (!open) {
    return undefined;
  }
  return (
    <Alert
      ref={ref}
      severity='info'
      icon={<HeadphonesIcon fontSize='inherit' />}
      action={
        <>
          <Button
            color='inherit'
            size='small'
            sx={{ whiteSpace: 'nowrap' }}
            onClick={() => {
              setShown(false);
              ownVoice.openMix();
            }}
          >
            {t('pages.project.mix.invite.turnOn')}
          </Button>
          <IconButton
            size='small'
            color='inherit'
            aria-label={t('pages.project.mix.invite.close')}
            onClick={() => {
              setShown(false);
            }}
          >
            <CloseIcon fontSize='small' />
          </IconButton>
        </>
      }
    >
      {t('pages.project.mix.invite.message')}
    </Alert>
  );
};
