import { Box, Button, Tooltip } from '@mui/material';
import { getActiveRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useSingleRow } from '../player/singleRow.js';
import { dropTries, keepChosenTry } from './loopActions.js';
import { formatLoopTime } from './loopRange.js';
import { getChosenTry } from './loopTryName.js';

const beside = { height: 36, px: 2, borderRadius: 4, fontSize: 14 } as const;

const instead = {
  height: 40,
  p: 0,
  borderRadius: 2.5,
  fontSize: 13,
  lineHeight: '15px',
} as const;

export type LoopKeepButtonProps = {
  disabled: boolean;
};

export const LoopKeepButton: FC<LoopKeepButtonProps> = (props) => {
  const { disabled } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const singleRow = useSingleRow();
  const range = useEngineStore((state) => state.range);
  const hasTries = useEngineStore((state) => state.loopTries.length > 0);
  const number = useEngineStore((state) => getChosenTry(state)?.number);
  const recording = useEngineStore((state) => getActiveRecording(state)?.name);

  const { sampleRate } = engine.opened;
  const name =
    number === undefined ? undefined : t('pages.project.loop.try', { number });
  const hint =
    name === undefined || !range
      ? t('pages.project.loop.keepOriginalHint')
      : t('pages.project.loop.keepTryHint', {
          name,
          recording,
          from: formatLoopTime(range.fromFrame / sampleRate),
          to: formatLoopTime(range.toFrame / sampleRate),
        });

  return (
    <Box
      sx={{
        display: 'flex',
        flexShrink: 0,
        width: singleRow ? { xs: 112, md: 136 } : 66,
      }}
    >
      {hasTries && (
        <Tooltip title={hint}>
          <Box component='span' sx={{ display: 'flex', flexGrow: 1 }}>
            <Button
              fullWidth
              variant='contained'
              disabled={disabled}
              onClick={() => {
                if (name === undefined) {
                  dropTries();
                } else {
                  void keepChosenTry(projectId);
                }
              }}
              sx={[{ minWidth: 0 }, singleRow ? beside : instead]}
            >
              <Box
                component='span'
                sx={{ width: singleRow ? undefined : 'min-content' }}
              >
                {name === undefined
                  ? t('pages.project.loop.keepOriginal')
                  : t('pages.project.loop.keepTry', { name })}
              </Box>
            </Button>
          </Box>
        </Tooltip>
      )}
    </Box>
  );
};
