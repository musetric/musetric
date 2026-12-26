import CloseIcon from '@mui/icons-material/Close';
import { Alert, Button, IconButton } from '@mui/material';
import { isPlaying } from '@musetric/engine';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { OctaveHintText, type OctaveHintTextProps } from './OctaveHintText.js';

const seenEnoughMs = 10_000;
const lookEveryMs = 250;

export const OctaveOffer: FC<OctaveHintTextProps> = (props) => {
  const { octave } = props;
  const { t } = useTranslation();
  const playing = useEngineStore(isPlaying);
  const alertRef = useRef<HTMLDivElement>(null);
  const seenMsRef = useRef(0);

  useEffect(() => {
    if (!playing) {
      return undefined;
    }
    const timer = setInterval(() => {
      if (!alertRef.current?.checkVisibility({ visibilityProperty: true })) {
        return;
      }
      seenMsRef.current += lookEveryMs;
      if (seenMsRef.current >= seenEnoughMs) {
        engine.voiceOctave.passNotice();
      }
    }, lookEveryMs);
    return () => {
      clearInterval(timer);
    };
  }, [playing]);

  return (
    <Alert
      ref={alertRef}
      severity='info'
      action={
        <>
          <Button
            color='inherit'
            size='small'
            sx={{ whiteSpace: 'nowrap' }}
            onClick={() => {
              void engine.voiceOctave.shiftNotes();
            }}
          >
            {octave === 0
              ? t('pages.project.octaveHint.shiftBack')
              : t('pages.project.octaveHint.shift')}
          </Button>
          <IconButton
            size='small'
            color='inherit'
            aria-label={t('pages.project.octaveHint.close')}
            onClick={() => {
              engine.voiceOctave.closeNotice();
            }}
          >
            <CloseIcon fontSize='small' />
          </IconButton>
        </>
      }
    >
      <OctaveHintText {...props} />
    </Alert>
  );
};
