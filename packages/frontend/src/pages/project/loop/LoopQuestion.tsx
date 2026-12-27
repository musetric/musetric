import { Button, Stack, Typography } from '@mui/material';
import { getActiveRecording } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { PickerWindow } from '../../../components/window/PickerWindow.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { type LoopNext, useProjectStore } from '../store.js';
import { dropTries, keepChosenTry } from './loopActions.js';
import { formatLoopTime } from './loopRange.js';
import { getChosenTry } from './loopTryName.js';

const answerSx = { height: 40, borderRadius: 4, fontSize: 14 } as const;

const getWhatThen = (t: TFunction, next: LoopNext | undefined): string => {
  if (!next || next.kind === 'stay') {
    return t('pages.project.loop.askThen');
  }
  if (next.kind === 'away') {
    return t('pages.project.loop.askThenLeave');
  }
  if (next.kind === 'reload') {
    return t('pages.project.loop.askThenReload');
  }
  if (next.kind === 'close') {
    return t('pages.project.loop.askThenClose');
  }
  if (next.kind === 'recording') {
    return next.name === undefined
      ? t('pages.project.loop.askThenNew')
      : t('pages.project.loop.askThenOpen', { recording: next.name });
  }
  const { sampleRate } = engine.opened;
  return t('pages.project.loop.askThenGo', {
    from: formatLoopTime(next.range.fromFrame / sampleRate),
    to: formatLoopTime(next.range.toFrame / sampleRate),
  });
};

export type LoopQuestionProps = {
  anchorEl?: Element | null;
};

export const LoopQuestion: FC<LoopQuestionProps> = (props) => {
  const { anchorEl } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const leaving = useProjectStore((state) => state.loopLeaving);
  const setLoopLeaving = useProjectStore((state) => state.setLoopLeaving);
  const number = useEngineStore((state) => getChosenTry(state)?.number);
  const recording = useEngineStore((state) => getActiveRecording(state)?.name);

  if (leaving?.phase !== 'asked' || !anchorEl) {
    return undefined;
  }

  return (
    <PickerWindow
      title={t('pages.project.loop.ask', { recording })}
      anchorEl={anchorEl}
      placement={pickerPlacements.top}
      contentWidth={248}
      onClose={() => {
        setLoopLeaving(undefined);
      }}
    >
      <Stack sx={{ gap: 2 }}>
        {number !== undefined && (
          <Button
            variant='contained'
            sx={answerSx}
            onClick={() => {
              void keepChosenTry(projectId);
            }}
          >
            {t('pages.project.loop.keepTry', { number })}
          </Button>
        )}
        <Button
          variant={number === undefined ? 'contained' : 'text'}
          onClick={dropTries}
          sx={[answerSx, number !== undefined && { bgcolor: 'action.hover' }]}
        >
          {t('pages.project.loop.keepOriginal')}
        </Button>
        <Typography
          variant='caption'
          sx={{ color: 'text.secondary', textAlign: 'center' }}
        >
          {getWhatThen(t, leaving.next)}
        </Typography>
      </Stack>
    </PickerWindow>
  );
};
