import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import { IconButton, Stack } from '@mui/material';
import { isTryRunning } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { oneLineScreen } from '../mix/rowLayout.js';
import { useSingleRow } from '../player/singleRow.js';
import { useProjectStore } from '../store.js';
import { loopTriesAnchor } from '../useNoticePlace.js';
import { deleteChosenTry } from './loopActions.js';
import { LoopKeepButton } from './LoopKeepButton.js';
import { LoopTakes } from './LoopTakes.js';
import { getChosenTry, getTryName } from './loopTryName.js';

export const LoopTries: FC = () => {
  const { t } = useTranslation();
  const singleRow = useSingleRow();
  const chosen = useEngineStore(getChosenTry);
  const trying = useEngineStore(isTryRunning);
  const keeping = useProjectStore(
    (state) => state.loopLeaving?.phase === 'keeping',
  );

  return (
    <Stack
      direction='row'
      sx={{
        alignItems: 'center',
        minWidth: 0,
        flexGrow: singleRow || trying ? 0 : 1,
        [oneLineScreen]: { flexGrow: 0 },
        gap: 1.5,
        anchorName: loopTriesAnchor,
      }}
    >
      <LoopTakes disabled={keeping} />
      {!trying && (
        <>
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
              ml: 'auto',
              visibility: chosen ? 'visible' : 'hidden',
            }}
          >
            <DeleteOutlineRoundedIcon />
          </IconButton>
          <LoopKeepButton disabled={keeping} />
        </>
      )}
    </Stack>
  );
};
