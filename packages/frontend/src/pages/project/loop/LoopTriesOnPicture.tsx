import { Box } from '@mui/material';
import { isTryRunning } from '@musetric/engine';
import { type FC } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { oneLineScreen } from '../mix/rowLayout.js';
import { recordingLabelsAnchor } from '../noticePlace.js';
import { useSingleRow } from '../player/singleRow.js';
import { useKeepFromGestures } from '../recording/useKeepFromGestures.js';
import { LoopTries } from './LoopTries.js';

export const loopTriesHeight = 40;

export const LoopTriesOnPicture: FC = () => {
  const keepFromGestures = useKeepFromGestures();
  const singleRow = useSingleRow();
  const trying = useEngineStore(isTryRunning);

  return (
    <Box
      ref={keepFromGestures}
      data-control=''
      sx={{
        display: 'flex',
        flexGrow: singleRow || trying ? 0 : 1,
        [oneLineScreen]: { flexGrow: 0 },
        minWidth: 0,
        height: loopTriesHeight,
        borderRadius: 2.5,
        bgcolor: 'rgba(18, 18, 18, 0.88)',
        anchorName: recordingLabelsAnchor,
      }}
    >
      <LoopTries />
    </Box>
  );
};
