import { Button, Popover, Stack, Typography } from '@mui/material';
import { getActiveRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { getChosenTryNumber } from './chosenTry.js';
import { closeLoop, keepChosenTry } from './loopActions.js';

const answerSx = { height: 40, borderRadius: 4, fontSize: 14 } as const;

export type LoopQuestionProps = {
  anchorEl?: Element | null;
};

export const LoopQuestion: FC<LoopQuestionProps> = (props) => {
  const { anchorEl } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const asked = useProjectStore((state) => state.loopLeaving === 'asked');
  const setLoopLeaving = useProjectStore((state) => state.setLoopLeaving);
  const number = useEngineStore(getChosenTryNumber);
  const singing = useEngineStore((state) => state.loopTryPhase !== undefined);
  const recording = useEngineStore((state) => getActiveRecording(state)?.name);

  return (
    <Popover
      open={asked}
      anchorEl={anchorEl}
      onClose={() => {
        setLoopLeaving(undefined);
      }}
      transitionDuration={{ exit: 0 }}
      {...pickerPlacements.top}
    >
      <Stack sx={{ width: 232, p: 4, gap: 2 }}>
        <Typography variant='body2'>
          {t('pages.project.loop.ask', { recording })}
        </Typography>
        {number !== undefined && (
          <Button
            variant='contained'
            disabled={singing}
            sx={answerSx}
            onClick={() => {
              void keepChosenTry(projectId);
            }}
          >
            {t('pages.project.loop.keepTry', {
              name: t('pages.project.loop.try', { number }),
            })}
          </Button>
        )}
        <Button
          variant={number === undefined ? 'contained' : 'text'}
          onClick={closeLoop}
          sx={[answerSx, number !== undefined && { bgcolor: 'action.hover' }]}
        >
          {t('pages.project.loop.keepOriginal')}
        </Button>
        <Typography
          variant='caption'
          sx={{ color: 'text.secondary', textAlign: 'center' }}
        >
          {t('pages.project.loop.askThen')}
        </Typography>
      </Stack>
    </Popover>
  );
};
