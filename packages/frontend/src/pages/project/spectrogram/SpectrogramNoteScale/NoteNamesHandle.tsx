import { Box, Tooltip } from '@mui/material';
import { keepNearbyTouches } from '@musetric/interaction';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { noteNamesWidth } from './noteNamesWidth.js';

export const NoteNamesHandle: FC = () => {
  const { t } = useTranslation();
  const inLoop = useEngineStore((state) => state.range !== undefined);

  return (
    <Tooltip
      title={inLoop ? '' : t('pages.project.spectrogram.zoomByNames')}
      placement='right'
      describeChild
      disableTouchListener
    >
      <Box
        ref={keepNearbyTouches}
        sx={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: noteNamesWidth,
          cursor: 'ns-resize',
        }}
      />
    </Tooltip>
  );
};
