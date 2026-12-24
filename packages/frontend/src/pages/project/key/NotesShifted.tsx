import { Alert, Button } from '@mui/material';
import { type OctaveHint } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';

export type NotesShiftedProps = {
  octave: OctaveHint['octave'];
};

export const NotesShifted: FC<NotesShiftedProps> = (props) => {
  const { octave } = props;
  const { t } = useTranslation();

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
      {octave < 0
        ? t('pages.project.octaveHint.shiftedLower')
        : t('pages.project.octaveHint.shiftedHigher')}
    </Alert>
  );
};
