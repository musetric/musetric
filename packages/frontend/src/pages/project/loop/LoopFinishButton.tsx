import { Box, Button, Tooltip } from '@mui/material';
import { getActiveRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { getChosenTryNumber } from './chosenTry.js';
import { dropTries, keepChosenTry } from './loopActions.js';
import { formatLoopTime } from './loopRange.js';

export type LoopFinishButtonProps = {
  disabled: boolean;
};

export const LoopFinishButton: FC<LoopFinishButtonProps> = (props) => {
  const { disabled } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const range = useEngineStore((state) => state.range);
  const hasTries = useEngineStore((state) => state.loopTries.length > 0);
  const number = useEngineStore(getChosenTryNumber);
  const recording = useEngineStore((state) => getActiveRecording(state)?.name);

  if (!hasTries || !range) {
    return undefined;
  }

  const { sampleRate } = engine.opened;
  const name =
    number === undefined ? undefined : t('pages.project.loop.try', { number });
  const hint =
    name === undefined
      ? t('pages.project.loop.keepOriginalHint')
      : t('pages.project.loop.keepTryHint', {
          name,
          recording,
          from: formatLoopTime(range.fromFrame / sampleRate),
          to: formatLoopTime(range.toFrame / sampleRate),
        });

  return (
    <Tooltip title={hint}>
      <Box component='span' sx={{ display: 'inline-flex', flexShrink: 0 }}>
        <Button
          size='small'
          variant='contained'
          disabled={disabled}
          onClick={() => {
            if (name === undefined) {
              dropTries();
            } else {
              void keepChosenTry(projectId);
            }
          }}
          sx={{ borderRadius: 4, px: 4, whiteSpace: 'nowrap' }}
        >
          {name === undefined
            ? t('pages.project.loop.keepOriginal')
            : t('pages.project.loop.keepTry', { name })}
        </Button>
      </Box>
    </Tooltip>
  );
};
