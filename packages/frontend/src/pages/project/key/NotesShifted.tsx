import { Alert, Button } from '@mui/material';
import { type VoiceOctave } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';

export type NotesShiftedProps = {
  octave: VoiceOctave;
};

export const NotesShifted: FC<NotesShiftedProps> = (props) => {
  const { octave } = props;
  const { t } = useTranslation();
  const shifted: Record<VoiceOctave, string> = {
    [-1]: t('pages.project.octaveHint.shiftedLower'),
    0: t('pages.project.octaveHint.shiftedSame'),
    1: t('pages.project.octaveHint.shiftedHigher'),
  };

  return (
    <Alert
      severity='info'
      action={
        <Button
          color='inherit'
          size='small'
          onClick={() => {
            engine.voiceOctave.undoShift();
          }}
        >
          {t('pages.project.octaveHint.undo')}
        </Button>
      }
    >
      {shifted[octave]}
    </Alert>
  );
};
