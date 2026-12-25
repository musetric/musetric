import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import { IconButton, Stack } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useSingleRow } from '../player/singleRow.js';
import { useProjectStore } from '../store.js';
import { deleteChosenTry } from './loopActions.js';
import { LoopKeepButton } from './LoopKeepButton.js';
import { LoopSecondsLeft } from './LoopSecondsLeft.js';
import { LoopTakes } from './LoopTakes.js';
import { getChosenTry, getTryName } from './loopTryName.js';

export const LoopTries: FC = () => {
  const { t } = useTranslation();
  const singleRow = useSingleRow();
  const chosen = useEngineStore(getChosenTry);
  const singing = useEngineStore((state) => state.loopTryPhase !== undefined);
  const keeping = useProjectStore(
    (state) => state.loopLeaving?.phase === 'keeping',
  );

  return (
    <Stack
      direction='row'
      sx={[
        { alignItems: 'center', minWidth: 0, height: '100%' },
        singleRow ? { flexShrink: 0, gap: 2 } : { flexGrow: 1, gap: 1.5 },
      ]}
    >
      <Stack
        direction='row'
        sx={[
          {
            alignItems: 'center',
            justifyContent: 'space-between',
            minWidth: 0,
          },
          singleRow
            ? { width: { xs: 322, md: 506, lg: 574 }, gap: 1 }
            : { flex: '1 1 0', gap: 0.5 },
        ]}
      >
        <LoopTakes disabled={keeping} />
        {singing ? (
          <LoopSecondsLeft />
        ) : (
          <IconButton
            aria-label={
              chosen &&
              t('pages.project.loop.deleteTry', { name: getTryName(chosen) })
            }
            disabled={!chosen || keeping}
            onClick={deleteChosenTry}
            sx={{
              flexShrink: 0,
              width: singleRow ? 40 : 32,
              height: 40,
              p: 0,
              visibility: chosen ? 'visible' : 'hidden',
            }}
          >
            <DeleteOutlineRoundedIcon />
          </IconButton>
        )}
      </Stack>
      <LoopKeepButton disabled={keeping} />
    </Stack>
  );
};
